import { AiUsageService } from './ai-usage.service';

const ORIGINAL_DAILY_LIMIT = process.env.AI_DAILY_TOKEN_LIMIT;
const PRICE_ENV_KEYS = [
  'AI_PRICE_INPUT_PER_1M',
  'AI_PRICE_OUTPUT_PER_1M',
  'AI_COST_CURRENCY',
  'AI_LLM_TYPE',
  'OLLAMA_MODEL',
] as const;
const ORIGINAL_PRICE_ENV = Object.fromEntries(
  PRICE_ENV_KEYS.map((key) => [key, process.env[key]]),
);

/** 按 userId 聚合（区间合计）与按 userId+date（每日）区分 groupBy 调用。 */
function mockGroupBy(
  prisma: any,
  rangeGroups: Array<{ userId: string; totalTokens: number }>,
  dailyGroups: Array<{ userId: string; totalTokens: number }>,
) {
  prisma.aiUsageDaily.groupBy.mockImplementation((args: any) => {
    const rows = args.by?.includes('date') ? dailyGroups : rangeGroups;
    return Promise.resolve(
      rows.map((row) => ({
        userId: row.userId,
        _sum: {
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: row.totalTokens,
          requests: 0,
        },
      })),
    );
  });
}

afterEach(() => {
  if (ORIGINAL_DAILY_LIMIT === undefined) {
    delete process.env.AI_DAILY_TOKEN_LIMIT;
  } else {
    process.env.AI_DAILY_TOKEN_LIMIT = ORIGINAL_DAILY_LIMIT;
  }
  for (const key of PRICE_ENV_KEYS) {
    if (ORIGINAL_PRICE_ENV[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = ORIGINAL_PRICE_ENV[key];
    }
  }
});

function makeService() {
  const prisma: any = {
    aiUsageDaily: {
      aggregate: jest.fn().mockResolvedValue({
        _sum: {
          promptTokens: 100,
          completionTokens: 50,
          totalTokens: 150,
          requests: 2,
        },
      }),
      groupBy: jest.fn().mockResolvedValue([]),
      findMany: jest.fn().mockResolvedValue([{ userId: 'u1' }]),
    },
    user: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'u1',
          nickname: 'Alice',
          phone: '13800138000',
          avatar: null,
        },
      ]),
      findUnique: jest.fn().mockResolvedValue({
        id: 'u1',
        nickname: 'Alice',
        phone: '13800138000',
        avatar: null,
      }),
    },
  };
  return { service: new AiUsageService(prisma), prisma };
}

describe('AiUsageService', () => {
  it('summary 返回汇总、口径与配额', async () => {
    const { service } = makeService();
    const result = await service.summary('2026-11-01', '2026-11-20');

    expect(result.totals).toEqual({
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      requests: 2,
      users: 1,
    });
    expect(result.coverage.scope).toBe('ai-customer-main-path');
    expect(result.coverage.note).toContain('UTC');
    expect(result.quota.dailyTokenLimit).toBeGreaterThan(0);
  });

  it('users 返回脱敏手机号与超限标记', async () => {
    const { service, prisma } = makeService();
    mockGroupBy(
      prisma,
      [{ userId: 'u1', totalTokens: 150 }],
      [{ userId: 'u1', totalTokens: 150 }],
    );

    const result = await service.users({ page: 1, pageSize: 20 });

    expect(result.list[0]).toMatchObject({
      userId: 'u1',
      nickname: 'Alice',
      phoneMasked: '138****8000',
      totalTokens: 150,
      maxDailyTokens: 150,
      overDailyLimit: false,
    });
  });

  it('区间合计超限但单日未超限：overDailyLimit 为 false', async () => {
    process.env.AI_DAILY_TOKEN_LIMIT = '1000';
    const { service, prisma } = makeService();
    mockGroupBy(
      prisma,
      [{ userId: 'u1', totalTokens: 1800 }],
      [
        { userId: 'u1', totalTokens: 600 },
        { userId: 'u1', totalTokens: 600 },
        { userId: 'u1', totalTokens: 600 },
      ],
    );

    const result = await service.users({ page: 1, pageSize: 20 });

    expect(result.list[0]).toMatchObject({
      totalTokens: 1800,
      maxDailyTokens: 600,
      overDailyLimit: false,
    });
  });

  it('存在单日超限：overDailyLimit 为 true', async () => {
    process.env.AI_DAILY_TOKEN_LIMIT = '1000';
    const { service, prisma } = makeService();
    mockGroupBy(
      prisma,
      [{ userId: 'u1', totalTokens: 2200 }],
      [
        { userId: 'u1', totalTokens: 400 },
        { userId: 'u1', totalTokens: 1500 },
        { userId: 'u1', totalTokens: 300 },
      ],
    );

    const result = await service.users({ page: 1, pageSize: 20 });

    expect(result.list[0]).toMatchObject({
      totalTokens: 2200,
      maxDailyTokens: 1500,
      overDailyLimit: true,
    });
  });

  it('用户详情返回按天序列', async () => {
    const { service, prisma } = makeService();
    prisma.aiUsageDaily.findMany.mockResolvedValue([
      {
        date: new Date('2026-11-20T00:00:00Z'),
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        requests: 1,
      },
    ]);

    const result = await service.userDetail('u1');

    expect((result.user as any).phone).toBe('138****8000');
    expect(result.daily[0]).toMatchObject({
      date: '2026-11-20',
      totalTokens: 15,
    });
  });

  it('显式 env 单价优先于模型默认价目', async () => {
    process.env.AI_PRICE_INPUT_PER_1M = '1';
    process.env.AI_PRICE_OUTPUT_PER_1M = '2';
    const { service } = makeService();

    const result = await service.summary();

    expect(result.pricing).toMatchObject({
      configured: true,
      source: 'env',
      inputPer1M: 1,
      outputPer1M: 2,
      model: null,
    });
    // 100 prompt × $1/1M + 50 completion × $2/1M
    expect(result.cost.totalCost).toBeCloseTo(0.0002, 6);
  });

  it('未配 env 时按当前聊天模型默认价目估算', async () => {
    delete process.env.AI_PRICE_INPUT_PER_1M;
    delete process.env.AI_PRICE_OUTPUT_PER_1M;
    delete process.env.OLLAMA_MODEL;
    process.env.AI_LLM_TYPE = 'online';
    const { service } = makeService();

    const result = await service.summary();

    expect(result.pricing).toMatchObject({
      configured: true,
      source: 'default',
      model: 'deepseek-chat',
      currency: 'USD',
      inputPer1M: 0.27,
      outputPer1M: 1.1,
    });
    // 100 × $0.27/1M + 50 × $1.10/1M
    expect(result.cost.totalCost).toBeCloseTo(0.000082, 6);
  });

  it('local 模式且模型无默认价时保持未配置', async () => {
    delete process.env.AI_PRICE_INPUT_PER_1M;
    delete process.env.AI_PRICE_OUTPUT_PER_1M;
    delete process.env.OLLAMA_MODEL;
    process.env.AI_LLM_TYPE = 'local';
    const { service } = makeService();

    const result = await service.summary();

    expect(result.pricing).toMatchObject({
      configured: false,
      source: null,
      model: 'qwen3.5:0.8b',
    });
    expect(result.cost.configured).toBe(false);
    expect(result.cost.totalCost).toBe(0);
  });
});
