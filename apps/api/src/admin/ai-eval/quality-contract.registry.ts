import type { EvalFailureCategory } from './ai-eval-dataset.service';
import { ANSWER_VERDICTS, JUDGE_ERROR_KINDS } from './dto/external-eval.dto';
import {
  FEEDBACK_FAILURE_KINDS,
  type FeedbackResolution,
} from '@api/common/ai/feedback-triage';
import {
  comparabilityIssues as traceabilityComparabilityIssues,
  runTraceabilityIssues as traceabilityIssues,
  type RunTrace,
} from './run-comparability';

/**
 * AI 质量闭环契约注册表（唯一落点）。
 *
 * 只被测试与开发期读取，生产请求路径不 import（design D5）。
 * 新增 summary 字段、枚举值、指标族或状态转移时先改这里，否则
 * `quality-contract.spec.ts` 会红——这是「未登记即违约」的执行点。
 *
 * 行为契约见 openspec/changes/ai-quality-loop-contract 的 delta spec；
 * 术语与权威层级对照 docs/AI-joymini/122-AI质量闭环-需求总纲.md §6。
 */

/** summary 字段登记：按真正写入 summary.metricFamily 的族值分组。 */
export const SUMMARY_KEYS = {
  verdict3: [
    'total',
    'processed',
    'judged',
    'solved',
    'partial',
    'unsolved',
    'judgeErrors',
    'judgeErrorKinds',
    'executionError',
    'executionErrorKinds',
    'passRate',
    'validPassRate',
    'judgeErrorRate',
    'judgeUnavailable',
    'executionErrorRate',
    'failureCategory',
    'metricFamily',
    'metricSpecVersion',
    'mode',
    'baselineRunId',
    'usage',
    // 仅在 baselineRunId 且基线可读时出现；按族计算，跨族禁止相减。
    'baselinePassRate',
    'delta',
    'newFailures',
    'fixed',
    // 仅有生效判官指派时出现：按 evaluator 计数与模型间一致率（派生只读）。
    'evaluatorStats',
    'judgeModelAgreement',
  ],
  'answer_accuracy-v6': [
    'mode',
    'metricFamily',
    'total',
    'correct',
    'incomplete',
    'incorrect',
    'referenceGap',
    'kbGapCount',
    'missingReference',
    'answerCompleteness',
    'groundedCorrectRate',
    // 放行指标（答案规范 8）：只按 must_have 判定，reference_gap/missing_reference/judge_error 不进分母。
    'mustHaveCompleteness',
    'mustHaveGroundedCorrectRate',
    'hitAt3',
    // 诊断指标（不参与放行/基线）：无 supporting/契约事实时写 null（报告显示 N/A）。
    'supportingCoverage',
    'factCoverage',
    'omittedSupportingFactIds',
    'referenceGapRate',
    'judgeError',
    'accuracy',
    'judgedCases',
    'coverage',
    'judgeErrorRate',
    'judgeUnavailable',
    'judgeErrorKinds',
    'judgeAgreement',
    'judgeAgreementMeasured',
    'judgeDisagreement',
    'judgeModelAgreement',
    'scope',
    'selectedCaseCount',
    'answerVerdicts',
    'grounding',
    'datasetFingerprint',
    'requiredFactsFingerprint',
    'datasetContractVersion',
    'codeVersion',
    'gateMode',
    'judgeSpecVersion',
    'judgePromptVersion',
    'metricSpecVersion',
    'datasetVersionId',
    'variableMappingVersionId',
    'baselineRunId',
    // 基线跨族/跨契约时只给原因，不给任何差异数字。
    'baselineIncomparableReason',
    'baselineAccuracy',
    'delta',
    'newFailures',
    'fixed',
    'evaluatorStats',
  ],
  'answer_accuracy-v5': [
    'mode',
    'metricFamily',
    'total',
    'correct',
    'incomplete',
    'incorrect',
    'referenceGap',
    'kbGapCount',
    'missingReference',
    'answerCompleteness',
    'groundedCorrectRate',
    'referenceGapRate',
    'judgeError',
    'accuracy',
    'judgedCases',
    'coverage',
    'judgeErrorRate',
    'judgeUnavailable',
    'judgeErrorKinds',
    'judgeAgreement',
    'judgeAgreementMeasured',
    'judgeDisagreement',
    'judgeModelAgreement',
    'scope',
    'selectedCaseCount',
    'answerVerdicts',
    'grounding',
    'datasetFingerprint',
    'requiredFactsFingerprint',
    'datasetContractVersion',
    'codeVersion',
    'gateMode',
    'judgeSpecVersion',
    'judgePromptVersion',
    'metricSpecVersion',
    'datasetVersionId',
    'variableMappingVersionId',
    'baselineRunId',
    // 基线跨族时只给原因，不给任何差异数字。
    'baselineIncomparableReason',
    'baselineAccuracy',
    'delta',
    'newFailures',
    'fixed',
    'evaluatorStats',
  ],
  'answer_accuracy-v4': [
    'mode',
    'metricFamily',
    'total',
    'correct',
    'incomplete',
    'incorrect',
    'referenceGap',
    'kbGapCount',
    'missingReference',
    'answerCompleteness',
    'groundedCorrectRate',
    'referenceGapRate',
    'judgeError',
    'accuracy',
    'judgedCases',
    'coverage',
    'judgeErrorRate',
    'judgeUnavailable',
    'judgeErrorKinds',
    'judgeAgreement',
    'judgeAgreementMeasured',
    'judgeDisagreement',
    'judgeModelAgreement',
    'scope',
    'selectedCaseCount',
    'answerVerdicts',
    'grounding',
    'datasetFingerprint',
    'requiredFactsFingerprint',
    'datasetContractVersion',
    'codeVersion',
    'gateMode',
    'judgeSpecVersion',
    'judgePromptVersion',
    'metricSpecVersion',
    'datasetVersionId',
    'variableMappingVersionId',
    'baselineRunId',
    'baselineIncomparableReason',
    'baselineAccuracy',
    'delta',
    'newFailures',
    'fixed',
    'evaluatorStats',
  ],
  'answer_accuracy-v3': [
    'mode',
    'metricFamily',
    'total',
    'correct',
    'incorrect',
    'judgeError',
    'accuracy',
    'judgedCases',
    'coverage',
    'judgeErrorRate',
    // 判官被调用却一条判定都没拿到：准确率无意义，页面必须显示「判官不可用」。
    'judgeUnavailable',
    'judgeErrorKinds',
    'judgeAgreement',
    'judgeAgreementMeasured',
    'judgeDisagreement',
    // 模型间一致率（多判官）：只有上报了多路 EvalScore 才 measured，
    // 否则 not_computable；不进 accuracy，也不冒充重复采样一致率。
    'judgeModelAgreement',
    'scope',
    'selectedCaseCount',
    'answerVerdicts',
    'grounding',
    'datasetFingerprint',
    'codeVersion',
    'gateMode',
    'judgeSpecVersion',
    'metricSpecVersion',
    // I2 起运行钉住的数据集版本与变量映射版本；历史运行两列为 null。
    'datasetVersionId',
    'variableMappingVersionId',
    'baselineRunId',
    // 仅在与同族基线对比时出现。
    'baselineAccuracy',
    'delta',
    'newFailures',
    'fixed',
  ],
} as const;

/** 判官失败类别（需求总纲 §4.2）；单条失败不落 run，走 judgeErrors。 */
export const FAILURE_CATEGORIES = [
  'enqueue',
  'budget',
  'unhandled',
  'heartbeat',
  'judge_unavailable',
] as const satisfies readonly EvalFailureCategory[];

/** 反馈处理结论；与 ai-feedback.service 的 FEEDBACK_RESOLUTIONS 同源同名。 */
export const FEEDBACK_RESOLUTIONS = [
  'OPEN',
  'CONFIRMED',
  'EXCLUDED',
  'ADDED_TO_EVAL',
  'FIXED_PENDING_VERIFY',
  'CLOSED',
  'NO_ISSUE',
] as const satisfies readonly FeedbackResolution[];

/**
 * 枚举登记：新增枚举值必须先在这里登记。
 * 字段名带实体前缀，避免与 summary key 混淆。
 * 可空字段（run.scope/summary.failureCategory）允许 null，null 不算枚举值。
 */
export const ENUM_VALUES = {
  'summary.mode': ['STORED', 'LIVE', 'EXTERNAL'],
  'summary.failureCategory': FAILURE_CATEGORIES,
  'summary.scope': ['full', 'subset'],
  'run.status': ['RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED'],
  'run.mode': ['STORED', 'LIVE', 'EXTERNAL'],
  'run.scope': ['full', 'subset'],
  'run.metricFamily': [
    'verdict3',
    'answer_accuracy-v3',
    'answer_accuracy-v4',
    'answer_accuracy-v5',
    'answer_accuracy-v6',
  ],
  // 产出路径：executeRun 收尾时若存在执行失败，写 'live_call'。
  // 新增类别必须先有写入方，否则就是永不出现的幽灵值。
  'run.executionErrorKind': ['live_call'],
  'feedback.reviewStatus': ['PENDING', 'REVIEWED', 'IGNORED'],
  'feedback.resolution': FEEDBACK_RESOLUTIONS,
  'feedback.failureKind': FEEDBACK_FAILURE_KINDS,
  'result.verdict': ['solved', 'partial', 'unsolved'],
  'result.answerVerdict': ANSWER_VERDICTS,
  'result.judgeErrorKind': JUDGE_ERROR_KINDS,
  // 统一评分来源：只有人工分诊（HUMAN）与评测判官（LLM）会写。
  // 「代码/API 评分」无产出路径，不登记；要接入先补写入方与量纲。
  'aiScore.source': ['HUMAN', 'LLM'],
  // 量纲：binary=0/1 判定，graded=0..1 连续分。消费方必须按量纲解释。
  'aiScore.valueKind': ['binary', 'graded'],
} as const;

/**
 * 只写不读的字段登记（`pendingConsumer`）。
 *
 * 这些字段有真实产出路径，但当前没有任何消费方。按契约要么接消费、
 * 要么移除；在两者之间时先在这里登记，避免「看起来像在用」的错觉。
 * 新增字段时先问：谁读它？答不上来就先登记到这里，并写明归属。
 */
export const PENDING_CONSUMERS = {
  'summary.usage': {
    owner: 'ai-ops-usage',
    reason:
      '估算 token 与预算只写进 run.summary，用量看板尚未按 evalRunId 汇总。',
  },
  'metadata.evalRunId': {
    owner: 'ai-traces',
    reason:
      'AiScore.metadata.evalRunId 已写入，但 trace 详情尚未按它反查评测结果。',
  },
} as const;

/**
 * answer_accuracy-v6（规范版本 8）的指标分账定义（design D5）。
 * 放行指标进入基线/发布判定；诊断指标只读展示，MUST NOT 替代放行指标。
 * 文本口径见 tools/eval/e2e/METRICS.md。
 */
export const ANSWER_ACCURACY_V6_RELEASE_METRICS = [
  'mustHaveCompleteness',
  'mustHaveGroundedCorrectRate',
  'hitAt3',
] as const;

export const ANSWER_ACCURACY_V6_DIAGNOSTIC_METRICS = [
  'supportingCoverage',
  'factCoverage',
] as const;

/**
 * 指标族 → 版本。第一列是文档里的族版本标签，`summarySpecVersion`
 * 是实际写进 summary.metricSpecVersion 的值；各族旧版本保留注册用于历史读取。
 * 两族 MUST NOT 共用同一版本号；改分母口径必须升版本。
 */
export const METRIC_FAMILIES = {
  verdict3: {
    version: 'verdict3-1',
    summaryFamily: 'verdict3',
    summarySpecVersion: 'verdict3-1',
  },
  'answer_accuracy-v6': {
    version: 'answer_accuracy-v6',
    summaryFamily: 'answer_accuracy-v6',
    summarySpecVersion: '8',
  },
  'answer_accuracy-v5': {
    version: 'answer_accuracy-v5',
    summaryFamily: 'answer_accuracy-v5',
    summarySpecVersion: '7',
  },
  'answer_accuracy-v4': {
    version: 'answer_accuracy-v4',
    summaryFamily: 'answer_accuracy-v4',
    summarySpecVersion: '6',
  },
  'answer_accuracy-v3': {
    version: 'answer_accuracy-v3',
    summaryFamily: 'answer_accuracy-v3',
    summarySpecVersion: '3',
  },
  calibration: {
    version: 'calibration-1',
    summaryFamily: null,
    summarySpecVersion: null,
  },
  'knowledge-parse': {
    version: 'knowledge-parse-1',
    summaryFamily: null,
    summarySpecVersion: null,
  },
} as const satisfies Record<
  string,
  {
    version: string;
    summaryFamily: string | null;
    summarySpecVersion: string | null;
  }
>;

type TransitionTrigger = 'auto' | 'manual';
interface StateTransition {
  readonly to: string;
  readonly trigger: TransitionTrigger;
  /** 触发条件，写给人看；自动化由后续 change 实现。 */
  readonly on: string;
}

/**
 * 状态机允许的转移（需求总纲 §4）。
 * - reviewStatus：认领是正交属性，不改变 reviewStatus
 * - runStatus：单条失败不改变 run 状态，达熔断阈值才整单 FAILED
 * - regressionStatus：推进由运行结果自动完成，不靠人工口头确认
 *
 * 「无死状态」的口径：非终态至少一条出边，终态在 TERMINAL_STATES 显式声明；
 * 每个状态要么是入口，要么有入边（见 spec 2.3）。
 */
export const STATE_TRANSITIONS = {
  reviewStatus: {
    PENDING: [
      { to: 'REVIEWED', trigger: 'manual', on: '运营提交判定类结论' },
      { to: 'IGNORED', trigger: 'manual', on: '运营排除并写明理由' },
    ],
    REVIEWED: [
      { to: 'PENDING', trigger: 'manual', on: '结论被撤销，重新进入待处理' },
    ],
    IGNORED: [
      { to: 'PENDING', trigger: 'manual', on: '撤销排除，记录操作者与原因' },
    ],
  },
  runStatus: {
    RUNNING: [
      { to: 'COMPLETED', trigger: 'auto', on: '全部用例处理完毕' },
      {
        to: 'FAILED',
        trigger: 'auto',
        on: '入队/预算/未捕获异常/心跳超时/判官整体不可用',
      },
      { to: 'CANCELLED', trigger: 'manual', on: '运行发起人取消' },
    ],
    COMPLETED: [],
    FAILED: [],
    CANCELLED: [],
  },
  regressionStatus: {
    OPEN: [
      {
        to: 'FIXED_PENDING_VERIFY',
        trigger: 'auto',
        on: '某次运行判定该用例通过',
      },
    ],
    FIXED_PENDING_VERIFY: [
      { to: 'CLOSED', trigger: 'auto', on: '下一轮运行仍通过' },
      { to: 'OPEN', trigger: 'auto', on: '下一轮运行失败，打回待处理' },
      {
        to: 'REGRESSED',
        trigger: 'auto',
        on: '下一轮运行失败并记 regressedAt',
      },
    ],
    REGRESSED: [
      {
        to: 'FIXED_PENDING_VERIFY',
        trigger: 'auto',
        on: '后续运行重新判定通过',
      },
    ],
    CLOSED: [],
  },
} as const satisfies Record<string, Record<string, readonly StateTransition[]>>;

/** 终态：允许没有出边；必须在 STATE_TRANSITIONS 里登记。 */
export const TERMINAL_STATES = {
  reviewStatus: [],
  runStatus: ['COMPLETED', 'FAILED', 'CANCELLED'],
  regressionStatus: ['CLOSED'],
} as const;

/** 入口态：允许没有入边；必须在 STATE_TRANSITIONS 里登记。 */
export const ENTRY_STATES = {
  reviewStatus: ['PENDING'],
  runStatus: ['RUNNING'],
  regressionStatus: ['OPEN'],
} as const;

/**
 * 术语唯一（需求总纲 §6.6）：一个概念只有一个名字与一个义项。
 * `notThis` 是常见误用，页面文案出现即违约。
 */
export const TERMS = {
  baseline: {
    term: '基线',
    meaning: '按数据集登记的 EXTERNAL 基线 run',
    notThis: ['任意用于对比的运行', '知识库回归的上次全量运行'],
  },
  comparisonRun: {
    term: '对比运行',
    meaning: '与基线或另一次运行做对比的 run，本身不是基线',
    notThis: ['基线'],
  },
  pending: {
    term: '待分诊',
    meaning: 'reviewStatus = PENDING',
    notThis: ['已认领但未处理', '所有未关闭的反馈', '安全事件待处理'],
  },
  currentVersion: {
    term: '当前版本',
    meaning: '文档 activeVersion（正在服务的版本）',
    notThis: ['最新写入的 documentVersion'],
  },
  latestWrittenVersion: {
    term: '最新写入版本',
    meaning: 'documentVersion 中最新写入的一条，不代表正在服务',
    notThis: ['当前版本'],
  },
} as const;

/**
 * 权威层级（需求总纲 §6）：同一事实只有一个权威来源。
 * `entersQualityScore` 必须为 false 的项目不得进入任何通过率/准确率的分子分母。
 */
export const AUTHORITY_RULES = [
  {
    id: 'quality-verdict',
    rule: '质量结论以 judge verdict（多数聚合）为准；人工标注只用于校准一致率',
    entersQualityScore: false,
  },
  {
    id: 'triage-routing',
    rule: 'failureKind 只决定进哪个队列、给谁看，不参与质量分',
    entersQualityScore: false,
  },
  {
    id: 'aux-score',
    rule: 'AiScore（分诊打分）不参与质量分，展示时必须标量纲',
    entersQualityScore: false,
  },
  {
    id: 'knowledge-score',
    rule: 'parseQuality 只描述文档解析质量，不代表回答正确；未采集显示「未采集」',
    entersQualityScore: false,
  },
  {
    id: 'data-source',
    rule: '数据来源优先级：run 记录 > 页面缓存 > 前端推断；前端推断必须标注「推断」',
    entersQualityScore: false,
  },
  {
    id: 'unique-terms',
    rule: '术语唯一：基线/对比运行、待处理、当前版本/最新写入版本的义项见 TERMS',
    entersQualityScore: false,
  },
] as const;

/** 按运行时族值找登记项；老 summary 没有 metricFamily 时返回 null。 */
function registeredFamily(metricFamily: unknown) {
  if (typeof metricFamily !== 'string' || metricFamily.trim() === '') {
    return null;
  }
  return (
    Object.values(METRIC_FAMILIES).find(
      (value) => value.summaryFamily === metricFamily,
    ) ?? null
  );
}

/**
 * 校验一份 summary：族已登记、key ⊆ SUMMARY_KEYS、版本与族配对。
 * 返回违约描述数组，空数组表示通过。
 */
export function summaryContractViolations(
  summary: Record<string, unknown>,
): string[] {
  const violations: string[] = [];
  const family = registeredFamily(summary.metricFamily);
  if (!family) {
    if (summary.metricFamily == null) {
      return ['metricFamily is missing'];
    }
    return [`metricFamily ${String(summary.metricFamily)} is not registered`];
  }
  if (family.summarySpecVersion !== summary.metricSpecVersion) {
    violations.push(
      `metricSpecVersion ${String(summary.metricSpecVersion)} != registered ` +
        `${String(family.summarySpecVersion)}`,
    );
  }
  const allowed =
    SUMMARY_KEYS[family.summaryFamily as keyof typeof SUMMARY_KEYS];
  const allowedKeys = new Set<string>(allowed ?? []);
  for (const key of Object.keys(summary)) {
    if (!allowedKeys.has(key)) {
      violations.push(`unregistered summary key: ${key}`);
    }
  }
  return violations;
}

/**
 * run 级溯源与可比性：实现已搬到生产模块 run-comparability（6.1），
 * 注册表只注入「指标族已登记」这一契约专属校验。
 */
export type { RunTrace };

export function runTraceabilityIssues(run: RunTrace): string[] {
  return traceabilityIssues(run, {
    isRegisteredFamily: (family) => Boolean(registeredFamily(family)),
  });
}

/**
 * 两条 run 能否并排比较。返回非空即「比较入口应禁用」，并说明缺哪项。
 * 跨族一票否决：accuracy 减 passRate 只会产出假 delta。
 */
export function comparabilityIssues(a: RunTrace, b: RunTrace): string[] {
  return traceabilityComparabilityIssues(a, b, {
    isRegisteredFamily: (family) => Boolean(registeredFamily(family)),
  });
}
