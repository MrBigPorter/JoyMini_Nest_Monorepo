import { AgentPromptConfig } from '@api/client/ai-customer/graph/agents/prompt-builder';
import {
  renderMetrics,
  resetMetricsForTest,
} from '@api/common/metrics/metrics';
import { deepMerge, PromptResolverService } from './prompt-resolver.service';

const tsConfig: Omit<AgentPromptConfig, 'userId'> = {
  role: 'TS role',
  domainName: 'wallet',
  workflow: 'TS workflow',
  examples: 'TS examples',
  scopeRestriction: {
    domain: 'wallet',
    handles: ['balance', 'withdraw'],
    outside: ['orders'],
  },
  hardRules: ['rule-a'],
  flowContext: false,
};

function build(dbPrompt: any, reject = false) {
  const prisma: any = {
    knowledgePrompt: {
      findMany: reject
        ? jest.fn().mockRejectedValue(new Error('db down'))
        : jest.fn().mockResolvedValue(dbPrompt ? [dbPrompt] : []),
    },
  };
  return new PromptResolverService(prisma);
}

describe('PromptResolverService.mergeConfig', () => {
  it('DB 只覆盖显式字段，未提供的保留 TS 默认', async () => {
    const service = build({
      name: 'wallet',
      versions: [
        {
          version: 2,
          config: {
            role: 'DB role',
            scopeRestriction: { handles: ['balance'] },
          },
        },
      ],
    });

    const result = await service.mergeConfig('wallet', tsConfig);

    expect(result.version).toBe(2);
    expect(result.config.role).toBe('DB role');
    expect(result.config.workflow).toBe('TS workflow');
    expect(result.config.examples).toBe('TS examples');
    expect(result.config.scopeRestriction).toEqual({
      domain: 'wallet',
      handles: ['balance'],
      outside: ['orders'],
    });
    expect(result.config.hardRules).toEqual(['rule-a']);
  });

  it('兼容历史命名 wallet-agent', async () => {
    const service = build({
      name: 'wallet-agent',
      versions: [{ version: 3, config: { role: 'legacy role' } }],
    });

    const result = await service.mergeConfig('wallet', tsConfig);
    expect(result.version).toBe(3);
    expect(result.config.role).toBe('legacy role');
  });

  it('数组整体替换，不拼接', async () => {
    const merged = deepMerge(
      { hardRules: ['a', 'b'], nested: { x: 1, y: 2 } },
      { hardRules: ['c'], nested: { y: 3 } },
    );
    expect(merged).toEqual({ hardRules: ['c'], nested: { x: 1, y: 3 } });
  });

  it('DB 里的 userId 被丢弃，身份只能来自请求上下文', async () => {
    const service = build({
      name: 'wallet',
      versions: [
        {
          version: 1,
          config: { role: 'DB role', userId: 'attacker' },
        },
      ],
    });

    const result = await service.mergeConfig('wallet', tsConfig);
    expect((result.config as any).userId).toBeUndefined();
  });

  it('DB 里的 availableTools / runtimeTools 快照被丢弃，selectedTools 保留', async () => {
    const service = build({
      name: 'wallet',
      versions: [
        {
          version: 4,
          config: {
            role: 'DB role',
            availableTools: '1. **Legacy Snapshot Tool** - stale',
            runtimeTools: [{ name: 'injectedByDb', kind: 'write' }],
            selectedTools: ['getWalletBalance'],
          },
        },
      ],
    });

    const result = await service.mergeConfig('wallet', {
      ...tsConfig,
      availableTools: '1. **TsLegacy** - stale',
      runtimeTools: [{ name: 'tsInjected', kind: 'write' }],
    } as any);

    const config = result.config as any;
    expect(config.availableTools).toBeUndefined();
    expect(config.runtimeTools).toBeUndefined();
    expect(config.selectedTools).toEqual(['getWalletBalance']);
  });

  it('没有 override 时返回 TS 默认', async () => {
    const service = build(null);
    const result = await service.mergeConfig('wallet', tsConfig);
    expect(result.config).toEqual(tsConfig);
    expect(result.version).toBeNull();
  });

  it('DB 异常时回退 TS 默认，不阻塞流水线', async () => {
    const service = build(null, true);
    const result = await service.mergeConfig('wallet', tsConfig);
    expect(result.config).toEqual(tsConfig);
    expect(result.version).toBeNull();
  });
});

describe('PromptResolverService · 失败可观测与多实例一致', () => {
  beforeEach(() => resetMetricsForTest());

  it('读取失败：递增失败计数并回落 TS 默认', async () => {
    const service = build(null, true);
    const result = await service.mergeConfig('wallet', tsConfig);

    expect(result).toEqual({
      config: tsConfig,
      version: null,
      promptName: null,
    });
    expect(renderMetrics()).toContain(
      'ai_prompt_resolve_failures_total{domain="wallet"} 1',
    );
  });

  it('同一 DB 上的两个实例解析出相同版本', async () => {
    const dbPrompt = {
      name: 'wallet',
      versions: [{ version: 7, config: { role: 'DB role' } }],
    };
    const prisma: any = {
      knowledgePrompt: {
        findMany: jest.fn().mockResolvedValue([dbPrompt]),
      },
    };
    const instanceA = new PromptResolverService(prisma);
    const instanceB = new PromptResolverService(prisma);

    const [a, b] = await Promise.all([
      instanceA.mergeConfig('wallet', tsConfig),
      instanceB.mergeConfig('wallet', tsConfig),
    ]);

    expect(a.version).toBe(7);
    expect(b.version).toBe(7);
    expect(a.promptName).toBe('wallet');
    expect(b.promptName).toBe('wallet');
  });
});
