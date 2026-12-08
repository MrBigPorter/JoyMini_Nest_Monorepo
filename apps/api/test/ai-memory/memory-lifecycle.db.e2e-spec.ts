// ============================================================
// 文件: apps/api/test/ai-memory/memory-lifecycle.db.e2e-spec.ts
// 用途: 记忆生命周期在真实 Postgres（QA 55432）上的边界：
//        过期清理 / 软删 30 天边界 / 摘要清历史 / 注销物理删除。
// 对应 spec: ai-customer/agent-memory
//   - 过期记忆必须可清理且软删有保留期
//   - 清历史只清摘要、注销删除全部记忆数据
// ============================================================

import { PrismaClient } from '@prisma/client';
import { AiMemoryService } from '@api/common/ai/ai-memory.service';
import type { PrismaService } from '@api/common/prisma/prisma.service';
import {
  cleanupMemory,
  createQaPrisma,
  makeTestUserId,
} from '../helpers/qa-db';

const USER = makeTestUserId('qm_life');
const DAY = 86_400_000;

let prisma: PrismaClient;
let service: AiMemoryService;
let auditLog: { record: jest.Mock };

function memory(key: string, overrides: Record<string, unknown> = {}) {
  return {
    userId: USER,
    kind: 'fact' as const,
    key,
    value: `value_${key}`,
    confidence: 1,
    expiresAt: new Date(Date.now() + 180 * DAY),
    ...overrides,
  };
}

beforeAll(async () => {
  prisma = createQaPrisma();
  auditLog = { record: jest.fn().mockResolvedValue(undefined) };
  service = new AiMemoryService(
    prisma as unknown as PrismaService,
    auditLog as any,
  );
});

afterAll(async () => {
  await cleanupMemory(prisma, USER);
  await prisma.$disconnect();
});

beforeEach(async () => {
  await cleanupMemory(prisma, USER);
  auditLog.record.mockClear();
});

describe('purgeExpiredMemories（真实清理）', () => {
  it('过期行删除；软删不足 30 天保留，超过 30 天删除', async () => {
    await prisma.aiUserMemory.createMany({
      data: [
        memory('expired', { expiresAt: new Date(Date.now() - DAY) }),
        memory('deleted_old', {
          status: 'DELETED',
          updatedAt: new Date(Date.now() - 31 * DAY),
        }),
        memory('deleted_recent', {
          status: 'DELETED',
          updatedAt: new Date(Date.now() - 29 * DAY),
        }),
        memory('active_valid'),
      ],
    });

    await service.purgeExpiredMemories();

    const remaining = await prisma.aiUserMemory.findMany({
      where: { userId: USER },
      select: { key: true },
    });
    expect(remaining.map((r) => r.key).sort()).toEqual([
      'active_valid',
      'deleted_recent',
    ]);
  });

  it('过期的摘要被删除，未过期摘要保留', async () => {
    await prisma.aiMemorySummary.createMany({
      data: [
        {
          userId: USER,
          threadId: 'qa_life_expired',
          summary: 'old',
          expiresAt: new Date(Date.now() - DAY),
        },
        {
          userId: USER,
          threadId: 'qa_life_valid',
          summary: 'new',
          expiresAt: new Date(Date.now() + 90 * DAY),
        },
      ],
    });

    await service.purgeExpiredMemories();

    const remaining = await prisma.aiMemorySummary.findMany({
      where: { userId: USER },
      select: { threadId: true },
    });
    expect(remaining.map((s) => s.threadId)).toEqual(['qa_life_valid']);
  });

  it('实际删除后写一条系统审计（actor 为空）', async () => {
    await prisma.aiUserMemory.create({
      data: memory('expired', { expiresAt: new Date(Date.now() - DAY) }),
    });

    await service.purgeExpiredMemories();
    // 审计是 fire-and-forget，给微任务一点时间。
    await new Promise((resolve) => setImmediate(resolve));

    expect(auditLog.record).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'purge',
        target: 'expired',
        reason: 'system:expired-purge',
        actorId: null,
      }),
    );
  });
});

describe('clearConversationSummaries（清历史）', () => {
  it('摘要内容清空并标记 CLEARED，行保留；不动用户偏好', async () => {
    await prisma.aiUserMemory.create({ data: memory('city') });
    await prisma.aiMemorySummary.create({
      data: {
        userId: USER,
        threadId: 'qa_life_thread',
        conversationId: 'qa_life_conv',
        summary: '需要被清掉的摘要',
        coveredMessageCount: 8,
        coveredToSeqId: 8,
        tokenCount: 120,
        expiresAt: new Date(Date.now() + 90 * DAY),
      },
    });

    const cleared = await service.clearConversationSummaries(USER);
    expect(cleared).toBe(1);

    const summary = await prisma.aiMemorySummary.findFirst({
      where: { userId: USER },
    });
    expect(summary).toMatchObject({
      summary: '',
      status: 'CLEARED',
      coveredMessageCount: 0,
      coveredToSeqId: 0,
      tokenCount: 0,
    });
    // 偏好/事实不被清历史波及。
    expect(await prisma.aiUserMemory.count({ where: { userId: USER } })).toBe(
      1,
    );
  });
});

describe('deleteUserMemories（注销）', () => {
  it('物理删除记忆、摘要与变更历史', async () => {
    await prisma.aiUserMemory.create({ data: memory('city') });
    await prisma.aiMemorySummary.create({
      data: {
        userId: USER,
        threadId: 'qa_life_thread',
        summary: 's',
        expiresAt: new Date(Date.now() + 90 * DAY),
      },
    });
    await prisma.aiMemoryEvent.create({
      data: {
        userId: USER,
        kind: 'fact',
        key: 'city',
        action: 'ADD',
        newValue: 'x',
      },
    });

    const result = await service.deleteUserMemories(USER);

    expect(result).toEqual({ memories: 1, summaries: 1 });
    // 事件删除是 fire-and-forget。
    await new Promise((resolve) => setImmediate(resolve));
    expect(await prisma.aiUserMemory.count({ where: { userId: USER } })).toBe(
      0,
    );
    expect(
      await prisma.aiMemorySummary.count({ where: { userId: USER } }),
    ).toBe(0);
    expect(await prisma.aiMemoryEvent.count({ where: { userId: USER } })).toBe(
      0,
    );
  });
});
