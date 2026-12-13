// ============================================================
// 记忆抽取键门禁接线：prompt 字典、drop/allow、停用键与指标
// ============================================================

jest.mock('@api/client/ai-customer/graph/llm-factory', () => ({
  createLlmFromConfig: jest.fn(),
  describeProvider: jest.fn(() => 'mock'),
}));

jest.mock('@api/client/ai-customer/graph/llm-config.util', () => ({
  resolveLlmConfig: jest.fn(() => ({ type: 'online', model: 'mock' })),
}));

jest.mock('./memory-key-schema-runtime', () => ({
  getEffectiveMemoryKeySchema: jest.fn(),
  getUnknownKeyPolicy: jest.fn(),
  getCoreMemoryKeyPairs: jest.fn(() => []),
  isMemoryKeyEnabled: jest.fn(() => true),
}));

jest.mock('@api/admin/ai-config/ai-config.runtime', () => ({
  getAiConfig: jest.fn(),
}));

import { createLlmFromConfig } from '@api/client/ai-customer/graph/llm-factory';
import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';
import {
  renderMetrics,
  resetMetricsForTest,
} from '@api/common/metrics/metrics';
import { AiMemoryService } from './ai-memory.service';
import type { MemoryKeyDef } from './memory-key-schema';
import {
  getEffectiveMemoryKeySchema,
  getUnknownKeyPolicy,
} from './memory-key-schema-runtime';

const createLlmMock = createLlmFromConfig as jest.Mock;
const getSchemaMock = getEffectiveMemoryKeySchema as jest.Mock;
const getPolicyMock = getUnknownKeyPolicy as jest.Mock;
const getAiConfigMock = getAiConfig as jest.Mock;

const schema: MemoryKeyDef[] = [
  {
    kind: 'preference',
    key: 'nickname',
    label: '昵称',
    description: '用户希望被称呼的昵称。',
    examples: ['叫我小王'],
    core: true,
    enabled: true,
  },
  {
    kind: 'preference',
    key: 'old',
    label: '旧称呼',
    description: '已停用的键。',
    examples: [],
    core: false,
    enabled: false,
  },
];

const extracted = JSON.stringify([
  { kind: 'preference', key: 'nickname', value: '小王' },
  { kind: 'fact', key: 'unregistered', value: '自由键' },
  { kind: 'preference', key: 'old', value: '旧值' },
  { kind: 'fact', key: 'order_id', value: '202611200001' },
]);

function makeService() {
  const prisma: any = {
    aiUserMemory: {},
    aiMemoryEvent: {},
    aiMemorySummary: {},
  };
  const service = new AiMemoryService(prisma, undefined, {
    get: jest.fn(),
  } as any);
  jest
    .spyOn((service as any).logger, 'warn')
    .mockImplementation(() => undefined);
  return service;
}

function llmReturns(content: string) {
  const invoke = jest.fn().mockResolvedValue({ content });
  createLlmMock.mockReturnValue({ invoke });
  return invoke;
}

beforeEach(() => {
  resetMetricsForTest();
  createLlmMock.mockReset();
  getSchemaMock.mockReset();
  getPolicyMock.mockReset();
  getAiConfigMock.mockReset();
});

describe('extractMemoriesWithLlm 键门禁', () => {
  it('drop 策略：未知键与停用键不落库并计数', async () => {
    getSchemaMock.mockReturnValue(schema);
    getPolicyMock.mockReturnValue('drop');
    llmReturns(extracted);
    const service = makeService();

    const result = await service.extractMemoriesWithLlm('我叫小王');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.facts.map((fact) => fact.key)).toEqual(['nickname']);
    const metrics = renderMetrics();
    expect(metrics).toMatch(
      /ai_memory_key_gate_total\{key="unregistered",result="dropped_unknown"\} 1/,
    );
    expect(metrics).toMatch(
      /ai_memory_key_gate_total\{key="old",result="disabled"\} 1/,
    );
    expect(metrics).toMatch(
      /ai_memory_key_gate_total\{key="order_id",result="business"\} 1/,
    );
  });

  it('allow 策略：未知键保留并标注，停用键仍拒绝', async () => {
    getSchemaMock.mockReturnValue(schema);
    getPolicyMock.mockReturnValue('allow');
    llmReturns(extracted);
    const service = makeService();

    const result = await service.extractMemoriesWithLlm('我叫小王');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.facts.map((fact) => fact.key)).toEqual([
      'nickname',
      'unregistered',
    ]);
    expect(renderMetrics()).toMatch(
      /ai_memory_key_gate_total\{key="unregistered",result="allow_unknown"\} 1/,
    );
  });

  it('抽取 prompt 注入生效 schema 字典，空 schema 不注入', async () => {
    getSchemaMock.mockReturnValue(schema);
    getPolicyMock.mockReturnValue('allow');
    const invoke = llmReturns('[]');
    const service = makeService();

    await service.extractMemoriesWithLlm('我叫小王');
    const systemPrompt = invoke.mock.calls[0][0][0].content as string;
    expect(systemPrompt).toContain('可抽取的长期记忆键');
    expect(systemPrompt).toContain('- preference.nickname（昵称）');
    expect(systemPrompt).not.toContain('preference.old');

    getSchemaMock.mockReturnValue([]);
    createLlmMock.mockReset();
    const emptyInvoke = llmReturns('[]');
    await service.extractMemoriesWithLlm('我叫小王');
    const emptyPrompt = emptyInvoke.mock.calls[0][0][0].content as string;
    expect(emptyPrompt).not.toContain('可抽取的长期记忆键');
  });
});

describe('applyFact 跨 key 裁决与停用键', () => {
  function fact(key: string) {
    return {
      kind: 'preference',
      key,
      value: '新值',
      confidence: 0.8,
      importance: 0.5,
      ttlDays: 365,
    };
  }

  function makeApplyService() {
    const prisma: any = {
      aiUserMemory: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        upsert: jest.fn().mockResolvedValue({}),
      },
      aiMemoryEvent: { create: jest.fn().mockResolvedValue({}) },
      $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };
    const service = new AiMemoryService(prisma, undefined, {
      get: jest.fn(),
    } as any);
    jest
      .spyOn((service as any).logger, 'warn')
      .mockImplementation(() => undefined);
    return { service, prisma };
  }

  it('跨 key 候选排除停用键', async () => {
    getSchemaMock.mockReturnValue(schema);
    const { service, prisma } = makeApplyService();

    await (service as any).applyFact(fact('alias'), { userId: 'u1' });

    const where = prisma.aiUserMemory.findMany.mock.calls[0][0].where;
    expect(where.key.notIn).toEqual(expect.arrayContaining(['alias', 'old']));
  });

  it('裁决 target 指向停用键时按 ADD 新建', async () => {
    getSchemaMock.mockReturnValue(schema);
    const { service, prisma } = makeApplyService();
    prisma.aiUserMemory.findMany.mockResolvedValue([
      { key: 'old', value: '旧值' },
    ]);
    (service as any).decideCrossKey = jest
      .fn()
      .mockResolvedValue({ action: 'UPDATE', targetKey: 'old' });

    const outcome = await (service as any).applyFact(fact('alias'), {
      userId: 'u1',
    });

    expect(outcome).toBe('written');
    expect(prisma.aiUserMemory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ key: 'alias', value: '新值' }),
      }),
    );
    expect(prisma.aiUserMemory.updateMany).not.toHaveBeenCalled();
  });

  it('memoryV2Enabled=false 时 v1 白名单抽取不受键 schema 门禁影响', async () => {
    getAiConfigMock.mockReturnValue(false);
    // 即使 schema 为空且策略为 drop，v1 也不读 schema。
    getSchemaMock.mockReturnValue([]);
    getPolicyMock.mockReturnValue('drop');
    const { service, prisma } = makeApplyService();

    const written = await service.recordFromUserMessage({
      userId: 'u1',
      text: '叫我小王，我在杭州',
    });

    expect(written).toBeGreaterThan(0);
    const keys = prisma.aiUserMemory.upsert.mock.calls.map(
      (call: any[]) => call[0].where.userId_kind_key.key,
    );
    expect(keys).toEqual(
      expect.arrayContaining(['language', 'addressAs', 'city']),
    );
    expect(prisma.aiUserMemory.create).not.toHaveBeenCalled();
    expect(renderMetrics()).not.toMatch(/ai_memory_key_gate_total\{/);
  });
});
