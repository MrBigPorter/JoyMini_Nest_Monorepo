import { cloneDefaultSensitiveDomainReplyConfig } from '@api/common/ai/sensitive-domain-reply-schema';
import { isSensitiveRequest } from '@api/common/utils/sensitive-content';
import {
  renderSensitiveDomainReply,
  selectSensitiveDomainReply,
} from './sensitive-domain-replies';

function config() {
  return cloneDefaultSensitiveDomainReplyConfig();
}

function select(overrides: Record<string, unknown> = {}) {
  return selectSensitiveDomainReply({
    intent: 'kyc',
    labels: [],
    userText: '人脸识别不通过怎么办',
    enabled: true,
    pendingConfirm: null,
    config: config(),
    ...overrides,
  } as any);
}

describe('sensitive-domain-replies · 命中', () => {
  it('人脸识别不通过：返回预置排查步骤，不出现索要措辞', () => {
    const result = select();
    expect(result).not.toBeNull();
    expect(result!.templateKey).toBe('kyc_face_verification');
    expect(result!.language).toBe('zh');
    expect(result!.text).toContain('光线');
    expect(isSensitiveRequest(result!.text)).toBe(false);
  });

  it('证件上传失败：故障陈述也命中，不要求出现「怎么」', () => {
    const result = select({
      intent: '',
      labels: [{ label: 'kyc' }],
      userText: '身份证上传失败',
    });
    expect(result?.templateKey).toBe('kyc_document_upload');
    expect(result?.text).toContain('证件原件');
  });

  it('英文上传失败仍命中排查模板', () => {
    const result = select({
      intent: 'kyc',
      userText: 'My ID upload keeps failing, what can I do?',
    });
    expect(result?.templateKey).toBe('kyc_document_upload');
    expect(result?.language).toBe('en');
  });

  it('提现引导：返回站内路径，不索要银行卡号', () => {
    const result = select({
      intent: 'wallet',
      labels: [{ label: 'wallet' }],
      userText: '怎么提现',
    });
    expect(result?.templateKey).toBe('withdrawal_guide');
    expect(result?.text).toContain('钱包');
    expect(isSensitiveRequest(result!.text)).toBe(false);
  });

  it('问上传材料不是故障：不套排查模板，交给知识库（r50）', () => {
    expect(
      select({
        intent: 'kyc',
        labels: [{ label: 'kyc' }],
        userText: '实名认证要上传哪些材料',
      }),
    ).toBeNull();
  });

  it('英文材料问句同样不套排查模板', () => {
    expect(
      select({
        intent: 'kyc',
        userText: 'Which documents do I need to upload for KYC?',
      }),
    ).toBeNull();
  });

  it('提现失败不是指南能答的：不套提现指南模板（r36/r74）', () => {
    expect(
      select({
        intent: 'wallet',
        labels: [{ label: 'wallet' }],
        userText: '提现失败了怎么办',
      }),
    ).toBeNull();
  });

  it('英文提现失败同样不套指南模板', () => {
    expect(
      select({
        intent: 'wallet',
        userText: 'My withdrawal failed, what should I do?',
      }),
    ).toBeNull();
  });

  it('英文问句返回英文模板', () => {
    const result = select({
      intent: 'wallet',
      userText: 'How do I withdraw money?',
    });
    expect(result?.language).toBe('en');
    expect(result?.text).toContain('Withdraw');
    expect(result?.text).not.toMatch(/提现/);
  });

  it('英文人脸识别问句返回英文模板（spec 指定场景）', () => {
    const result = select({
      intent: 'kyc',
      userText: 'Face verification keeps failing, what should I do?',
    });
    expect(result?.templateKey).toBe('kyc_face_verification');
    expect(result?.language).toBe('en');
    expect(result?.text).toContain('face verification');
    expect(result?.text).not.toContain('人脸');
  });

  it('模板占位取不到时仍返回静态模板，不回落模型生成', () => {
    const result = select({
      intent: 'kyc',
      userText: '人脸识别不通过怎么办',
      config: {
        version: 1,
        templates: {
          kyc_face_verification: {
            zh: '当前认证状态：{kycStatus}\n请重新进入认证页再试。',
            en: 'Current status: {kycStatus}\nReopen the verification page and try again.',
          },
        },
      },
    });
    expect(result).not.toBeNull();
    expect(result?.text).toBe('请重新进入认证页再试。');
    expect(result?.text).not.toMatch(/\{/);
  });

  it('正则未命中的换问法由语义主题 + 故障信号兜底命中', () => {
    const userText = '对着镜头总提示不过，换了好几个地方试了';
    // 正则既没命中主题词（人脸/刷脸/面部），也没命中故障词
    expect(select({ intent: 'kyc', userText })).toBeNull();
    const result = select({
      intent: 'kyc',
      userText,
      semantic: {
        informational: false,
        failureReport: true,
        actionRequest: false,
        sensitiveTopic: 'kyc_face_verification',
      },
    });
    expect(result?.templateKey).toBe('kyc_face_verification');
  });

  it('语义判定为动作请求时，不套模板（交给 agent 走确认卡）', () => {
    const userText = '替我操作把钱弄出来';
    expect(
      select({
        intent: 'wallet',
        userText,
        semantic: {
          informational: true,
          failureReport: false,
          actionRequest: true,
          sensitiveTopic: 'withdrawal_guide',
        },
      }),
    ).toBeNull();
  });

  it('只有标签、意图为空也能命中', () => {
    const result = select({
      intent: '',
      labels: [{ label: 'kyc' }],
      userText: '人脸识别一直失败',
    });
    expect(result?.templateKey).toBe('kyc_face_verification');
  });
});

describe('sensitive-domain-replies · 回退', () => {
  it('开关关闭返回 null', () => {
    expect(select({ enabled: false })).toBeNull();
  });

  it('有待确认动作时不插模板', () => {
    expect(select({ pendingConfirm: { action: 'withdraw' } })).toBeNull();
  });

  it('显式动作请求「我要提现 100 元」走 agent', () => {
    expect(
      select({ intent: 'wallet', userText: '我要提现 100 元' }),
    ).toBeNull();
  });

  it('带金额的提现问题交给 agent', () => {
    expect(
      select({ intent: 'wallet', userText: '提现 100 元以内有手续费吗' }),
    ).toBeNull();
  });

  it('中英混合不猜语言，返回 null', () => {
    expect(
      select({ intent: 'wallet', userText: '怎么 withdraw' }),
    ).toBeNull();
  });

  it('第三种语言（非拉丁文字）返回 null', () => {
    expect(
      select({ intent: 'kyc', userText: '顔認証が通らない' }),
    ).toBeNull();
  });

  it('意图/标签不匹配时返回 null', () => {
    expect(
      select({ intent: 'order', labels: [{ label: 'order' }] }),
    ).toBeNull();
  });

  it('意图命中但主题没有匹配模板时返回 null', () => {
    expect(
      select({ intent: 'kyc', userText: 'KYC 审核要多久' }),
    ).toBeNull();
  });

  it('配置缺失或校验失败返回 null', () => {
    expect(select({ config: undefined })).toBeNull();
    expect(select({ config: { version: 1, templates: {} } })).toBeNull();
    expect(
      select({ config: { version: 1, templates: { withdrawal_guide: { zh: 'x' } } } }),
    ).toBeNull();
  });

  it('配置校验失败时记录告警，用户侧仍回退 agent', () => {
    const warn = jest.fn();
    const result = select({
      intent: 'wallet',
      userText: '怎么提现',
      config: { version: 1, templates: { withdrawal_guide: { zh: 'x' } } },
      warn,
    });

    expect(result).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('模板配置不可用');
    expect(warn.mock.calls[0][0]).toContain('缺少 en 版本');
  });

  it('配置里没有对应模板时返回 null', () => {
    expect(
      select({
        config: {
          version: 1,
          templates: {
            withdrawal_guide: { zh: '提现入口在钱包。', en: 'Withdraw in Wallet.' },
          },
        },
      }),
    ).toBeNull();
  });

  it('模板一旦构成索要敏感信息，运行时拒绝并回退 agent', () => {
    expect(
      select({
        intent: 'wallet',
        userText: '怎么提现',
        config: {
          version: 1,
          templates: {
            withdrawal_guide: {
              zh: '请提供身份证号，我们帮你处理。',
              en: 'Please provide your ID number.',
            },
          },
        },
      }),
    ).toBeNull();
  });
});

describe('sensitive-domain-replies · 占位渲染', () => {
  it('占位有值时替换', () => {
    expect(
      renderSensitiveDomainReply('当前状态：{kycStatus}\n请重试。', {
        kycStatus: '审核中',
      }),
    ).toBe('当前状态：审核中\n请重试。');
  });

  it('占位取不到时整行移除，不留半截话', () => {
    expect(
      renderSensitiveDomainReply('当前状态：{kycStatus}\n请重试。'),
    ).toBe('请重试。');
    expect(renderSensitiveDomainReply('入口：{entryPath}')).toBe('');
  });

  it('默认模板不含占位符，纯静态输出', () => {
    for (const template of Object.values(config().templates)) {
      expect(renderSensitiveDomainReply(template!.zh)).not.toMatch(/\{/);
      expect(renderSensitiveDomainReply(template!.en)).not.toMatch(/\{/);
    }
  });
});
