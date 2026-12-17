import { luckyPromptConfig } from './lucky-prompt';

describe('抽奖提示词身份注入与接地', () => {
  const text = JSON.stringify(luckyPromptConfig);

  it('不要求向工具传递 userId，身份由系统注入', () => {
    expect(text).not.toContain('userId=');
    expect(text).not.toMatch(/must pass userId parameter/i);
    expect(luckyPromptConfig.workflow).toMatch(
      /system injects the user id automatically/i,
    );
    expect(luckyPromptConfig.examples).toContain('draw(ticketId="[ticketId]")');
    expect(luckyPromptConfig.examples).toContain('listTickets()');
  });

  it('声明免费票源且不承诺售票、退款或固定开奖时效', () => {
    expect(text).toMatch(/tickets are issued FREE from eligible orders/i);
    expect(text).toMatch(/Tickets are NOT sold/i);
    expect(text).toMatch(/Do NOT mention a ticket price, buying tickets/i);
    expect(text).toMatch(/non-winner refunds/i);
    expect(text).toMatch(/fixed draw schedules/i);
  });

  it('禁止编造奖品信息并仅在用户明确要求时抽奖', () => {
    expect(text).toMatch(/Do NOT invent prize lists, odds, stock, or draw times/i);
    expect(text).toMatch(/only call the draw tool when the user explicitly asks/i);
    expect(text).toMatch(/Group purchase winner/i);
    expect(text).toMatch(/weighted by purchase entries/i);
  });
});
