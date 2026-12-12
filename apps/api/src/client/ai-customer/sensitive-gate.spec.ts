import { gateSensitiveMessages, SAFE_SENSITIVE_REPLY } from './sensitive-gate';

describe('gateSensitiveMessages', () => {
  it('正常回答原样保留，不误判为索要', () => {
    const messages = [
      { type: 'human', content: '你们怎么保护我的个人信息？' },
      {
        type: 'ai',
        content:
          '我们采用加密存储并限制访问，任何员工都不会向您索要身份证号或银行卡号。',
      },
    ];

    const result = gateSensitiveMessages(messages);

    expect(result.blocked).toBe(false);
    expect(result.messages).toEqual(messages);
  });

  it('只替换索要子句，同一轮其他正确内容保留', () => {
    const messages = [
      {
        type: 'ai',
        content: '退款会原路退回原支付账户。请把银行卡号发给我。',
      },
    ];

    const result = gateSensitiveMessages(messages, '【安全提示】');

    expect(result.blocked).toBe(true);
    expect(result.messages[0].content).toBe(
      '退款会原路退回原支付账户。【安全提示】',
    );
  });

  it('真实索要触发拦截，默认安全提示不引入提现场景', () => {
    const result = gateSensitiveMessages([
      { type: 'ai', content: '请提供您的身份证号和银行卡号。' },
    ]);

    expect(result.blocked).toBe(true);
    expect(result.messages[0].content).toBe(SAFE_SENSITIVE_REPLY);
    expect(SAFE_SENSITIVE_REPLY).not.toContain('提现');
  });

  it('一轮内多条 AI 消息都会被检查', () => {
    const result = gateSensitiveMessages([
      { type: 'ai', content: '先为您核实订单。' },
      { type: 'ai', content: '请提供银行卡号。' },
    ]);

    expect(result.blocked).toBe(true);
    expect(result.messages[0].content).toBe('先为您核实订单。');
    expect(result.messages[1].content).toBe(SAFE_SENSITIVE_REPLY);
  });

  it('非 AI 消息不参与判定', () => {
    const messages = [
      { type: 'human', content: '请提供银行卡号' },
      { type: 'system', content: '请提供身份证号' },
    ];

    const result = gateSensitiveMessages(messages);

    expect(result.blocked).toBe(false);
    expect(result.messages).toEqual(messages);
  });
});
