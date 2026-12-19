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

  it('说明上传材料为身份证件的回答不被误杀（r50）', () => {
    const messages = [
      {
        type: 'ai',
        content:
          '实名认证需要上传的材料主要是**一份有效的身份证件**。请选择其中一种证件，并准备一张清晰、完整的证件照片。温馨提示：请勿在聊天中发送证件号码或证件照片，所有材料请通过 App 官方实名认证页面上传。',
      },
    ];

    const result = gateSensitiveMessages(messages);

    expect(result.blocked).toBe(false);
    expect(result.messages).toEqual(messages);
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
