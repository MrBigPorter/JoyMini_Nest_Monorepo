import { Logger } from '@nestjs/common';
import { Role } from '@lucky/shared';
import {
  cloneDefaultSessionAttributeSchema,
  normalizeSessionAttributeSchema,
} from '@api/common/ai/session-attribute-schema';
import {
  cloneDefaultMemoryKeySchema,
  normalizeMemoryKeySchema,
} from '@api/common/ai/memory-key-schema';
import {
  cloneDefaultSensitiveDomainReplyConfig,
  normalizeSensitiveDomainReplyConfig,
} from '@api/common/ai/sensitive-domain-reply-schema';

/**
 * AI 行为参数注册表（代码即契约）。
 *
 * DB（`ai_config_items`）只存运营覆盖值；类型、边界、权限、默认值都定义在
 * 这里。这样运营改坏配置最多得到 400，而不是让消费方在热路径上崩溃。
 *
 * 新增一项配置的步骤：
 *   1. 在本文件声明 key/类型/边界/默认值/env 兜底；
 *   2. 把消费方从 `process.env`/字面量改为 `getAiConfig(key)`；
 *   3. 补一条「DB 覆盖生效 + 无覆盖走默认」的单测。
 *
 * 密钥类 key（apiKey/secret/token/password/连接串）永远不能进入本表：
 * 即使有人误注册，`isSecretLikeKey` 也会在写入前拒绝。
 */

export type AiConfigGroup =
  | 'switches'
  | 'security'
  | 'intent'
  | 'retrieval'
  | 'ingest'
  | 'support'
  | 'usage'
  | 'retention'
  | 'model'
  | 'eval'
  | 'session'
  | 'memory';

/** JSON 配置值：数组/对象只允许出现在 `json` 类型。 */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type AiConfigValueType =
  | 'boolean'
  | 'number'
  | 'string'
  | 'enum'
  | 'json';
export type AiConfigValue = boolean | number | string | JsonValue;
export type AiConfigAppliesAt = 'runtime' | 'restart';

export type AiConfigValidation =
  | { ok: true; value: AiConfigValue }
  | { ok: false; message: string };

/**
 * 未覆盖时的兜底方式：
 * - env：按 `env` 声明解析环境变量，缺失时用 defaultValue；
 * - consumer：由消费方沿用既有逻辑（如模型名按 AI_LLM_TYPE 推理），
 *   配置中心只在 `source=db` 时覆盖，避免改变本地部署默认。
 */
export type AiConfigFallbackMode = 'env' | 'consumer';

export interface AiConfigDefinition {
  key: string;
  group: AiConfigGroup;
  label: string;
  description: string;
  type: AiConfigValueType;
  /** 静态默认值；`resolveDefault` 存在时仅作声明用途。 */
  defaultValue: AiConfigValue;
  /**
   * 依赖运行环境才能确定的默认值（例如模型名随 AI_LLM_TYPE 变化）。
   * 每次解析时调用，结果用于展示与 env 兜底。
   */
  resolveDefault?: () => AiConfigValue;
  /** 环境变量兜底名；未配置时用默认值。 */
  env?: string;
  /** 默认 `env`。 */
  fallback?: AiConfigFallbackMode;
  /** number 类型的下界（含）。 */
  min?: number;
  /** number 类型的上界（含）。 */
  max?: number;
  /** enum 类型的合法值（小写）。 */
  options?: readonly string[];
  /** 展示单位，例如「分钟」「天」「tokens」。 */
  unit?: string;
  /**
   * `json` 类型的结构校验与归一化。注册表自检要求 json 必须提供；
   * 写入前与读取时共用，保证 DB 里只可能是合法结构。
   */
  validate?: (raw: unknown) => AiConfigValidation;
  /** 可写入的最低角色；读取不受限。 */
  minRole: Role.ADMIN | Role.SUPER_ADMIN;
  /** 写入时必须显式 confirm:true。 */
  requiresConfirm: boolean;
  /** 高风险项：进程内快照 TTL 5s（普通项 15s）。 */
  highRisk: boolean;
  /** 生效时机：runtime 热生效；restart 需重启进程。 */
  appliesAt: AiConfigAppliesAt;
}

const LLM_MODEL_DEFAULT_ONLINE = 'deepseek-chat';
const LLM_MODEL_DEFAULT_LOCAL = 'qwen3.5:0.8b';
const JUDGE_DEFAULT_MODEL = 'llama-3.3-70b-versatile';

function resolveChatModelDefault(): string {
  const configured = process.env.OLLAMA_MODEL?.trim();
  if (configured) return configured;
  const type =
    process.env.AI_LLM_TYPE ??
    (process.env.DEEPSEEK_API_KEY ? 'online' : 'local');
  return type === 'online' ? LLM_MODEL_DEFAULT_ONLINE : LLM_MODEL_DEFAULT_LOCAL;
}

/** 类型化的声明辅助，减少手写 union 的噪音。 */
function define(def: AiConfigDefinition): AiConfigDefinition {
  return def;
}

const ADMIN = Role.ADMIN;
const SUPER = Role.SUPER_ADMIN;

export const AI_CONFIG_DEFINITIONS: readonly AiConfigDefinition[] = [
  // ── 功能开关 ──────────────────────────────────────────────
  define({
    key: 'switches.feedbackUi',
    group: 'switches',
    label: '用户反馈入口',
    description: '控制客户端是否展示 AI 回答的点赞/点踩入口。',
    type: 'boolean',
    defaultValue: false,
    env: 'AI_FEEDBACK_UI_ENABLED',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'switches.summaryEnabled',
    group: 'switches',
    label: '滚动摘要开关',
    description:
      '开启后，历史 token 达到输入预算 75% 时后台生成滚动摘要、90% 时同步兜底，并注入回答上下文；关闭时行为与未接入一致。',
    type: 'boolean',
    defaultValue: false,
    env: 'AI_SUMMARY_ENABLED',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: true,
    appliesAt: 'runtime',
  }),
  define({
    key: 'switches.memoryV2Enabled',
    group: 'switches',
    label: '记忆 v2 开关',
    description:
      '开启后用 LLM 抽取并合并长期记忆、核心记忆常驻 + 相关检索；关闭时回落到正则白名单抽取与旧排序。',
    type: 'boolean',
    defaultValue: false,
    env: 'AI_MEMORY_V2_ENABLED',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: true,
    appliesAt: 'runtime',
  }),
  define({
    key: 'switches.sessionAttributeLlm',
    group: 'switches',
    label: '会话属性 LLM 抽取',
    description:
      '开启后按会话属性 schema 用模型抽取本轮属性；关闭时只走确定性与代码内规则，不调用模型。',
    type: 'boolean',
    defaultValue: true,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'switches.sensitiveDomainRepliesEnabled',
    group: 'switches',
    label: '敏感业务域固定回复',
    description:
      '开启后 KYC / 人脸识别 / 证件上传 / 提现引导问句返回预置模板，不调用模型自由生成；关闭时全部回退现有 agent 路径。',
    type: 'boolean',
    defaultValue: true,
    env: 'AI_SENSITIVE_DOMAIN_REPLIES_ENABLED',
    minRole: ADMIN,
    requiresConfirm: false,
    // 兜底开关：5s 快照 TTL，出问题要立刻关掉。
    highRisk: true,
    appliesAt: 'runtime',
  }),
  define({
    key: 'switches.evalEnabled',
    group: 'switches',
    label: '评测功能总开关',
    description:
      '默认开启；显式设置 AI_EVAL_ENABLED=false 后判分/评测入口返回 403。本地 development 环境始终视为开启。',
    type: 'boolean',
    defaultValue: true,
    resolveDefault: () =>
      process.env.NODE_ENV === 'development' ||
      process.env.AI_EVAL_ENABLED !== 'false',
    env: 'AI_EVAL_ENABLED',
    fallback: 'consumer',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: true,
    appliesAt: 'runtime',
  }),
  define({
    key: 'switches.evalTrigger',
    group: 'switches',
    label: '评测触发开关',
    description: '控制知识库回归等后台任务能否自动触发评测运行。',
    type: 'boolean',
    defaultValue: false,
    env: 'EVAL_TRIGGER_ENABLED',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: true,
    appliesAt: 'runtime',
  }),
  define({
    key: 'switches.checkpointRetentionEnabled',
    group: 'switches',
    label: '检查点保留清理',
    description:
      '开启后每日清理超过保留期的空闲会话检查点，并在注销/退群时同步清理；默认关闭，关闭时所有清理入口完全 no-op。',
    type: 'boolean',
    defaultValue: false,
    env: 'AI_CHECKPOINT_RETENTION_ENABLED',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: true,
    appliesAt: 'runtime',
  }),
  define({
    key: 'switches.answerFactContractEnabled',
    group: 'switches',
    label: '答案事实契约开关',
    description:
      '开启后运行时启用 AnswerPlan 与覆盖闸门，新判官调用在未显式指定版本时默认使用输入 v8 / correctness-v4；关闭时沿用旧回答链路与 v7 / correctness-v3 默认口径。指标族仍按运行自身持久化版本读取，历史运行不重算。已搁置（2026-12-20）：方向 A 定向诊断未达退出判据，保持关闭、不再打筛选 prompt 补丁；如要重启走方向 B 校准 requiredness（见 docs/AI-joymini/138 文档）。',
    type: 'boolean',
    defaultValue: false,
    env: 'AI_ANSWER_FACT_CONTRACT_ENABLED',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: true,
    appliesAt: 'runtime',
  }),

  // ── 安全 ──────────────────────────────────────────────────
  define({
    key: 'security.injectionMode',
    group: 'security',
    label: '注入检测模式',
    description:
      'off=不检测；log=只记录不拦截；enforce=拦截。默认 enforce，削弱到 off/log 需二次确认。',
    type: 'enum',
    defaultValue: 'enforce',
    options: ['off', 'log', 'enforce'],
    env: 'AI_INJECTION_DETECTION_MODE',
    minRole: SUPER,
    requiresConfirm: true,
    highRisk: true,
    appliesAt: 'runtime',
  }),

  // ── 意图与路由 ────────────────────────────────────────────
  define({
    key: 'intent.llmFallbackScore',
    group: 'intent',
    label: 'LLM 回落门槛',
    description: '向量最高分低于此值时，整次分类交给 LLM 重新判断。',
    type: 'number',
    defaultValue: 0.5,
    min: 0,
    max: 1,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'intent.executionMinScore',
    group: 'intent',
    label: '编排执行门槛',
    description: '融合后的标签分达到此值才会派发意图 Agent 执行。',
    type: 'number',
    defaultValue: 0.7,
    min: 0,
    max: 1,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'intent.scoreMargin',
    group: 'intent',
    label: '模糊分差（编排）',
    description: '前两名分差小于此值时，编排层保留近距离竞争意图。',
    type: 'number',
    defaultValue: 0.05,
    min: 0,
    max: 1,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'intent.tieEpsilon',
    group: 'intent',
    label: '模糊分差（分类）',
    description: '前两名分差小于此值时，分类器让 catch-all 意图让位。',
    type: 'number',
    defaultValue: 0.02,
    min: 0,
    max: 1,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'intent.vectorFusionWeight',
    group: 'intent',
    label: '向量融合权重',
    description: '意图检索融合时向量路的权重。与 BM25 权重共用一条输入。',
    type: 'number',
    defaultValue: 0.7,
    min: 0,
    max: 1,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'intent.bm25FusionWeight',
    group: 'intent',
    label: 'BM25 融合权重',
    description: '意图检索融合时关键词路的权重。',
    type: 'number',
    defaultValue: 0.3,
    min: 0,
    max: 1,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),

  // ── 知识检索 ──────────────────────────────────────────────
  define({
    key: 'retrieval.relevanceFloor',
    group: 'retrieval',
    label: '通用相关度下限',
    description: '知识检索结果低于此相关度时丢弃。',
    type: 'number',
    defaultValue: 0.03,
    min: 0,
    max: 1,
    env: 'RAG_RELEVANCE_FLOOR',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.cjkVectorAnchor',
    group: 'retrieval',
    label: '中文向量锚点',
    description: '中文查询走向量路时的锚点分数，用于校正相关度。',
    type: 'number',
    defaultValue: 0.6,
    min: 0,
    max: 1,
    env: 'RAG_CJK_VECTOR_ANCHOR',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.cjkRelevanceFloor',
    group: 'retrieval',
    label: '中文相关度下限',
    description: '中文查询的检索相关度下限。',
    type: 'number',
    defaultValue: 0.131,
    min: 0,
    max: 1,
    env: 'RAG_CJK_RELEVANCE_FLOOR',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.lexicalMinScore',
    group: 'retrieval',
    label: '关键词路最低分',
    description: 'BM25/关键词路结果低于此分时丢弃。',
    type: 'number',
    defaultValue: 0.15,
    min: 0,
    max: 5,
    env: 'RAG_LEXICAL_MIN_SCORE',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.rerankMaxCandidates',
    group: 'retrieval',
    label: '重排候选上限',
    description: '向量层与全文层各自最多取多少条候选进入重排（下限 30）。',
    type: 'number',
    defaultValue: 40,
    min: 10,
    max: 100,
    unit: '条',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.answerTopK',
    group: 'retrieval',
    label: '回答检索条数',
    description:
      '最终交给回答模型的知识片段数。候选池通常 30–65 条，条数太少会漏掉文档中段的事实。',
    type: 'number',
    defaultValue: 5,
    min: 1,
    max: 10,
    unit: '条',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.rerankTimeoutMs',
    group: 'retrieval',
    label: '重排超时',
    description: '重排超过该时长按 RRF 排序继续回答，不中断检索。',
    type: 'number',
    defaultValue: 1800,
    min: 300,
    max: 10000,
    unit: 'ms',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.legacyKeywordLayer.enabled',
    group: 'retrieval',
    label: '旧关键词层（回滚）',
    description:
      '打开后恢复 ILIKE 子串与整篇兜底关键词层；默认关闭，只用于临时回滚。',
    type: 'boolean',
    defaultValue: false,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.rewriteTimeoutMs',
    group: 'retrieval',
    label: '查询改写超时',
    description: '非英文问句改写为英文的超时时间，超时后退回原问句检索。',
    type: 'number',
    defaultValue: 1200,
    min: 200,
    max: 5000,
    unit: 'ms',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.broadMode.enabled',
    group: 'retrieval',
    label: '泛问题文档模式',
    description:
      '开启后泛问句按章节覆盖整篇文档回答；关闭时所有问题都走 specific 检索，用于一键回退。',
    type: 'boolean',
    defaultValue: true,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: true,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.broadBudgetTokens',
    group: 'retrieval',
    label: '泛问题文档预算',
    description:
      '每轮泛问题用于装配整篇文档的 token 预算；放不下的章节整体省略并显式标注。',
    type: 'number',
    defaultValue: 2200,
    min: 800,
    max: 2400,
    unit: 'tokens',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.broadMaxDocuments',
    group: 'retrieval',
    label: '泛问题最多文档数',
    description: '一次泛问题最多返回几篇文档；每篇文档占一条结果。',
    type: 'number',
    defaultValue: 2,
    min: 1,
    max: 3,
    unit: '篇',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.broadLeadThreshold',
    group: 'retrieval',
    label: '泛问题单篇领先阈值',
    description:
      '第一名文档领先第二名超过该分差时只返回一篇，避免把弱相关文档拉进来。',
    type: 'number',
    defaultValue: 0.15,
    min: 0,
    max: 1,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.sectionExpansion.enabled',
    group: 'retrieval',
    label: '长文档章节扩展',
    description:
      '命中长文档时补充同文档中未被召回的相关章节，避免关键事实整段缺席；关闭后回到只还原命中章节，用于一键回退。',
    type: 'boolean',
    defaultValue: true,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: true,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.sectionExpansion.maxTokens',
    group: 'retrieval',
    label: '章节扩展预算',
    description:
      '单篇文档最多补充多少 token 的未命中章节；放不下的章节整体省略并记录。',
    type: 'number',
    defaultValue: 800,
    min: 0,
    max: 2000,
    unit: 'tokens',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.sectionExpansion.semanticEnabled',
    group: 'retrieval',
    label: '语义章节扩选',
    description:
      '用查询向量对比同文档章节摘要，选出语义相关但未被召回的章节补入上下文；关闭或向量不可用时回退词面章节扩展。',
    type: 'boolean',
    defaultValue: true,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: true,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.sectionExpansion.semanticThreshold',
    group: 'retrieval',
    label: '语义章节相似度阈值',
    description:
      '查询向量与章节摘要向量的余弦相似度达到该阈值才会被选入补充上下文。',
    type: 'number',
    defaultValue: 0.45,
    min: 0,
    max: 1,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.sectionExpansion.semanticSectionMaxTokens',
    group: 'retrieval',
    label: '语义扩选单节上限',
    description: '单个补充章节的最大 token 数，超限章节整节省略。',
    type: 'number',
    defaultValue: 700,
    min: 0,
    max: 4000,
    unit: 'tokens',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.sectionExpansion.semanticDocMaxTokens',
    group: 'retrieval',
    label: '语义扩选单文档上限',
    description: '单篇文档补充章节后的总上下文 token 上限，超出时整节省略。',
    type: 'number',
    defaultValue: 2000,
    min: 0,
    max: 8000,
    unit: 'tokens',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.sectionExpansion.semanticTotalMaxTokens',
    group: 'retrieval',
    label: '语义扩选总预算',
    description: '整轮语义章节补充上下文的总 token 上限，按文档顺序贪心装入。',
    type: 'number',
    defaultValue: 2500,
    min: 0,
    max: 12000,
    unit: 'tokens',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.lexicalGuarantee.enabled',
    group: 'retrieval',
    label: '关键词保底入选',
    description:
      '在 topK 之外保留关键词/标题命中的候选文档，避免正确文档排在第 k+1 名被截掉；关闭后回到纯 topK 截断，用于一键回退。',
    type: 'boolean',
    defaultValue: true,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: true,
    appliesAt: 'runtime',
  }),
  define({
    key: 'retrieval.lexicalGuarantee.maxExtra',
    group: 'retrieval',
    label: '关键词保底额外条数',
    description:
      '词面保底最多额外补入几篇文档（0–2），最终条数不超过 topK + 该值。',
    type: 'number',
    defaultValue: 1,
    min: 0,
    max: 2,
    unit: '条',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),

  // ── 知识入库 ──────────────────────────────────────────────
  define({
    key: 'ingest.sectionIndex.enabled',
    group: 'ingest',
    label: '章节级入库',
    description:
      '开启后按 Markdown 标题解析 section，并以 section 为单位切 chunk（chunk 带 heading path 与字符偏移）；关闭时退回旧的纯文本切分，仅用于紧急回退。',
    type: 'boolean',
    defaultValue: true,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: true,
    appliesAt: 'runtime',
  }),
  define({
    key: 'ingest.maxPdfPages',
    group: 'ingest',
    label: 'PDF 页数上限',
    description:
      '单份 PDF 超过该页数时拒绝入库；解析器读不出页数时放行并记警告。',
    type: 'number',
    defaultValue: 200,
    min: 10,
    max: 1000,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'ingest.parseTimeoutMs',
    group: 'ingest',
    label: '解析超时',
    description: '单次文件解析的最长等待时间；超时按 parse 失败落库，可重试。',
    type: 'number',
    defaultValue: 30000,
    min: 5000,
    max: 120000,
    unit: '毫秒',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'ingest.validationMode',
    group: 'ingest',
    label: '文件校验模式',
    description:
      'reject：magic bytes/编码/页数不合规直接 422；warn：只记警告继续入库，用于格式校验误伤时临时放宽。',
    type: 'enum',
    options: ['reject', 'warn'],
    defaultValue: 'reject',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),

  // ── 人工客服 ──────────────────────────────────────────────
  define({
    key: 'support.slaMinutes',
    group: 'support',
    label: '人工接入 SLA',
    description: '用户请求人工后，超过该分钟数仍未接入即计为超时。',
    type: 'number',
    defaultValue: 5,
    min: 1,
    max: 1440,
    unit: '分钟',
    env: 'SUPPORT_SLA_MINUTES',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'support.sensitiveDomainReplies',
    group: 'support',
    label: '敏感业务域固定回复模板',
    description:
      'KYC / 人脸识别 / 证件上传 / 提现引导的预置文案。zh / en 必须同时配置；只描述站内路径，不得索要敏感字段。',
    type: 'json',
    defaultValue:
      cloneDefaultSensitiveDomainReplyConfig() as unknown as AiConfigValue,
    validate: (raw) =>
      normalizeSensitiveDomainReplyConfig(raw) as AiConfigValidation,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),

  // ── 用量配额 ──────────────────────────────────────────────
  define({
    key: 'usage.dailyTokenLimit',
    group: 'usage',
    label: '每日 token 上限',
    description: '单用户每日 AI 对话 token 额度；0 表示不限。',
    type: 'number',
    defaultValue: 200_000,
    min: 0,
    max: 100_000_000,
    unit: 'tokens',
    env: 'AI_DAILY_TOKEN_LIMIT',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'usage.sessionTokenLimit',
    group: 'usage',
    label: '单会话 token 上限',
    description: '单个会话累计 token 额度；0 表示不限。',
    type: 'number',
    defaultValue: 50_000,
    min: 0,
    max: 10_000_000,
    unit: 'tokens',
    env: 'AI_SESSION_TOKEN_LIMIT',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),

  // ── 数据保留 ──────────────────────────────────────────────
  define({
    key: 'traces.retentionDays',
    group: 'retention',
    label: '运行轨迹保留期',
    description: 'AI 运行轨迹（trace）保留天数，过期由每日任务清理。',
    type: 'number',
    defaultValue: 30,
    min: 1,
    max: 365,
    unit: '天',
    env: 'AI_TRACE_RETENTION_DAYS',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'eval.judgeAttemptRetentionDays',
    group: 'retention',
    label: '判官原始输出保留期',
    description: '评测判官尝试的原始输出保留天数；0 表示不清理。',
    type: 'number',
    defaultValue: 30,
    min: 0,
    max: 365,
    unit: '天',
    env: 'AI_EVAL_JUDGE_ATTEMPT_RETENTION_DAYS',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'checkpoints.retentionDays',
    group: 'retention',
    label: '会话检查点保留期',
    description:
      '超过该天数无消息且无人处理的 AI/客服会话，其 LangGraph 检查点会被每日清理。注销与最后一人退群不受此值影响，立即清理。',
    type: 'number',
    defaultValue: 90,
    min: 7,
    max: 365,
    unit: '天',
    env: 'AI_CHECKPOINT_RETENTION_DAYS',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: true,
    appliesAt: 'runtime',
  }),

  // ── 模型 ──────────────────────────────────────────────────
  define({
    key: 'llm.model',
    group: 'model',
    label: '聊天模型',
    description:
      '客服对话使用的模型名；未覆盖时跟随部署默认（online 为 deepseek-chat，local 为 qwen3.5:0.8b）。修改后需重启进程。',
    type: 'string',
    defaultValue: '',
    resolveDefault: resolveChatModelDefault,
    env: 'OLLAMA_MODEL',
    fallback: 'consumer',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'restart',
  }),
  define({
    key: 'eval.judgeModel',
    group: 'model',
    label: '评测判官模型',
    description:
      '评测判分使用的模型名；未覆盖时跟随部署默认。修改后需重启进程。',
    type: 'string',
    defaultValue: JUDGE_DEFAULT_MODEL,
    env: 'AI_EVAL_JUDGE_MODEL',
    fallback: 'consumer',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'restart',
  }),

  // ── 评测门禁 ──────────────────────────────────────────────
  define({
    key: 'eval.releaseGateMode',
    group: 'eval',
    label: '发布门禁模式',
    description:
      'advisory=只提示；enforce=证据不通过时阻断发布。默认 advisory，读取失败不阻断。',
    type: 'enum',
    defaultValue: 'advisory',
    options: ['advisory', 'enforce'],
    fallback: 'consumer',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: true,
    appliesAt: 'runtime',
  }),
  define({
    key: 'eval.liveUserId',
    group: 'eval',
    label: 'LIVE 评测用户',
    description:
      'LIVE 评测把问题交给真实 AI 链路时使用的测试用户 ID。存放在配置中心（DB）而不是只依赖容器环境变量，避免重建容器后丢失。未覆盖时回退环境变量 AI_EVAL_LIVE_USER_ID。',
    type: 'string',
    defaultValue: '',
    env: 'AI_EVAL_LIVE_USER_ID',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'eval.maxJudgeErrorRate',
    group: 'eval',
    label: '判官失败率上限',
    description: '基线准入的判官失败率上限，超过则拒绝。',
    type: 'number',
    defaultValue: 0.02,
    min: 0,
    max: 1,
    env: 'EVAL_MAX_JUDGE_ERROR_RATE',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'eval.minJudgeAgreement',
    group: 'eval',
    label: '判官一致性下限',
    description: '基线准入的判官一致性下限，低于则拒绝。',
    type: 'number',
    defaultValue: 0.95,
    min: 0,
    max: 1,
    env: 'EVAL_MIN_JUDGE_AGREEMENT',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'eval.maxHarnessFailureRate',
    group: 'eval',
    label: '执行失败率上限',
    description: '评测运行中 harness 执行失败率上限。',
    type: 'number',
    defaultValue: 0.05,
    min: 0,
    max: 1,
    env: 'EVAL_MAX_HARNESS_FAILURE_RATE',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'eval.tokenBudget',
    group: 'eval',
    label: '单次运行 token 预算',
    description: '单次评测运行的 token 预算；0 表示关闭预算护栏。',
    type: 'number',
    defaultValue: 1_000_000,
    min: 0,
    max: 100_000_000,
    unit: 'tokens',
    env: 'AI_EVAL_RUN_TOKEN_BUDGET',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),

  // ── 会话属性 ──────────────────────────────────────────────
  define({
    key: 'session.attributeSchema',
    group: 'session',
    label: '会话属性 schema',
    description:
      '定义可被抽取的会话属性（键、类别、类型、说明、示例）。空数组表示停止抽取；修改即时生效，有版本与审计。',
    type: 'json',
    defaultValue: cloneDefaultSessionAttributeSchema() as AiConfigValue,
    validate: normalizeSessionAttributeSchema,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),

  // ── 长期记忆 ──────────────────────────────────────────────
  define({
    key: 'memory.keySchema',
    group: 'memory',
    label: '长期记忆键 schema',
    description:
      '定义允许抽取的长期记忆键（kind、key、标签、说明、示例、核心、启用）。空数组表示自由抽取；修改即时生效，有版本与审计。',
    type: 'json',
    defaultValue: cloneDefaultMemoryKeySchema() as AiConfigValue,
    validate: normalizeMemoryKeySchema,
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
  define({
    key: 'memory.unknownKeyPolicy',
    group: 'memory',
    label: '未登记记忆键策略',
    description:
      '字典外记忆键的落库策略：allow=照常写入并标注未登记，drop=丢弃并计数。默认 allow。',
    type: 'enum',
    options: ['allow', 'drop'],
    defaultValue: 'allow',
    env: 'AI_MEMORY_UNKNOWN_KEY_POLICY',
    minRole: ADMIN,
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
  }),
];

const REGISTRY = new Map<string, AiConfigDefinition>(
  AI_CONFIG_DEFINITIONS.map((def) => [def.key, def]),
);

const logger = new Logger('AiConfigRegistry');

/**
 * 密钥语义 key 的拒入规则。
 *
 * 只看 key 的**结尾语义**：`llm.apiKey`、`db.password`、`redis.dsn` 拒绝；
 * `usage.dailyTokenLimit` 这种「限额」不误伤。
 */
const SECRET_KEY_PATTERN =
  /(^|[._-])(api[_-]?key|private[_-]?key|key|secret|token|password|passwd|credential|credentials|dsn|database[_-]?url)$/i;

export function isSecretLikeKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key.trim());
}

export function findAiConfigDefinition(
  key: string,
): AiConfigDefinition | undefined {
  return REGISTRY.get(key);
}

export type AiConfigLookup =
  | { ok: true; def: AiConfigDefinition }
  | { ok: false; message: string };

/** 读取/写入前的统一入口：密钥语义与未注册 key 一律拒绝。 */
export function lookupAiConfigDefinition(key: string): AiConfigLookup {
  if (isSecretLikeKey(key)) {
    return {
      ok: false,
      message: '密钥、令牌与连接串不允许进入配置中心（请继续使用环境变量）',
    };
  }
  const def = REGISTRY.get(key);
  if (!def) {
    return { ok: false, message: `未注册的配置项：${key}` };
  }
  return { ok: true, def };
}

export function listAiConfigDefinitions(): readonly AiConfigDefinition[] {
  return AI_CONFIG_DEFINITIONS;
}

/** 按注册表校验并归一化写入值。 */
export function validateAiConfigValue(
  def: AiConfigDefinition,
  raw: unknown,
): AiConfigValidation {
  switch (def.type) {
    case 'boolean': {
      if (typeof raw === 'boolean') return { ok: true, value: raw };
      if (typeof raw === 'string') {
        const normalized = raw.trim().toLowerCase();
        if (normalized === 'true') return { ok: true, value: true };
        if (normalized === 'false') return { ok: true, value: false };
      }
      return { ok: false, message: `${def.label} 必须是布尔值（true/false）` };
    }
    case 'number': {
      const value =
        typeof raw === 'number'
          ? raw
          : typeof raw === 'string' && raw.trim() !== ''
            ? Number(raw)
            : Number.NaN;
      if (!Number.isFinite(value)) {
        return { ok: false, message: `${def.label} 必须是数字` };
      }
      if (def.min !== undefined && value < def.min) {
        return { ok: false, message: `${def.label} 不能小于 ${def.min}` };
      }
      if (def.max !== undefined && value > def.max) {
        return { ok: false, message: `${def.label} 不能大于 ${def.max}` };
      }
      return { ok: true, value };
    }
    case 'string': {
      if (typeof raw !== 'string') {
        return { ok: false, message: `${def.label} 必须是字符串` };
      }
      const value = raw.trim();
      if (!value) {
        return { ok: false, message: `${def.label} 不能为空` };
      }
      if (value.length > 200) {
        return { ok: false, message: `${def.label} 长度不能超过 200` };
      }
      return { ok: true, value };
    }
    case 'enum': {
      if (typeof raw !== 'string') {
        return {
          ok: false,
          message: `${def.label} 必须是 ${def.options?.join('/') ?? '枚举'} 之一`,
        };
      }
      const value = raw.trim().toLowerCase();
      if (!def.options?.includes(value)) {
        return {
          ok: false,
          message: `${def.label} 必须是 ${def.options?.join('/') ?? ''} 之一`,
        };
      }
      return { ok: true, value };
    }
    case 'json': {
      if (!def.validate) {
        return {
          ok: false,
          message: `${def.label} 缺少结构校验器，不能写入 JSON 配置`,
        };
      }
      return def.validate(raw);
    }
  }
}

/** 计算配置在「无 DB 覆盖」时的值：resolveDefault → env → 静态默认。 */
export function resolveFallbackValue(def: AiConfigDefinition): {
  value: AiConfigValue;
  source: 'env' | 'default';
} {
  // resolveDefault 是「随部署环境推理」的权威口径（例如 development 恒开评测、
  // 模型名随 AI_LLM_TYPE 变化），它自己会读 env，优先使用以避免与旧逻辑漂移。
  if (def.resolveDefault) {
    const value = def.resolveDefault();
    if (def.env) {
      const raw = process.env[def.env];
      if (raw !== undefined && raw.trim() !== '') {
        const parsed = validateAiConfigValue(def, raw);
        if (parsed.ok && parsed.value === value) {
          return { value, source: 'env' };
        }
      }
    }
    return { value, source: 'default' };
  }

  if (def.env) {
    const raw = process.env[def.env];
    if (raw !== undefined && raw.trim() !== '') {
      const parsed = validateAiConfigValue(def, raw);
      if (parsed.ok) {
        return { value: parsed.value, source: 'env' };
      }
      logger.warn(
        `[AiConfig] env ${def.env}=${raw} 不合法（${parsed.message}），回落默认值`,
      );
    }
  }
  return { value: def.defaultValue, source: 'default' };
}

/** 展示用的 schema 视图（不含任何密钥）。 */
export function toAiConfigSchema(def: AiConfigDefinition) {
  return {
    key: def.key,
    group: def.group,
    label: def.label,
    description: def.description,
    type: def.type,
    defaultValue: def.defaultValue,
    env: def.env ?? null,
    fallback: def.fallback ?? 'env',
    min: def.min ?? null,
    max: def.max ?? null,
    options: def.options ? [...def.options] : null,
    unit: def.unit ?? null,
    minRole: def.minRole,
    requiresConfirm: def.requiresConfirm,
    highRisk: def.highRisk,
    appliesAt: def.appliesAt,
  };
}
