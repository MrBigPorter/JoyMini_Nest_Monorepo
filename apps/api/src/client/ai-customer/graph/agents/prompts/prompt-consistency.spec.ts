import { CODE_PROMPTS } from './code-prompts';
import { buildAgentPrompt } from '../prompt-builder';
import {
  findLegacyConflicts,
  buildWriteOperationPolicy,
} from '../prompt-policy';
import { validatePromptConfig } from '../prompt-config.validator';

const WRITE_TOOLS_BY_DOMAIN: Record<string, string[]> = {
  user: ['createAddress', 'updateAddress', 'deleteAddress'],
  wallet: ['applyWithdraw'],
  coupon: ['claimCoupon', 'redeemCoupon'],
  'lucky-draw': ['draw'],
  kyc: [],
  order: [],
  product: [],
};

function runtimeToolsFor(domain: string) {
  const writes = new Set(WRITE_TOOLS_BY_DOMAIN[domain] ?? []);
  return [
    { name: `${domain}ReadTool`, description: 'Read data', kind: 'read' as const },
    ...Array.from(writes).map((name) => ({
      name,
      description: `Write ${name}`,
      kind: 'write' as const,
    })),
  ];
}

describe('Prompt 组装一致性', () => {
  for (const [domain, config] of Object.entries(CODE_PROMPTS)) {
    describe(domain, () => {
      it('源码配置不含旧口径 / 矛盾措辞', () => {
        expect(findLegacyConflicts(JSON.stringify(config))).toEqual([]);
      });

      it('源码配置通过结构校验', () => {
        const result = validatePromptConfig(config);
        expect(result.errors).toEqual([]);
      });

      it('组装后不含 legacy availableTools 快照，工具描述来自 live runtimeTools', () => {
        const tools = runtimeToolsFor(domain);
        const prompt = buildAgentPrompt({
          ...config,
          userId: 'u1',
          availableTools: '1. **Legacy Snapshot Tool** - stale snapshot',
          runtimeTools: tools,
        });
        expect(prompt).not.toContain('Legacy Snapshot Tool');
        expect(prompt).toContain(`**${tools[0].name}** - Read data`);
      });

      it('写操作策略只在绑定写工具时注入', () => {
        const tools = runtimeToolsFor(domain);
        const prompt = buildAgentPrompt({
          ...config,
          userId: 'u1',
          runtimeTools: tools,
        });
        const hasWrite = tools.some((t) => t.kind === 'write');
        if (hasWrite) {
          expect(prompt).toContain(buildWriteOperationPolicy(tools));
          expect(prompt).toContain('## Write Operations (System-Enforced)');
        } else {
          expect(prompt).not.toContain('## Write Operations (System-Enforced)');
        }
      });

      it('组装结果不含旧口径措辞', () => {
        const prompt = buildAgentPrompt({
          ...config,
          userId: 'u1',
          runtimeTools: runtimeToolsFor(domain),
        });
        expect(findLegacyConflicts(prompt)).toEqual([]);
      });
    });
  }
});
