import {
  DEFAULT_SENSITIVE_DOMAIN_REPLY_TEMPLATES,
  cloneDefaultSensitiveDomainReplyConfig,
  normalizeSensitiveDomainReplyConfig,
} from './sensitive-domain-reply-schema';

function validConfig(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    templates: {
      withdrawal_guide: {
        zh: '提现入口：我的 → 钱包 → 提现。',
        en: 'Withdraw from Me → Wallet → Withdraw.',
      },
    },
    ...overrides,
  };
}

describe('sensitive-domain-reply-schema', () => {
  it('默认配置自身通过校验', () => {
    const parsed = normalizeSensitiveDomainReplyConfig(
      cloneDefaultSensitiveDomainReplyConfig(),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(Object.keys(parsed.value.templates).sort()).toEqual([
        'kyc_document_upload',
        'kyc_face_verification',
        'withdrawal_guide',
      ]);
    }
  });

  it('默认模板 zh / en 都有内容', () => {
    for (const template of Object.values(
      DEFAULT_SENSITIVE_DOMAIN_REPLY_TEMPLATES,
    )) {
      expect(template.zh.trim().length).toBeGreaterThan(0);
      expect(template.en.trim().length).toBeGreaterThan(0);
    }
  });

  it('缺少 en 版本时拒绝，并说明语言要求', () => {
    const parsed = normalizeSensitiveDomainReplyConfig(
      validConfig({
        templates: {
          withdrawal_guide: { zh: '提现入口在钱包。' },
        },
      }),
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.message).toContain('缺少 en');
      expect(parsed.message).toContain('zh / en 必须同时配置');
    }
  });

  it('缺少 zh 版本时拒绝', () => {
    const parsed = normalizeSensitiveDomainReplyConfig(
      validConfig({
        templates: {
          withdrawal_guide: { en: 'Withdraw from Wallet.' },
        },
      }),
    );
    expect(parsed.ok).toBe(false);
  });

  it('空字符串模板视为缺失', () => {
    const parsed = normalizeSensitiveDomainReplyConfig(
      validConfig({
        templates: {
          withdrawal_guide: { zh: '   ', en: 'Withdraw from Wallet.' },
        },
      }),
    );
    expect(parsed.ok).toBe(false);
  });

  it('未知模板 key 被拒绝', () => {
    const parsed = normalizeSensitiveDomainReplyConfig(
      validConfig({
        templates: {
          withdrawal_guide: { zh: '提现入口。', en: 'Withdraw.' },
          order_refund: { zh: '退款入口。', en: 'Refund here.' },
        },
      }),
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.message).toContain('order_refund');
    }
  });

  it('templates 为空对象被拒绝', () => {
    const parsed = normalizeSensitiveDomainReplyConfig(
      validConfig({ templates: {} }),
    );
    expect(parsed.ok).toBe(false);
  });

  it('非对象输入被拒绝', () => {
    expect(normalizeSensitiveDomainReplyConfig(null).ok).toBe(false);
    expect(normalizeSensitiveDomainReplyConfig([]).ok).toBe(false);
    expect(normalizeSensitiveDomainReplyConfig('x').ok).toBe(false);
  });

  it('未知字段被丢弃，缺失 version 归一为 1', () => {
    const parsed = normalizeSensitiveDomainReplyConfig(
      validConfig({ extra: true }),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value).toEqual({
        version: 1,
        templates: {
          withdrawal_guide: {
            zh: '提现入口：我的 → 钱包 → 提现。',
            en: 'Withdraw from Me → Wallet → Withdraw.',
          },
        },
      });
    }
  });

  it('版本不为 1 时拒绝', () => {
    expect(
      normalizeSensitiveDomainReplyConfig(validConfig({ version: 2 })).ok,
    ).toBe(false);
  });
});
