/**
 * 检查点保留清理 — 真实 QA Postgres e2e。
 *
 * 覆盖：过期会话清理、活跃/转人工保留、孤儿 thread 清理、注销与退群联动、
 * 开关关闭 no-op、内存降级 no-op、并发任务只执行一轮。
 *
 * 前置：QA Postgres（55432）与 qa/.env.qa。
 *
 * Run: npx jest --config ./test/jest-e2e.json --runInBand --forceExit \
 *        test/ai-customer/checkpoint-retention.e2e-spec.ts
 */
// ChatService 引入 uuid/mime 的 ESM 版本，e2e 环境下用桩替代（与单测一致）。
jest.mock('uuid', () => ({ v4: jest.fn(() => 'test-uuid') }));
jest.mock('mime', () => ({
  getExtension: jest.fn(() => 'bin'),
  getType: jest.fn(() => 'application/octet-stream'),
}));

import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { randomUUID } from 'node:crypto';
import {
  countCheckpointRows,
  createQaPrisma,
  createThreadConversation,
  deleteCheckpointRows,
  deleteTestConversation,
  loadQaEnv,
  makeTestUserId,
  resolveQaDatabaseUrl,
  writeCheckpointForThread,
} from '../helpers/qa-db';
import { AiCheckpointMaintenanceService } from '@api/client/ai-customer/checkpoint-retention/ai-checkpoint-maintenance.service';
import { AiCheckpointRetentionService } from '@api/client/ai-customer/checkpoint-retention/ai-checkpoint-retention.service';
import { AiCheckpointRetentionTask } from '@api/client/ai-customer/checkpoint-retention/ai-checkpoint-retention.task';
import { ChatService } from '@api/common/chat/chat.service';
import { AuthService } from '@api/client/auth/auth.service';
import {
  renderMetrics,
  resetMetricsForTest,
} from '@api/common/metrics/metrics';

const DAY_MS = 24 * 60 * 60 * 1000;

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * DAY_MS);
}

function uniqueThread(prefix: string): string {
  return `qa-${prefix}-${Date.now()}-${randomUUID().slice(0, 8)}`;
}

describe('检查点保留清理 e2e', () => {
  loadQaEnv();
  const prisma = createQaPrisma();
  let saver: PostgresSaver;
  let maintenance: AiCheckpointMaintenanceService;
  let retention: AiCheckpointRetentionService;
  const conversationIds: string[] = [];
  const threadIds: string[] = [];
  const userIds: string[] = [];
  const originalEnabled = process.env.AI_CHECKPOINT_RETENTION_ENABLED;
  const originalDays = process.env.AI_CHECKPOINT_RETENTION_DAYS;

  const registerConversation = (c: { id: string; threadId: string }) => {
    conversationIds.push(c.id);
    threadIds.push(c.threadId);
    return c;
  };
  const registerThread = (threadId: string) => {
    threadIds.push(threadId);
    return threadId;
  };

  beforeAll(async () => {
    const url = resolveQaDatabaseUrl();
    saver = PostgresSaver.fromConnString(url);
    await saver.setup();

    process.env.AI_CHECKPOINT_RETENTION_DAYS = '90';
    process.env.AI_CHECKPOINT_RETENTION_ENABLED = 'true';

    maintenance = new AiCheckpointMaintenanceService();
    maintenance.registerCheckpointer((threadId) =>
      saver.deleteThread(threadId),
    );
    retention = new AiCheckpointRetentionService(prisma as any, maintenance);
  }, 90_000);

  afterAll(async () => {
    for (const id of conversationIds) {
      await deleteTestConversation(prisma, id).catch(() => undefined);
    }
    for (const threadId of threadIds) {
      await deleteCheckpointRows(prisma, threadId).catch(() => undefined);
    }
    for (const userId of userIds) {
      await prisma.user
        .deleteMany({ where: { id: userId } })
        .catch(() => undefined);
    }
    if (originalEnabled === undefined)
      delete process.env.AI_CHECKPOINT_RETENTION_ENABLED;
    else process.env.AI_CHECKPOINT_RETENTION_ENABLED = originalEnabled;
    if (originalDays === undefined)
      delete process.env.AI_CHECKPOINT_RETENTION_DAYS;
    else process.env.AI_CHECKPOINT_RETENTION_DAYS = originalDays;
    await saver?.end();
    await prisma.$disconnect();
  }, 60_000);

  beforeEach(() => {
    resetMetricsForTest();
    process.env.AI_CHECKPOINT_RETENTION_ENABLED = 'true';
    process.env.AI_CHECKPOINT_RETENTION_DAYS = '90';
  });

  it('过期会话被清理，活跃与转人工会话保留', async () => {
    const expired = registerConversation(
      await createThreadConversation(prisma, { lastMsgTime: daysAgo(100) }),
    );
    const noMsg = registerConversation(
      await createThreadConversation(prisma, {
        lastMsgTime: null,
        createdAt: daysAgo(100),
      }),
    );
    const active = registerConversation(
      await createThreadConversation(prisma, { lastMsgTime: new Date() }),
    );
    const transferred = registerConversation(
      await createThreadConversation(prisma, {
        lastMsgTime: daysAgo(100),
        handlerId: 'qa_agent',
      }),
    );

    for (const c of [expired, noMsg, active, transferred]) {
      await writeCheckpointForThread(saver, c.threadId);
    }
    for (const c of [expired, noMsg, active, transferred]) {
      expect(await countCheckpointRows(prisma, c.threadId)).toBeGreaterThan(0);
    }

    const summary = await retention.purgeIdle(new Date());
    expect(summary.deleted).toBeGreaterThanOrEqual(2);

    for (const c of [expired, noMsg]) {
      const row = await prisma.conversation.findUnique({
        where: { id: c.id },
        select: { threadId: true },
      });
      expect(row?.threadId).toBeNull();
      expect(await countCheckpointRows(prisma, c.threadId)).toBe(0);
    }

    for (const c of [active, transferred]) {
      const row = await prisma.conversation.findUnique({
        where: { id: c.id },
        select: { threadId: true },
      });
      expect(row?.threadId).toBe(c.threadId);
      expect(await countCheckpointRows(prisma, c.threadId)).toBeGreaterThan(0);
    }
  }, 60_000);

  it('孤儿 thread 被清理，仍被引用的 thread 保留', async () => {
    const orphanThread = registerThread(uniqueThread('orphan'));
    const referenced = registerConversation(
      await createThreadConversation(prisma, { lastMsgTime: new Date() }),
    );
    await writeCheckpointForThread(saver, orphanThread);
    await writeCheckpointForThread(saver, referenced.threadId);
    expect(await countCheckpointRows(prisma, orphanThread)).toBeGreaterThan(0);

    const summary = await retention.purgeOrphans();

    expect(summary.deleted).toBeGreaterThanOrEqual(1);
    expect(await countCheckpointRows(prisma, orphanThread)).toBe(0);
    expect(
      await countCheckpointRows(prisma, referenced.threadId),
    ).toBeGreaterThan(0);
    expect(renderMetrics()).toContain(
      `ai_checkpoint_retention_orphan_backlog ${summary.backlog}`,
    );

    // 幂等：再跑一次不报错、不再删除仍在引用的 thread。
    const again = await retention.purgeOrphans();
    expect(again.failed).toBe(0);
    expect(
      await countCheckpointRows(prisma, referenced.threadId),
    ).toBeGreaterThan(0);
  }, 60_000);

  it('注销删除个人会话后清理对应 thread', async () => {
    const userId = makeTestUserId('qadel');
    userIds.push(userId);
    await prisma.user.create({
      data: {
        id: userId,
        phone: `qa${Date.now()}`.slice(0, 20),
        phoneMd5: 'qa_deletion_md5',
      },
    });

    const conv = registerConversation(
      await createThreadConversation(prisma, { lastMsgTime: new Date() }),
    );
    await prisma.chatMember.create({
      data: { conversationId: conv.id, userId },
    });
    await writeCheckpointForThread(saver, conv.threadId);

    const auth = new AuthService(
      prisma as any,
      {} as any,
      { get: () => undefined } as any,
      {} as any,
      maintenance,
    );
    await auth.clearUserData(userId);

    expect(
      await prisma.conversation.findUnique({ where: { id: conv.id } }),
    ).toBeNull();
    expect(await countCheckpointRows(prisma, conv.threadId)).toBe(0);
  }, 60_000);

  it('最后一人退群解散会话后清理对应 thread', async () => {
    const userId = makeTestUserId('qaleave');
    userIds.push(userId);
    await prisma.user.create({
      data: {
        id: userId,
        phone: `qb${Date.now()}`.slice(0, 20),
        phoneMd5: 'qa_leave_md5',
      },
    });

    const threadId = uniqueThread('leave');
    const conversation = await prisma.conversation.create({
      data: { type: 'GROUP', threadId, status: 1 },
      select: { id: true },
    });
    registerConversation({ id: conversation.id, threadId });
    await prisma.chatMember.create({
      data: { conversationId: conversation.id, userId },
    });
    await writeCheckpointForThread(saver, threadId);

    const chat = new ChatService(
      prisma as any,
      {} as any,
      {} as any,
      { get: () => undefined } as any,
      { add: jest.fn().mockResolvedValue({}) } as any,
      {} as any,
      {} as any,
      undefined,
      undefined,
      maintenance,
    );
    await chat.leaveGroup(userId, conversation.id);

    expect(
      await prisma.conversation.findUnique({ where: { id: conversation.id } }),
    ).toBeNull();
    expect(await countCheckpointRows(prisma, threadId)).toBe(0);
  }, 60_000);

  it('开关关闭时任务与入口完全 no-op', async () => {
    process.env.AI_CHECKPOINT_RETENTION_ENABLED = 'false';
    const expired = registerConversation(
      await createThreadConversation(prisma, { lastMsgTime: daysAgo(100) }),
    );
    await writeCheckpointForThread(saver, expired.threadId);

    const summary = await retention.purgeIdle(new Date());
    expect(summary).toEqual({ deleted: 0, failed: 0 });

    const row = await prisma.conversation.findUnique({
      where: { id: expired.id },
      select: { threadId: true },
    });
    expect(row?.threadId).toBe(expired.threadId);
    expect(await countCheckpointRows(prisma, expired.threadId)).toBeGreaterThan(
      0,
    );
  }, 60_000);

  it('checkpointer 降级时 no-op', async () => {
    maintenance.registerCheckpointer(null);
    try {
      const expired = registerConversation(
        await createThreadConversation(prisma, { lastMsgTime: daysAgo(100) }),
      );
      await writeCheckpointForThread(saver, expired.threadId);

      const summary = await retention.purgeIdle(new Date());
      expect(summary).toEqual({ deleted: 0, failed: 0 });

      const row = await prisma.conversation.findUnique({
        where: { id: expired.id },
        select: { threadId: true },
      });
      expect(row?.threadId).toBe(expired.threadId);
      expect(
        await countCheckpointRows(prisma, expired.threadId),
      ).toBeGreaterThan(0);
    } finally {
      maintenance.registerCheckpointer((threadId) =>
        saver.deleteThread(threadId),
      );
    }
  }, 60_000);

  it('并发触发每日任务时只有一轮执行', async () => {
    let running = false;
    const lockService = {
      runWithLock: jest.fn(
        async (
          _key: string,
          _ttl: number,
          cb: () => Promise<unknown>,
        ): Promise<unknown> => {
          if (running) return undefined;
          running = true;
          try {
            return await cb();
          } finally {
            running = false;
          }
        },
      ),
    };

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const idleSpy = jest
      .spyOn(retention, 'purgeIdle')
      .mockImplementation(async () => {
        await gate;
        return { deleted: 0, failed: 0 };
      });
    const orphanSpy = jest
      .spyOn(retention, 'purgeOrphans')
      .mockResolvedValue({ deleted: 0, failed: 0, backlog: 0 });

    try {
      const task = new AiCheckpointRetentionTask(lockService as any, retention);
      const first = task.purge();
      await new Promise((resolve) => setImmediate(resolve));
      const second = task.purge();
      release();
      await Promise.all([first, second]);

      expect(idleSpy).toHaveBeenCalledTimes(1);
      expect(lockService.runWithLock).toHaveBeenCalledTimes(2);
      expect(orphanSpy).toHaveBeenCalledTimes(1);
    } finally {
      idleSpy.mockRestore();
      orphanSpy.mockRestore();
    }
  }, 30_000);
});
