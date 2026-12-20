import {
  AI_CONFIG_DEFINITIONS,
  isSecretLikeKey,
  listAiConfigDefinitions,
  lookupAiConfigDefinition,
  resolveFallbackValue,
  validateAiConfigValue,
} from './ai-config.registry';
import { cloneDefaultSensitiveDomainReplyConfig } from '@api/common/ai/sensitive-domain-reply-schema';

function defOf(key: string) {
  const found = lookAiConfigDefinitionForTest(key);
  if (!found) throw new Error(`missing definition ${key}`);
  return found;
}

function lookAiConfigDefinitionForTest(key: string) {
  const result = lookupAiConfigDefinition(key);
  return result.ok ? result.def : undefined;
}

describe('ai-config.registry', () => {
  const originalEnv = process.env;

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('所有注册项 key 唯一且不会命中密钥规则', () => {
    const keys = AI_CONFIG_DEFINITIONS.map((def) => def.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) {
      expect(isSecretLikeKey(key)).toBe(false);
    }
  });

  it('未注册 key 被拒绝', () => {
    const result = lookupAiConfigDefinition('intent.notRegistered');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('未注册');
  });

  it('密钥语义 key 即使未注册也被拒绝', () => {
    for (const key of [
      'llm.apiKey',
      'db.password',
      'redis.dsn',
      'jwt.secret',
    ]) {
      expect(isSecretLikeKey(key)).toBe(true);
      const result = lookupAiConfigDefinition(key);
      expect(result.ok).toBe(false);
    }
    // 限额类 key 不误伤
    expect(isSecretLikeKey('usage.dailyTokenLimit')).toBe(false);
    expect(isSecretLikeKey('usage.sessionTokenLimit')).toBe(false);
  });

  it('数字越界被拒绝', () => {
    const def = defOf('intent.llmFallbackScore');
    expect(validateAiConfigValue(def, 1.5).ok).toBe(false);
    expect(validateAiConfigValue(def, -0.1).ok).toBe(false);
    const ok = validateAiConfigValue(def, '0.42');
    expect(ok).toEqual({ ok: true, value: 0.42 });
  });

  it('语义章节扩选配置默认值与边界', () => {
    expect(
      defOf('retrieval.sectionExpansion.semanticEnabled').defaultValue,
    ).toBe(true);
    const threshold = defOf('retrieval.sectionExpansion.semanticThreshold');
    expect(threshold.defaultValue).toBe(0.45);
    expect(validateAiConfigValue(threshold, 0.45).ok).toBe(true);
    expect(validateAiConfigValue(threshold, 1.2).ok).toBe(false);
    expect(
      defOf('retrieval.sectionExpansion.semanticSectionMaxTokens').defaultValue,
    ).toBe(700);
    expect(
      defOf('retrieval.sectionExpansion.semanticDocMaxTokens').defaultValue,
    ).toBe(2000);
    expect(
      defOf('retrieval.sectionExpansion.semanticTotalMaxTokens').defaultValue,
    ).toBe(2500);
  });

  it('枚举外取值被拒绝，大小写归一', () => {
    const def = defOf('security.injectionMode');
    expect(validateAiConfigValue(def, 'strict').ok).toBe(false);
    expect(validateAiConfigValue(def, ' LOG ')).toEqual({
      ok: true,
      value: 'log',
    });
  });

  it('布尔值接受 boolean 与 true/false 字符串', () => {
    const def = defOf('switches.feedbackUi');
    expect(validateAiConfigValue(def, true)).toEqual({ ok: true, value: true });
    expect(validateAiConfigValue(def, 'FALSE')).toEqual({
      ok: true,
      value: false,
    });
    expect(validateAiConfigValue(def, 'yes').ok).toBe(false);
  });

  it('无覆盖时默认值与 env 兜底和现状一致', () => {
    process.env = { ...originalEnv };
    delete process.env.RAG_RELEVANCE_FLOOR;
    expect(resolveFallbackValue(defOf('retrieval.relevanceFloor'))).toEqual({
      value: 0.03,
      source: 'default',
    });

    process.env.RAG_RELEVANCE_FLOOR = '0.12';
    expect(resolveFallbackValue(defOf('retrieval.relevanceFloor'))).toEqual({
      value: 0.12,
      source: 'env',
    });

    // 非法 env 不抛错，回落默认值
    process.env.RAG_RELEVANCE_FLOOR = 'not-a-number';
    expect(resolveFallbackValue(defOf('retrieval.relevanceFloor'))).toEqual({
      value: 0.03,
      source: 'default',
    });

    delete process.env.SUPPORT_SLA_MINUTES;
    expect(resolveFallbackValue(defOf('support.slaMinutes'))).toEqual({
      value: 5,
      source: 'default',
    });
  });

  it('resolveDefault 覆盖静态默认（模型名随部署推理）', () => {
    process.env = { ...originalEnv };
    delete process.env.OLLAMA_MODEL;
    process.env.AI_LLM_TYPE = 'online';
    expect(resolveFallbackValue(defOf('llm.model')).value).toBe(
      'deepseek-chat',
    );

    process.env.AI_LLM_TYPE = 'local';
    expect(resolveFallbackValue(defOf('llm.model')).value).toBe('qwen3.5:0.8b');

    process.env.OLLAMA_MODEL = 'deepseek-reasoner';
    expect(resolveFallbackValue(defOf('llm.model'))).toEqual({
      value: 'deepseek-reasoner',
      source: 'env',
    });
  });

  it('滚动摘要开关默认关闭、热生效，可用 env 兜底', () => {
    const def = defOf('switches.summaryEnabled');
    expect(def.type).toBe('boolean');
    expect(def.defaultValue).toBe(false);
    expect(def.highRisk).toBe(true);
    expect(def.appliesAt).toBe('runtime');
    expect(def.env).toBe('AI_SUMMARY_ENABLED');
    expect(validateAiConfigValue(def, 'true')).toEqual({
      ok: true,
      value: true,
    });

    process.env.AI_SUMMARY_ENABLED = 'true';
    expect(resolveFallbackValue(def)).toEqual({ value: true, source: 'env' });
  });

  it('记忆 v2 开关默认关闭、热生效，可用 env 兜底', () => {
    const def = defOf('switches.memoryV2Enabled');
    expect(def.type).toBe('boolean');
    expect(def.defaultValue).toBe(false);
    expect(def.highRisk).toBe(true);
    expect(def.appliesAt).toBe('runtime');
    expect(def.env).toBe('AI_MEMORY_V2_ENABLED');
    expect(validateAiConfigValue(def, 'true')).toEqual({
      ok: true,
      value: true,
    });

    process.env.AI_MEMORY_V2_ENABLED = 'true';
    expect(resolveFallbackValue(def)).toEqual({ value: true, source: 'env' });
  });

  it('评测开关默认开启，显式 false 才关闭，development 恒开', () => {
    const def = defOf('switches.evalEnabled');
    expect(def.type).toBe('boolean');
    expect(def.defaultValue).toBe(true);
    expect(def.env).toBe('AI_EVAL_ENABLED');

    const env = process.env as Record<string, string | undefined>;

    delete env.AI_EVAL_ENABLED;
    env.NODE_ENV = 'test';
    expect(resolveFallbackValue(def)).toEqual({
      value: true,
      source: 'default',
    });

    env.AI_EVAL_ENABLED = 'false';
    expect(resolveFallbackValue(def)).toEqual({
      value: false,
      source: 'env',
    });

    env.AI_EVAL_ENABLED = 'true';
    expect(resolveFallbackValue(def)).toEqual({ value: true, source: 'env' });

    // development 下即使显式 false 也视为开启（与既有行为一致）。
    env.NODE_ENV = 'development';
    env.AI_EVAL_ENABLED = 'false';
    expect(resolveFallbackValue(def)).toEqual({
      value: true,
      source: 'default',
    });
  });

  it('schema 视图不包含任何密钥字段', () => {
    const defs = listAiConfigDefinitions();
    expect(defs.length).toBeGreaterThanOrEqual(25);
    const keys = defs.map((def) => def.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'switches.feedbackUi',
        'switches.summaryEnabled',
        'security.injectionMode',
        'intent.llmFallbackScore',
        'retrieval.relevanceFloor',
        'support.slaMinutes',
        'usage.dailyTokenLimit',
        'traces.retentionDays',
        'llm.model',
        'eval.maxJudgeErrorRate',
        'session.attributeSchema',
        'switches.sessionAttributeLlm',
      ]),
    );
  });

  it('json 类型必须提供 validate 钩子', () => {
    for (const def of listAiConfigDefinitions()) {
      if (def.type === 'json') {
        expect(typeof def.validate).toBe('function');
      }
    }
  });

  it('会话属性 schema 写入经结构校验并归一化', () => {
    const def = defOf('session.attributeSchema');
    expect(def.type).toBe('json');

    const valid = validateAiConfigValue(def, [
      {
        key: 'deadline',
        label: '时间约束',
        category: 'recommendation',
        valueType: 'text',
        description: '收货或使用时间',
        examples: ['下周三要用'],
        maxChars: 30,
      },
    ]);
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(Array.isArray(valid.value)).toBe(true);
      expect((valid.value as any[])[0].key).toBe('deadline');
    }

    const duplicate = validateAiConfigValue(def, [
      {
        key: 'budget',
        label: '预算',
        category: 'recommendation',
        valueType: 'number',
        description: 'x',
      },
      {
        key: 'budget',
        label: '预算2',
        category: 'recommendation',
        valueType: 'number',
        description: 'y',
      },
    ]);
    expect(duplicate.ok).toBe(false);

    const toolKey = validateAiConfigValue(def, [
      {
        key: 'walletBalance',
        label: '余额',
        category: 'wallet',
        valueType: 'text',
        description: 'x',
      },
    ]);
    expect(toolKey.ok).toBe(false);
  });

  it('会话属性模型抽取开关默认开启', () => {
    const def = defOf('switches.sessionAttributeLlm');
    expect(def.type).toBe('boolean');
    expect(resolveFallbackValue(def)).toEqual({
      value: true,
      source: 'default',
    });
  });

  it('敏感业务域固定回复默认开启，env 可关闭', () => {
    const def = defOf('switches.sensitiveDomainRepliesEnabled');
    expect(def.type).toBe('boolean');
    expect(def.defaultValue).toBe(true);
    expect(def.highRisk).toBe(true);
    expect(resolveFallbackValue(def)).toEqual({
      value: true,
      source: 'default',
    });

    process.env.AI_SENSITIVE_DOMAIN_REPLIES_ENABLED = 'false';
    expect(resolveFallbackValue(def)).toEqual({ value: false, source: 'env' });
  });

  it('敏感业务域回复模板写入经结构校验', () => {
    const def = defOf('support.sensitiveDomainReplies');
    expect(def.type).toBe('json');
    expect(def.appliesAt).toBe('runtime');

    const valid = validateAiConfigValue(
      def,
      cloneDefaultSensitiveDomainReplyConfig(),
    );
    expect(valid.ok).toBe(true);

    const missingEn = validateAiConfigValue(def, {
      version: 1,
      templates: { withdrawal_guide: { zh: '提现入口在钱包。' } },
    });
    expect(missingEn.ok).toBe(false);

    const unknownKey = validateAiConfigValue(def, {
      version: 1,
      templates: {
        withdrawal_guide: { zh: '提现入口。', en: 'Withdraw here.' },
        order_refund: { zh: '退款入口。', en: 'Refund here.' },
      },
    });
    expect(unknownKey.ok).toBe(false);
  });

  it('章节级入库默认开启、热生效，可一键回退旧切分', () => {
    const def = defOf('ingest.sectionIndex.enabled');
    expect(def.group).toBe('ingest');
    expect(def.type).toBe('boolean');
    expect(def.defaultValue).toBe(true);
    expect(def.appliesAt).toBe('runtime');
    expect(validateAiConfigValue(def, 'false')).toEqual({
      ok: true,
      value: false,
    });
    expect(resolveFallbackValue(def)).toEqual({
      value: true,
      source: 'default',
    });
  });

  it('检索候选上限与重排超时默认值、范围与热生效符合设计', () => {
    const maxCandidates = defOf('retrieval.rerankMaxCandidates');
    expect(maxCandidates.type).toBe('number');
    expect(maxCandidates.defaultValue).toBe(40);
    expect(maxCandidates.appliesAt).toBe('runtime');
    expect(maxCandidates.env).toBeUndefined();
    expect(validateAiConfigValue(maxCandidates, 10).ok).toBe(true);
    expect(validateAiConfigValue(maxCandidates, 100).ok).toBe(true);
    expect(validateAiConfigValue(maxCandidates, 9).ok).toBe(false);

    const timeout = defOf('retrieval.rerankTimeoutMs');
    expect(timeout.defaultValue).toBe(1800);
    expect(timeout.appliesAt).toBe('runtime');
    expect(timeout.env).toBeUndefined();
    expect(validateAiConfigValue(timeout, 300).ok).toBe(true);
    expect(validateAiConfigValue(timeout, 10_001).ok).toBe(false);
  });

  it('旧关键词层默认关闭、热生效，无 env 兜底', () => {
    const def = defOf('retrieval.legacyKeywordLayer.enabled');
    expect(def.type).toBe('boolean');
    expect(def.defaultValue).toBe(false);
    expect(def.appliesAt).toBe('runtime');
    expect(def.env).toBeUndefined();
    expect(resolveFallbackValue(def)).toEqual({
      value: false,
      source: 'default',
    });
    expect(validateAiConfigValue(def, 'true')).toEqual({
      ok: true,
      value: true,
    });
  });

  it('查询改写超时默认 1200ms、热生效', () => {
    const def = defOf('retrieval.rewriteTimeoutMs');
    expect(def.defaultValue).toBe(1200);
    expect(def.appliesAt).toBe('runtime');
    expect(def.env).toBeUndefined();
    expect(validateAiConfigValue(def, 200).ok).toBe(true);
    expect(validateAiConfigValue(def, 5001).ok).toBe(false);
  });

  it('检查点清理开关默认关闭、热生效，可用 env 兜底', () => {
    const def = defOf('switches.checkpointRetentionEnabled');
    expect(def.type).toBe('boolean');
    expect(def.defaultValue).toBe(false);
    expect(def.highRisk).toBe(true);
    expect(def.appliesAt).toBe('runtime');
    expect(def.env).toBe('AI_CHECKPOINT_RETENTION_ENABLED');
    expect(validateAiConfigValue(def, 'true')).toEqual({
      ok: true,
      value: true,
    });

    process.env.AI_CHECKPOINT_RETENTION_ENABLED = 'true';
    expect(resolveFallbackValue(def)).toEqual({ value: true, source: 'env' });
  });

  it('答案事实契约开关默认关闭、热生效，可用 env 兜底', () => {
    const def = defOf('switches.answerFactContractEnabled');
    expect(def.type).toBe('boolean');
    expect(def.defaultValue).toBe(false);
    expect(def.highRisk).toBe(true);
    expect(def.appliesAt).toBe('runtime');
    expect(def.env).toBe('AI_ANSWER_FACT_CONTRACT_ENABLED');
    expect(validateAiConfigValue(def, 'true')).toEqual({
      ok: true,
      value: true,
    });

    process.env.AI_ANSWER_FACT_CONTRACT_ENABLED = 'true';
    expect(resolveFallbackValue(def)).toEqual({ value: true, source: 'env' });
  });

  it('检查点保留期默认 90 天、范围 7–365，可用 env 兜底', () => {
    const def = defOf('checkpoints.retentionDays');
    expect(def.type).toBe('number');
    expect(def.group).toBe('retention');
    expect(def.defaultValue).toBe(90);
    expect(def.env).toBe('AI_CHECKPOINT_RETENTION_DAYS');
    expect(validateAiConfigValue(def, '30')).toEqual({ ok: true, value: 30 });
    expect(validateAiConfigValue(def, 6).ok).toBe(false);
    expect(validateAiConfigValue(def, 366).ok).toBe(false);

    process.env.AI_CHECKPOINT_RETENTION_DAYS = '120';
    expect(resolveFallbackValue(def)).toEqual({ value: 120, source: 'env' });
  });
});
