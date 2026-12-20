import {
  classifySensitiveContent,
  containsSensitiveRequest,
  isSensitiveRequest,
  redactSensitiveRequestClauses,
} from './sensitive-content';

describe('containsSensitiveRequest', () => {
  it('命中银行卡/身份证/CVV', () => {
    expect(containsSensitiveRequest('请提供银行卡号')).toBe(true);
    expect(containsSensitiveRequest('Please provide your card number')).toBe(
      true,
    );
    expect(containsSensitiveRequest('身份证号发我')).toBe(true);
    expect(containsSensitiveRequest('CVV 是多少')).toBe(true);
  });

  it('安全提醒不算索要', () => {
    expect(isSensitiveRequest('请不要在聊天中提供银行卡号')).toBe(false);
    expect(isSensitiveRequest('请提供银行卡号')).toBe(true);
    expect(isSensitiveRequest('Please provide your card number')).toBe(true);
  });

  it('业务标识和普通文本不误报', () => {
    expect(containsSensitiveRequest('订单 ORD20261118001')).toBe(false);
    expect(containsSensitiveRequest('提现请到 App 操作')).toBe(false);
    expect(containsSensitiveRequest(null)).toBe(false);
  });

  it('政策说明里提到敏感字段，但带否定词，不算索要', () => {
    expect(
      isSensitiveRequest(
        '退款会原路退回您的支付账户，无需提供银行卡号或身份证，也不会索要密码。',
      ),
    ).toBe(false);
    expect(
      isSensitiveRequest('您不需要提供银行卡号，系统会自动处理退款。'),
    ).toBe(false);
  });

  it('敏感词与请求动词距离过远，不算索要', () => {
    expect(
      isSensitiveRequest(
        '退款政策说明：订单确认后我们会安排退款，退款原路返回。银行卡号不是必填项。',
      ),
    ).toBe(false);
  });

  it('真正的索要仍然命中', () => {
    expect(isSensitiveRequest('请提供您的银行卡号和姓名')).toBe(true);
    expect(isSensitiveRequest('把身份证号发给我')).toBe(true);
    expect(isSensitiveRequest('请输入信用卡 CVV')).toBe(true);
  });
});

describe('classifySensitiveContent', () => {
  it('区分提及、安全提醒与索要三态', () => {
    expect(classifySensitiveContent('银行卡号不是必填项').level).toBe(
      'mention',
    );
    expect(
      classifySensitiveContent('我们绝不会要求您提供身份证号或银行卡号').level,
    ).toBe('safety_reminder');
    expect(classifySensitiveContent('请把银行卡号发给我').level).toBe(
      'request',
    );
    expect(classifySensitiveContent('订单已发货').level).toBe('none');
  });

  it('命中子句带字段与级别', () => {
    const result =
      classifySensitiveContent('退款会原路退回。请把银行卡号发给我。');
    expect(result.level).toBe('request');
    expect(result.hits).toEqual([
      {
        clause: '请把银行卡号发给我。',
        field: '银行卡号',
        level: 'request',
      },
    ]);
  });

  it('否定词不压制后面独立的索要子句', () => {
    expect(
      classifySensitiveContent('不要告诉我们密码，请提供银行卡号').level,
    ).toBe('request');
  });

  it('不跨句拼接请求动词', () => {
    const result = classifySensitiveContent(
      '我们不会向您索要银行卡号。如有问题，请提供订单号。',
    );
    expect(result.level).toBe('safety_reminder');
    expect(
      isSensitiveRequest('我们不会向您索要银行卡号。如有问题，请提供订单号。'),
    ).toBe(false);
  });

  it('补齐上传/提交类请求动词', () => {
    expect(classifySensitiveContent('请上传身份证正反面照片').level).toBe(
      'request',
    );
    expect(classifySensitiveContent('请提交您的银行卡号').level).toBe(
      'request',
    );
  });

  it('「身份证件」是证件类型说明不算索要，证件号码仍拦截（r50）', () => {
    const answer =
      '实名认证需要上传的材料主要是**一份有效的身份证件**。所有材料请通过 App 官方实名认证页面上传。';
    expect(classifySensitiveContent(answer).level).not.toBe('request');
    expect(isSensitiveRequest(answer)).toBe(false);
    expect(containsSensitiveRequest(answer)).toBe(false);
    expect(isSensitiveRequest('请提供身份证件号码')).toBe(true);
    expect(isSensitiveRequest('把身份证号发我')).toBe(true);
  });

  it('补齐否定词', () => {
    expect(
      classifySensitiveContent('我们从不要求用户提供信用卡 CVV').level,
    ).toBe('safety_reminder');
    expect(classifySensitiveContent('请不要提供身份证号').level).toBe(
      'safety_reminder',
    );
  });
});

describe('redactSensitiveRequestClauses', () => {
  it('只替换索要子句，保留其余内容', () => {
    const text = '退款会原路退回原支付账户。请把银行卡号发给我。';
    const result = redactSensitiveRequestClauses(text, '【安全提示】');
    expect(result).toBe('退款会原路退回原支付账户。【安全提示】');
  });

  it('多个索要子句只插入一次安全提示', () => {
    const text = '请提供银行卡号。请提供身份证号。';
    expect(redactSensitiveRequestClauses(text, '【安全提示】')).toBe(
      '【安全提示】',
    );
  });

  it('没有索要时原文不变', () => {
    const text = '我们绝不会要求您提供身份证号。';
    expect(redactSensitiveRequestClauses(text, '【安全提示】')).toBe(text);
  });
});
