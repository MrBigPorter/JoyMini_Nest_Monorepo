// ============================================================
// 记忆写入与合并：ADD / UPDATE / DELETE / NO-OP、并发与幂等、失败分类
// 对应 spec: ai-customer/agent-memory
//   - 记忆合并必须可判定且幂等
//   - 记忆写入失败不得阻断回复
// ============================================================

jest.mock('@api/client/ai-customer/graph/llm-factory', () => ({
  createLlmFromConfig: jest.fn(),
  describeProvider: jest.fn(() => 'mock'),
}));

jest.mock('@api/client/ai-customer/graph/llm-config.util', () => ({
  resolveLlmConfig: jest.fn(() => ({ type: 'online', model: 'mock' })),
}));

import { createLlmFromConfig } from '@api/client/ai-customer/graph/llm-factory';
import { resolveLlmConfig } from '@api/client/ai-customer/graph/llm-config.util';
import { AiMemoryService, ExtractedMemoryV2 } from './ai-memory.service';
import {
  renderMetrics,
  resetMetricsForTest,
} from '@api/common/metrics/metrics';

const createLlmMock = createLlmFromConfig as jest.Mock;
const resolveLlmMock = resolveLlmConfig as jest.Mock;

const fact = (
  overrides: Partial<ExtractedMemoryV2> = {},
): ExtractedMemoryV2 => ({
  kind: 'fact',
  key: 'city',
  value: '上海',
  confidence: 0.8,
  importance: 0.6,
  ttlDays: 180,
  ...overrides,
});

function makeService() {
  const prisma: any = {
    aiUserMemory: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      upsert: jest.fn().mockResolvedValue({}),
    },
    aiMemoryEvent: {
      create: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    aiMemorySummary: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
    $transaction: jest.fn(async (fn: any) => fn(prisma)),
  };
  const configService: any = { get: jest.fn() };
  const service = new AiMemoryService(prisma, undefined, configService);
  jest
    .spyOn((service as any).logger, 'warn')
    .mockImplementation(() => undefined);
  jest
    .spyOn((service as any).logger, 'log')
    .mockImplementation(() => undefined);
  jest.spyOn(service, 'isV2Enabled').mockReturnValue(true);
  return { service, prisma };
}

/** 抽取 LLM 返回给定 JSON 字符串。 */
function extractReturns(content: string) {
  createLlmMock.mockReturnValueOnce({
    invoke: jest.fn().mockResolvedValue({ content }),
  });
}

/** 抽取 + 跨 key 裁决各返回一次。 */
function extractThenVerdict(facts: unknown[], verdict: unknown) {
  createLlmMock
    .mockReturnValueOnce({
      invoke: jest.fn().mockResolvedValue({
        content: JSON.stringify(facts),
      }),
    })
    .mockReturnValueOnce({
      invoke: jest.fn().mockResolvedValue({ content: JSON.stringify(verdict) }),
    });
}

beforeEach(() => {
  resetMetricsForTest();
  createLlmMock.mockReset();
  resolveLlmMock.mockReset();
  resolveLlmMock.mockReturnValue({ type: 'online', model: 'mock' });
});

describe('写入：ADD / UPDATE / NO-OP', () => {
  it('无同 key 且无候选 → 新建一条并写 ADD 事件', async () => {
    const { service, prisma } = makeService();
    extractReturns(JSON.stringify([fact()]));

    const written = await service.recordFromUserMessage({
      userId: 'u1',
      conversationId: 'c1',
      text: '我在上海',
    });

    expect(written).toBe(1);
    expect(prisma.aiUserMemory.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'u1',
        kind: 'fact',
        key: 'city',
        value: '上海',
        sourceConversationId: 'c1',
        expiresAt: expect.any(Date),
      }),
    });
    expect(prisma.aiMemoryEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'ADD',
        key: 'city',
        oldValue: null,
        newValue: '上海',
        reason: null,
      }),
    });
    expect(renderMetrics()).toMatch(
      /ai_memory_consolidate_total\{action="ADD"\} 1/,
    );
  });

  it('同 key 等值 → NO-OP，不更新但留一条 NO-OP 历史', async () => {
    const { service, prisma } = makeService();
    const row = {
      id: 'mem-1',
      kind: 'fact',
      key: 'city',
      value: '上海',
      confidence: 0.8,
      version: 1,
      updatedAt: new Date(),
    };
    extractReturns(JSON.stringify([fact()]));
    prisma.aiUserMemory.findUnique
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row);

    const written = await service.recordFromUserMessage({
      userId: 'u1',
      text: '我在上海',
    });

    expect(written).toBe(0);
    expect(prisma.aiUserMemory.updateMany).not.toHaveBeenCalled();
    expect(prisma.aiMemoryEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'NO-OP',
        oldValue: '上海',
        newValue: '上海',
        reason: null,
      }),
    });
    expect(renderMetrics()).toMatch(
      /ai_memory_consolidate_total\{action="NO-OP"\} 1/,
    );
  });

  it('用户明确改口：新值置信度更低仍 UPDATE', async () => {
    const { service, prisma } = makeService();
    const row = {
      id: 'mem-1',
      kind: 'fact',
      key: 'city',
      value: '上海',
      confidence: 0.95,
      version: 1,
      updatedAt: new Date(),
    };
    extractReturns(JSON.stringify([fact({ value: '苏州', confidence: 0.3 })]));
    prisma.aiUserMemory.findUnique
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row);

    const written = await service.recordFromUserMessage({
      userId: 'u1',
      text: '不是上海，改成苏州',
    });

    expect(written).toBe(1);
    expect(prisma.aiUserMemory.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.aiMemoryEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'UPDATE',
        oldValue: '上海',
        newValue: '苏州',
        reason: 'correction',
      }),
    });
  });

  it('无改口且置信度差 ≤0.1 → UPDATE', async () => {
    const { service, prisma } = makeService();
    const row = {
      id: 'mem-1',
      kind: 'fact',
      key: 'city',
      value: '上海',
      confidence: 0.8,
      version: 1,
      updatedAt: new Date(),
    };
    extractReturns(JSON.stringify([fact({ value: '苏州', confidence: 0.71 })]));
    prisma.aiUserMemory.findUnique
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row);

    await expect(
      service.recordFromUserMessage({ userId: 'u1', text: '我在苏州' }),
    ).resolves.toBe(1);
    expect(prisma.aiMemoryEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'UPDATE',
        key: 'city',
        reason: null,
      }),
    });
  });

  it('版本 CAS 失败（count=0）→ skipped + failed，不写事件', async () => {
    const { service, prisma } = makeService();
    const row = {
      id: 'mem-1',
      kind: 'fact',
      key: 'city',
      value: '上海',
      confidence: 0.8,
      version: 1,
      updatedAt: new Date(),
    };
    extractReturns(JSON.stringify([fact({ value: '苏州' })]));
    prisma.aiUserMemory.findUnique
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row);
    prisma.aiUserMemory.updateMany.mockResolvedValue({ count: 0 });

    const written = await service.recordFromUserMessage({
      userId: 'u1',
      text: '我在苏州',
    });

    expect(written).toBe(0);
    expect(prisma.aiMemoryEvent.create).not.toHaveBeenCalled();
    expect(renderMetrics()).toMatch(
      /ai_memory_consolidate_total\{action="failed"\} 1/,
    );
  });

  it('同一 messageId+kind+key 重复提交 → NO-OP，不写库', async () => {
    const { service, prisma } = makeService();
    extractReturns(JSON.stringify([fact()]));
    prisma.aiUserMemory.findUnique.mockResolvedValueOnce({ id: 'mem-1' });

    const written = await service.recordFromUserMessage({
      userId: 'u1',
      messageId: 'm1',
      text: '我在上海',
    });

    expect(written).toBe(0);
    expect(prisma.aiUserMemory.create).not.toHaveBeenCalled();
    expect(prisma.aiUserMemory.updateMany).not.toHaveBeenCalled();
  });

  it('非 P2002 写库错误：单条失败不阻断其余条目，且不抛到调用方', async () => {
    const { service, prisma } = makeService();
    extractReturns(JSON.stringify([fact({ key: 'city', value: '上海' })]));
    prisma.aiUserMemory.create.mockRejectedValueOnce(new Error('db down'));

    await expect(
      service.recordFromUserMessage({ userId: 'u1', text: '我在上海' }),
    ).resolves.toBe(0);
    expect(renderMetrics()).toMatch(
      /ai_memory_consolidate_total\{action="failed"\} 1/,
    );
    expect((service as any).logger.warn).toHaveBeenCalled();
  });

  it('P2002 唯一键冲突按 NO-OP 处理，不重复写', async () => {
    const { service, prisma } = makeService();
    extractReturns(JSON.stringify([fact()]));
    prisma.aiUserMemory.create.mockRejectedValueOnce(
      Object.assign(new Error('unique'), { code: 'P2002' }),
    );

    const written = await service.recordFromUserMessage({
      userId: 'u1',
      text: '我在上海',
    });

    expect(written).toBe(0);
    expect(prisma.aiMemoryEvent.create).not.toHaveBeenCalled();
    expect(renderMetrics()).toMatch(
      /ai_memory_consolidate_total\{action="NO-OP"\} 1/,
    );
  });

  it('事件写失败不影响记忆写入本身', async () => {
    const { service, prisma } = makeService();
    extractReturns(JSON.stringify([fact()]));
    prisma.aiMemoryEvent.create.mockRejectedValueOnce(new Error('event down'));

    await expect(
      service.recordFromUserMessage({ userId: 'u1', text: '我在上海' }),
    ).resolves.toBe(1);
    expect(prisma.aiUserMemory.create).toHaveBeenCalled();
  });
});

describe('跨 key 合并', () => {
  it('候选查询只取 ACTIVE、未过期、同 kind、排除同 key 的最近 10 条', async () => {
    const { service, prisma } = makeService();
    extractThenVerdict([fact()], { action: 'ADD' });
    prisma.aiUserMemory.findMany.mockResolvedValue([
      { key: 'home_city', value: '苏州' },
    ]);

    await service.recordFromUserMessage({ userId: 'u1', text: '我在上海' });

    expect(prisma.aiUserMemory.findMany).toHaveBeenCalledWith({
      where: {
        userId: 'u1',
        kind: 'fact',
        status: 'ACTIVE',
        expiresAt: { gt: expect.any(Date) },
        key: { not: 'city' },
      },
      orderBy: { updatedAt: 'desc' },
      take: 10,
      select: { key: true, value: true },
    });
  });

  it('裁决 ADD：候选存在仍按新 key 新建', async () => {
    const { service, prisma } = makeService();
    extractThenVerdict([fact()], { action: 'ADD' });
    prisma.aiUserMemory.findMany.mockResolvedValue([
      { key: 'home_city', value: '苏州' },
    ]);

    await expect(
      service.recordFromUserMessage({ userId: 'u1', text: '我在上海' }),
    ).resolves.toBe(1);
    expect(prisma.aiUserMemory.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ key: 'city', value: '上海' }),
    });
  });

  it('裁决 UPDATE：覆盖目标 key 的值，不新建', async () => {
    const { service, prisma } = makeService();
    extractThenVerdict([fact()], {
      action: 'UPDATE',
      targetKey: 'home_city',
    });
    prisma.aiUserMemory.findMany.mockResolvedValue([
      { key: 'home_city', value: '苏州' },
    ]);
    prisma.aiUserMemory.findUnique
      .mockResolvedValueOnce(null) // 同 key 预查
      .mockResolvedValueOnce(null) // 事务内复读
      .mockResolvedValueOnce({
        id: 'mem-2',
        kind: 'fact',
        key: 'home_city',
        value: '苏州',
        version: 2,
      });

    const written = await service.recordFromUserMessage({
      userId: 'u1',
      text: '我在上海',
    });

    expect(written).toBe(1);
    expect(prisma.aiUserMemory.create).not.toHaveBeenCalled();
    expect(prisma.aiUserMemory.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'mem-2', version: 2 } }),
    );
    expect(prisma.aiMemoryEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'UPDATE',
        key: 'home_city',
        oldValue: '苏州',
        newValue: '上海',
      }),
    });
  });

  it('裁决 DELETE：软删目标 key 并写历史', async () => {
    const { service, prisma } = makeService();
    extractThenVerdict([fact()], {
      action: 'DELETE',
      targetKey: 'home_city',
    });
    prisma.aiUserMemory.findMany.mockResolvedValue([
      { key: 'home_city', value: '苏州' },
    ]);
    prisma.aiUserMemory.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'mem-2',
        kind: 'fact',
        key: 'home_city',
        value: '苏州',
        version: 2,
      });

    const written = await service.recordFromUserMessage({
      userId: 'u1',
      text: '我已经不住苏州了',
    });

    expect(written).toBe(1);
    expect(prisma.aiUserMemory.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'mem-2', version: 2 },
        data: expect.objectContaining({ status: 'DELETED' }),
      }),
    );
    expect(prisma.aiMemoryEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'DELETE',
        key: 'home_city',
        oldValue: '苏州',
        newValue: null,
      }),
    });
  });

  it('裁决 NO-OP：不写库，只留历史', async () => {
    const { service, prisma } = makeService();
    extractThenVerdict([fact()], {
      action: 'NO-OP',
      targetKey: 'home_city',
    });
    prisma.aiUserMemory.findMany.mockResolvedValue([
      { key: 'home_city', value: '上海' },
    ]);
    prisma.aiUserMemory.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'mem-2',
        kind: 'fact',
        key: 'home_city',
        value: '上海',
        version: 2,
      });

    const written = await service.recordFromUserMessage({
      userId: 'u1',
      text: '我在上海',
    });

    expect(written).toBe(0);
    expect(prisma.aiUserMemory.updateMany).not.toHaveBeenCalled();
    expect(prisma.aiMemoryEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'NO-OP', key: 'home_city' }),
    });
  });

  it('裁决指向的目标已不存在 → noop + failed，不新建', async () => {
    const { service, prisma } = makeService();
    extractThenVerdict([fact()], {
      action: 'UPDATE',
      targetKey: 'home_city',
    });
    prisma.aiUserMemory.findMany.mockResolvedValue([
      { key: 'home_city', value: '苏州' },
    ]);
    prisma.aiUserMemory.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);

    const written = await service.recordFromUserMessage({
      userId: 'u1',
      text: '我在上海',
    });

    expect(written).toBe(0);
    expect(prisma.aiUserMemory.create).not.toHaveBeenCalled();
    expect(prisma.aiMemoryEvent.create).not.toHaveBeenCalled();
    expect(renderMetrics()).toMatch(
      /ai_memory_consolidate_total\{action="failed"\} 1/,
    );
  });
});

describe('跨 key 裁决失败回退', () => {
  const candidates = [{ key: 'home_city', value: '苏州' }];

  it('无 LLM 配置 → NO-OP + failed', async () => {
    const { service } = makeService();
    (service as any).llmConfig = null;
    resolveLlmMock.mockReturnValue(null);

    await expect(
      (service as any).decideCrossKey(fact(), candidates),
    ).resolves.toEqual({ action: 'NO-OP' });
    expect(renderMetrics()).toMatch(
      /ai_memory_consolidate_total\{action="failed"\} 1/,
    );
  });

  it('裁决输出无法解析 → NO-OP + failed', async () => {
    const { service } = makeService();
    extractReturns('我不知道该怎么合并');

    await expect(
      (service as any).decideCrossKey(fact(), candidates),
    ).resolves.toEqual({ action: 'NO-OP' });
    expect(renderMetrics()).toMatch(
      /ai_memory_consolidate_total\{action="failed"\} 1/,
    );
  });

  it('裁决模型抛错 → NO-OP + failed', async () => {
    const { service } = makeService();
    createLlmMock.mockReturnValue({
      invoke: jest.fn().mockRejectedValue(new Error('api down')),
    });

    await expect(
      (service as any).decideCrossKey(fact(), candidates),
    ).resolves.toEqual({ action: 'NO-OP' });
    expect(renderMetrics()).toMatch(
      /ai_memory_consolidate_total\{action="failed"\} 1/,
    );
  });

  it('裁决超时 → NO-OP + failed', async () => {
    jest.useFakeTimers();
    try {
      const { service } = makeService();
      createLlmMock.mockReturnValue({
        invoke: jest.fn(() => new Promise(() => undefined)),
      });

      const promise = (service as any).decideCrossKey(fact(), candidates);
      await jest.advanceTimersByTimeAsync(8_000);
      await expect(promise).resolves.toEqual({ action: 'NO-OP' });
      expect(renderMetrics()).toMatch(
        /ai_memory_consolidate_total\{action="failed"\} 1/,
      );
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('抽取结果分类计数', () => {
  it('空消息 → empty', async () => {
    const { service } = makeService();
    await expect(
      service.recordFromUserMessage({ userId: 'u1', text: '   ' }),
    ).resolves.toBe(0);
    expect(renderMetrics()).toMatch(
      /ai_memory_extract_total\{result="empty"\} 1/,
    );
  });

  it('模型返回空数组 → skipped', async () => {
    const { service } = makeService();
    extractReturns('[]');
    await expect(
      service.recordFromUserMessage({ userId: 'u1', text: '你好' }),
    ).resolves.toBe(0);
    expect(renderMetrics()).toMatch(
      /ai_memory_extract_total\{result="skipped"\} 1/,
    );
  });

  it('抽取结果全为敏感值 → sensitive + skipped，零落库', async () => {
    const { service, prisma } = makeService();
    extractReturns(
      JSON.stringify([{ kind: 'fact', key: 'phone', value: '13800138000' }]),
    );

    await expect(
      service.recordFromUserMessage({
        userId: 'u1',
        text: '我的手机号是 13800138000',
      }),
    ).resolves.toBe(0);
    expect(prisma.aiUserMemory.create).not.toHaveBeenCalled();
    expect(renderMetrics()).toMatch(
      /ai_memory_extract_total\{result="sensitive"\} 1/,
    );
    expect(renderMetrics()).toMatch(
      /ai_memory_extract_total\{result="skipped"\} 1/,
    );
  });

  it('正常写入计 ok', async () => {
    const { service } = makeService();
    extractReturns(JSON.stringify([fact()]));
    await service.recordFromUserMessage({ userId: 'u1', text: '我在上海' });
    expect(renderMetrics()).toMatch(/ai_memory_extract_total\{result="ok"\} 1/);
  });

  it('applyFact 直接拿到敏感值 → skipped，不查询不写库', async () => {
    const { service, prisma } = makeService();
    const outcome = await (service as any).applyFact(
      fact({ key: 'phone', value: '13800138000' }),
      { userId: 'u1' },
    );

    expect(outcome).toBe('skipped');
    expect(prisma.aiUserMemory.findUnique).not.toHaveBeenCalled();
    expect(prisma.aiUserMemory.create).not.toHaveBeenCalled();
  });
});
