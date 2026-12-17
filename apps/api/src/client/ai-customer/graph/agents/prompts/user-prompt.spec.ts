import { userPromptConfig } from './user-prompt';

describe('用户提示词 VIP 与身份边界', () => {
  const text = JSON.stringify(userPromptConfig);

  it('身份由系统注入，示例不传 userId', () => {
    expect(text).not.toContain('userId=');
    expect(text).toMatch(/system injects the user id automatically/i);
    expect(userPromptConfig.examples).toContain('getUserProfile()');
  });

  it('VIP 仅描述存储字段且不编造权益', () => {
    expect(text).toContain('stored VIP level number/label');
    expect(text).toContain('0 Normal, 1 VIP1, 2 VIP2, 3 VIP3');
    expect(text).toMatch(/no implemented VIP tier rules or benefits/i);
    expect(text).toMatch(/Do NOT promise or invent VIP tiers/i);
    expect(text).not.toMatch(/VIP membership level/i);
  });
});
