import { walletPromptConfig } from './wallet-prompt';
import { couponPromptConfig } from './coupon-prompt';
import { luckyPromptConfig } from './lucky-prompt';
import { userPromptConfig } from './user-prompt';
import { buildAgentPrompt } from '../prompt-builder';
import { findLegacyConflicts } from '../prompt-policy';

/** 把 AgentPromptConfig 展开成可做静态断言的纯文本。 */
function promptText(config: Record<string, any>): string {
  return JSON.stringify(config, null, 2);
}

describe('写操作 Prompt 口径', () => {
  const wallet = promptText(walletPromptConfig);

  it('wallet prompt 不再声称「唯一可写 Agent / 唯一需要 OTP」', () => {
    expect(wallet).not.toContain('唯一一个"能写操作"');
    expect(wallet).not.toContain('唯一一个需要 OTP');
    expect(wallet).not.toContain('Only write agent');
    expect(wallet).not.toContain('only write agent');
  });

  it('wallet prompt 不再把聊天提现一律推回 App', () => {
    expect(wallet).not.toContain('ONLY used through the App');
    expect(wallet).not.toContain('Do NOT call');
    expect(wallet).not.toContain('Withdrawals are completed in the App');
    expect(wallet).not.toContain('never execute a withdrawal from chat');
  });

  it('wallet prompt 保留提现业务规则（卡片 + OTP + 渠道账号）', () => {
    expect(wallet).toContain('SMS OTP');
    expect(wallet).toContain('applyWithdraw');
    expect(wallet).toContain('payout channel account');
  });

  it('wallet prompt 禁止收集卡号 / CVV / 密码 / 证件号', () => {
    expect(wallet).toMatch(/NEVER (ask for|collect)[^.]*card number/i);
    expect(wallet).toContain('CVV');
    expect(wallet).toContain('password');
    expect(wallet).toContain('government ID');
  });

  it('各域 prompt 不再复制确认流程口径（统一由运行时写策略注入）', () => {
    for (const config of [
      walletPromptConfig,
      couponPromptConfig,
      luckyPromptConfig,
      userPromptConfig,
    ]) {
      expect(findLegacyConflicts(promptText(config))).toEqual([]);
    }
  });

  it('user prompt 写操作口径一致：必填齐全就调工具，由运行时注入确认卡策略', () => {
    const user = promptText(userPromptConfig);
    expect(user).not.toContain('two-phase');
    expect(user).not.toContain('Two-phase');
    expect(user).toContain('call createAddress immediately');

    const assembled = buildAgentPrompt({
      ...userPromptConfig,
      userId: 'u1',
      runtimeTools: [
        { name: 'createAddress', description: 'create', kind: 'write' },
      ],
    });
    expect(assembled).toContain('## Write Operations (System-Enforced)');
    expect(assembled).toContain('confirmation card');
    expect(assembled).toContain('`createAddress`');
  });
});
