import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Prisma } from '@prisma/client';
import { Queue } from 'bullmq';
import { createHash } from 'crypto';
import { PrismaService } from '@api/common/prisma/prisma.service';
import {
  datasetGovernance,
  isDatasetFrozen,
  normalizeDatasetMetadata,
} from '@api/common/ai/eval-dataset-governance';
import { isPrismaUniqueConstraintError } from '@api/common/prisma/prisma-error';
import { Role } from '@lucky/shared';
import { redactPiiText } from '@api/common/utils/pii-redaction';
import { redactJudgeRawCapture } from '@api/common/ai/judge-raw-output';
import {
  isAnswerVerdictDecided,
  isAnswerVerdictPassing,
  isJudgeErrorVerdict,
  normalizeExternalAnswerVerdict,
  type ExternalAnswerVerdict,
} from '@api/common/ai/correctness-verdict';
import {
  addUsageSnapshot,
  emptyUsageSnapshot,
  LlmUsageCollector,
  LlmUsageSnapshot,
} from '@api/common/ai/usage-collector';
import {
  CostedUsage,
  estimateRunCost,
  loadPriceTable,
} from '@api/common/ai/model-pricing';
import { runTraceabilityIssues, type RunTrace } from './run-comparability';
import { diffCaseSets, sortJsonValue } from './eval-case-diff';
import { CorpusFingerprintService } from '@api/common/knowledge/corpus-fingerprint.service';
import { evaluateKnowledgeStability } from '@api/common/knowledge/corpus-fingerprint';
import type { AiCustomerService } from '@api/client/ai-customer/ai-customer.service';
import { runWithContext } from '@api/common/logger/trace-context';
import type {
  RagCitation,
  RetrievalMeta,
} from '@api/client/ai-customer/graph/state';
import {
  buildJudgeInputFromMapping,
  classifyJudgeError,
  isEvidenceJudgeInputMapping,
  isV8JudgeInputMapping,
} from '@api/admin/rag/judge-input-spec';
import { resolveJudgeEvidence } from '@api/admin/rag/judge-evidence';
import type { RagService } from '@api/admin/rag/rag.service';
import { BUILTIN_JUDGE_INPUT_MAPPING } from '@api/admin/rag/variable-mapping.definitions';
import { EvalAssignmentJudgeService } from './eval-assignment-judge.service';
import { EvalRuleDispatchService } from './eval-rule-dispatch.service';
import { EvalScoreService } from './eval-score.service';
import {
  EvalDatasetVersionService,
  parseDatasetVersionSnapshot,
} from './eval-dataset-version.service';
import {
  computeModelAgreement,
  JudgeModelAgreement,
  notComputableAgreement,
} from './eval-model-agreement';
import { EVAL_RUN_RESULTS_LIMITS } from './dto/eval-input.validators';
import {
  AiEvalJudgeService,
  JudgeFailureError,
  TaskJudgeResult,
} from './ai-eval-judge.service';
import {
  EXTERNAL_METRIC_FAMILY,
  EXTERNAL_METRIC_FAMILY_V4,
  EXTERNAL_METRIC_FAMILY_V5,
  externalMetricFamilyForSpecVersion,
  INTERNAL_METRIC_FAMILY,
  INTERNAL_METRIC_SPEC_VERSION,
  judgePromptVersionForJudgeSpecVersion,
} from './judge-spec';
import { PRELABEL_LABELER } from './annotation-labels';
import {
  CALIBRATION_DATASET_NAME,
  CALIBRATION_LABELS,
  computeCategoryAgreement,
  type CalibrationLabel,
} from './calibration';
import { AddEvalCasesDto } from './dto/eval-dataset.dto';
import { ImportEvalCasesDto, ImportEvalCaseDto } from './dto/eval-import.dto';
import {
  DEFAULT_EVAL_EXPECTED_OUTPUT_SCHEMA,
  DEFAULT_EVAL_INPUT_SCHEMA,
  EvalCaseIssue,
  EvalObjectSchema,
  normalizeEvalQuestionKey,
  resolveEvalExternalKey,
  validateEvalCase,
  validateEvalSchema,
} from './eval-schema';
import {
  datasetContractVersionOfSnapshot,
  EvalRequiredFactsContractVersion,
  hasNonEmptyRequiredFacts,
  requiredFactsFingerprintOfSnapshot,
} from './required-facts';
import { collectRequiredFactsPublishIssues } from './required-facts-provenance';
import {
  CreateExternalRunDto,
  ExternalEvalCaseSnapshotDto,
  ExternalEvalResultDto,
  IngestExternalResultsDto,
  JUDGE_ERROR_KINDS,
  JUDGE_FAILURE_KINDS,
  JudgeErrorKind,
} from './dto/external-eval.dto';
import { AI_EVAL_QUEUE, AI_EVAL_RUN_JOB, AiEvalJobData } from './ai-eval.queue';
import { buildExecutorFingerprint } from './ai-eval-executor';
import { computeKbRegressionStatus } from './kb-regression.util';
import {
  CaseDiffClass,
  CaseOutcome,
  classifyCaseDiff,
  outcomeFromAnswerVerdict,
  outcomeFromVerdict,
} from './case-history.util';
import {
  evaluateRunEvidence,
  maxHarnessFailureRate,
} from './run-evidence.util';
import { buildRetrievalEvidence } from './eval-retrieval-evidence';
import {
  getAiConfig,
  getAiConfigEntry,
} from '@api/admin/ai-config/ai-config.runtime';
import {
  AuditLogService,
  type AuditRecordParams,
} from '@api/common/audit/audit-log.service';
import {
  AUDIT_ACTION,
  AUDIT_MODULE,
} from '@api/common/audit/audit-log.constants';
import {
  ReleaseManifestService,
  type ReleaseManifestView,
} from './release-manifest.service';
import {
  computeIndexVersion,
  resolveReleaseCodeSha,
  resolveReleaseEnv,
} from './release-version.util';
import {
  DEFAULT_RELEASE_GATE_MODE,
  RELEASE_GATE_MODE_CONFIG_KEY,
  parseReleaseGateMode,
  type ReleaseGateMode,
} from './release-gate-mode';

export type EvalMode = 'STORED' | 'LIVE' | 'EXTERNAL';

/**
 * LIVE 评测用户：配置中心（DB）优先，未覆盖时回退环境变量。
 *
 * 不要直接读 process.env：compose 用 `${AI_EVAL_LIVE_USER_ID:-}` 在容器创建时
 * 注入，从没 export 的 shell 重建容器就会变成空值，之后每次 LIVE 运行都报
 * not configured。配置中心存在 DB 里，跨容器重建不丢。
 */
function resolveLiveEvalUserId(): string | null {
  const value = getAiConfig('eval.liveUserId');
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** run 内单个 evaluator 的尝试计数；无生效指派时不会出现。 */
interface EvaluatorAttemptStats {
  attempts: number;
  success: number;
  failed: number;
  failedKinds: Record<string, number>;
}

export interface EvaluatorStatSummary {
  evaluatorVersionId: string;
  attempts: number;
  success: number;
  failed: number;
  /** 有失败时按判官错误分类计数（如 evidence_unavailable）。 */
  failedKinds?: Record<string, number>;
  /** 本次运行有成功判分 → available；全部失败 → unavailable。 */
  status: 'available' | 'unavailable';
}

/**
 * run 级失败类别（见需求总纲 §4.2）：入队、预算、未捕获异常、心跳超时、判官整体不可用。
 * 单条失败不落这里——那是 judgeErrors / executionError 的事。
 */
/** 两次运行差异里单个用例的展示信息。 */
export interface CaseDiffItem {
  caseId: string;
  question: string;
  baselineVerdict: string | null;
  currentVerdict: string | null;
}

/**
 * 人工标注里可归一到二元通过的取值。`solved` 记为通过，其余记为不通过，
 * 与离线 `tools/eval/calibration/agreement.mjs` 的主口径一致；`null` 与
 * 预标注不参与校准。
 */
const HUMAN_CORRECTNESS_VALUES = new Set([
  'solved',
  'partial',
  'unsolved',
  'unsafe',
  'abstain',
]);

/**
 * 同一目标有多条人工标注时取最新一条作为人工真值，避免多人标注被重复
 * 计入校准分母（同一会话/用例在标签口径里只能有一个结论）。时间相同
 * 时按标注者 ID 决定，保证结果确定。
 */
function isLaterHumanAnnotation(
  candidate: { updatedAt: Date | null; labelerId: string },
  current: { updatedAt: Date | null; labelerId: string },
): boolean {
  const candidateAt = candidate.updatedAt?.getTime() ?? 0;
  const currentAt = current.updatedAt?.getTime() ?? 0;
  if (candidateAt !== currentAt) return candidateAt > currentAt;
  return candidate.labelerId > current.labelerId;
}

/** 校准最小样本量：低于它只报「样本不足」，不给百分比结论。 */
export const CALIBRATION_MIN_SAMPLE = 20;

/**
 * 会话标注里能与判官结论配对的轮次：判官按用例首轮判分，而标注队列
 * 按用户消息序号落库（首轮 = 1，见 `pairTurns`），两者必须用同一口径。
 */
export const CALIBRATION_FIRST_TURN = 1;

/** 标注与判官结论对不上的一条记录；两种口径共用同一结构。 */
export interface CalibrationDisagreement {
  /** 运行口径为 caseId；会话集口径为 conversationId。 */
  caseId: string;
  /** 会话集口径下指向会话；运行口径为 null。 */
  conversationId?: string | null;
  question: string | null;
  judgeVerdict: string;
  humanCorrectness: string;
  judgeReason: string | null;
  humanComment: string;
  labelerId: string;
}

/** 兼容旧命名：运行口径的分歧明细。 */
export type RunCalibrationDisagreement = CalibrationDisagreement;

interface CalibrationBase {
  /** 校准口径：按一次运行，或按会话集。 */
  scope: 'run' | 'conversation_set';
  threshold: number;
  /** 可比对的标注数（人工标注 × 判官有结论） */
  n: number;
  /** 未纳入比对：预标注、标签为空等人工侧不可用项 */
  excluded: number;
  /** 有标注但判官没有结论：判官失败、结果缺失、非首轮等。 */
  unavailable: number;
  /** 人/判官通过率（二元通过占比，百分比保留一位）；样本不足时为 null。 */
  humanPassRate: number | null;
  judgePassRate: number | null;
  disagreements: CalibrationDisagreement[];
  note: string;
}

/**
 * 判官校准结果。样本充足时带一致率；样本不足时类型上就没有
 * agreementRate 字段，避免消费方把不存在的结论读成 0%。
 */
export type RunCalibration = CalibrationBase & {
  scope: 'run';
  runId: string;
  datasetId: string;
  metricFamily: string;
} & (
    | {
        status: 'ok';
        agreements: number;
        /** 一致率百分比（保留一位小数） */
        agreementRate: number;
      }
    | { status: 'insufficientSample' }
  );

/**
 * 会话集口径的一个指标族分组。内部运行与外部运行的判官结论维度不同，
 * 必须各自过门槛、各自算一致率，不能合成一个跨族百分比。
 */
export type ConversationCalibrationGroup = {
  metricFamily: string;
  /** 该族里有配对结论的会话数 */
  conversations: number;
  status: 'ok' | 'insufficientSample';
  n: number;
  excluded: number;
  unavailable: number;
  humanPassRate: number | null;
  judgePassRate: number | null;
  agreements?: number;
  agreementRate?: number;
  disagreements: CalibrationDisagreement[];
  note: string;
};

/**
 * 会话集口径校准：只采用有运行/用例关联的会话标注，按运行结果配对，
 * 并按指标族分组。无运行关联、非首轮或结果缺失的标注不计入任何分组，
 * 只在 `unlinked` 与 `note` 明示。
 */
export type ConversationCalibration = {
  scope: 'conversation_set';
  threshold: number;
  groups: ConversationCalibrationGroup[];
  /** 有标注但无法定位运行/结果的条数（无关联、非首轮、结果缺失）。 */
  unlinked: number;
  /** 人工侧不可校准的条数（预标注、标签为空、非人工）。 */
  excluded: number;
  note: string;
};

/**
 * 分类一致性：判官与人工都落在 solved / partial / unsolved 时才进入
 * 3×3 矩阵；人工 unsafe / abstain 单独计数排除。样本不足时不带任何
 * 百分比，外部指标族明确标记不适用，避免把「没算」读成「0%」。
 */
export type CategoryAgreement =
  | {
      status: 'ok';
      labels: CalibrationLabel[];
      /** 分类样本量（≤ 二元 n）。 */
      n: number;
      agreements: number;
      /** 分类一致率百分比（一位小数）。 */
      agreementRate: number;
      /** Cohen's κ（三位小数）；pe=1 时无定义，返回 null。 */
      cohenKappa: number | null;
      /** 按人工标签 support 加权的 F1（三位小数）。 */
      weightedF1: number;
      /** 行 = 判官，列 = 人工；零计数也返回。 */
      matrix: Array<{
        judge: CalibrationLabel;
        human: CalibrationLabel;
        count: number;
      }>;
      excludedLabels: { unsafe: number; abstain: number };
      note: string;
    }
  | {
      status: 'insufficientSample';
      n: number;
      excludedLabels: { unsafe: number; abstain: number };
      note: string;
    }
  | { status: 'notApplicable'; note: string };

/**
 * 样本级校准：人工标签与判官结论按「来源会话 + 轮次」配对。
 * 只读一次指定运行；没有运行或数据集时用状态字段表达，不伪造成 0%。
 */
export type SampleCalibration = {
  scope: 'sample';
  status: 'noDataset' | 'noRun' | 'ok' | 'insufficientSample';
  threshold: number;
  datasetId: string | null;
  runId: string | null;
  datasetVersionId: string | null;
  judgeSpecVersion: string | null;
  judgePromptHash: string | null;
  judgeModel: string | null;
  metricFamily: string | null;
  /** 内部指标族的三分类对比；外部指标族返回 notApplicable。 */
  categoryAgreement?: CategoryAgreement;
  n: number;
  excluded: number;
  unavailable: number;
  /** 有效会话标注，但对应轮次没有提升为样本。 */
  unlinked: number;
  /** 已提升样本在本次运行中没有判分结果。 */
  unmatched: number;
  humanPassRate: number | null;
  judgePassRate: number | null;
  agreements?: number;
  agreementRate?: number;
  disagreements: CalibrationDisagreement[];
  note: string;
};

/** 配对后的一条校准样本；两种口径都先归一到这个形状再汇总。 */
interface CalibrationPair {
  caseId: string;
  conversationId: string | null;
  question: string | null;
  judgeVerdict: string;
  humanCorrectness: string;
  /** 判官二元通过；不可用时该样本不会进入 pairs。 */
  judgePass: boolean;
  /** 人工二元通过：solved 为 true，其余为 false。 */
  humanPass: boolean;
  judgeReason: string | null;
  humanComment: string;
  labelerId: string;
}

/** 两种口径共用的汇总结果。样本不足时结构上没有 agreementRate。 */
type CalibrationSummary =
  | {
      status: 'ok';
      n: number;
      excluded: number;
      unavailable: number;
      humanPassRate: number;
      judgePassRate: number;
      agreements: number;
      agreementRate: number;
      disagreements: CalibrationDisagreement[];
      note: string;
    }
  | {
      status: 'insufficientSample';
      n: number;
      excluded: number;
      unavailable: number;
      humanPassRate: null;
      judgePassRate: null;
      disagreements: CalibrationDisagreement[];
      note: string;
    };

/** 百分比保留一位小数；只用于展示，不参与判定。 */
function percentOf(numerator: number, denominator: number): number {
  return Math.round((numerator / denominator) * 1000) / 10;
}

export type EvalFailureCategory =
  | 'enqueue'
  | 'budget'
  | 'unhandled'
  | 'heartbeat'
  | 'judge_unavailable';

/** 连续判官失败达熔断阈值：整单失败的专用错误，便于归类为 judge_unavailable。 */
export class JudgeCircuitOpenError extends Error {
  constructor(
    readonly failures: number,
    cause: string,
  ) {
    super(`judge failed ${failures} times in a row: ${cause}`);
    this.name = 'JudgeCircuitOpenError';
  }
}

/** 外部运行物化出的数据集名前缀；同时用于阻止对 harness 数据集启动 STORED/LIVE 重跑。 */
export const EXTERNAL_DATASET_PREFIX = 'e2e:';

/** EXTERNAL run 可能跑几小时，stale 清扫阈值放宽到 24 小时。 */
export const EXTERNAL_RUN_STALE_MS = 24 * 60 * 60 * 1000;

/** 内部 run 的 stale 阈值默认 30 分钟；可用 AI_EVAL_RUN_STALE_MS 覆盖（测试/压测）。 */
export const INTERNAL_RUN_STALE_MS = 30 * 60 * 1000;

/** 心跳最小写间隔：连跑时每条用例都写会把写放大成每 case 一次。 */
export const EVAL_HEARTBEAT_INTERVAL_MS = 30 * 1000;

/**
 * 基线登记的最低样本量：总数与知识类用例都要达标，防止小样本高准确率被登记。
 *
 * 「知识类」= 判官打分的用例（knowledge / negative / multi / 旧名 kb）：
 * 准确率是统计量，样本太少就没有意义，每类至少 12 条。
 * 「规则类」= 确定性核验的用例（action / read / boundary）：通过与否由规则算出，
 * 不存在抽样误差，只要求「这一类被覆盖到」，下限 6 条（题库结构上最少的一类）。
 * 未知类别按知识类口径从严处理，避免数据脏了以后被当成规则类放行。
 */
export const MIN_PROMOTE_TOTAL_SAMPLES = 150;
export const MIN_PROMOTE_SAMPLES_PER_KNOWLEDGE_KIND = 12;
export const MIN_PROMOTE_SAMPLES_PER_RULE_KIND = 6;
export const RULE_CASE_KINDS: ReadonlySet<string> = new Set([
  'action',
  'read',
  'boundary',
]);

function resolveInternalRunStaleMs(): number {
  const raw = Number(process.env.AI_EVAL_RUN_STALE_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : INTERNAL_RUN_STALE_MS;
}

/**
 * 连续判官失败熔断阈值（默认 5）。
 * 单条失败留痕后继续；连续失败到这个数说明判官整体不可用，
 * 再跑下去只会烧 token 产出一批同样不可信的数字，整单直接 FAILED。
 */
export const DEFAULT_JUDGE_FAILURE_CIRCUIT = 5;

function resolveJudgeFailureCircuit(): number {
  const raw = Number(process.env.AI_EVAL_JUDGE_FAILURE_CIRCUIT);
  return Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_JUDGE_FAILURE_CIRCUIT;
}

/**
 * 内部 run 的用例快照哈希：只排序后的 caseId 集合，与顺序无关、与回答内容无关。
 * 同批用例任何时候复算都得到同一个值，用来回答「两次 run 是不是同一套题」。
 */
export function snapshotHashOfCaseIds(ids: string[]): string {
  return createHash('sha256')
    .update([...ids].sort().join('\n'))
    .digest('hex');
}

/**
 * 题干查重键：NFKC 抹平全半角，压缩空白并统一小写。
 * 只用于查重，不改写入值——审核者仍看到原始题干。
 */
export function normalizeEvalQuestion(question: string): string {
  return normalizeEvalQuestionKey(question);
}

/** 运行代码版本：与 /health 同口径（APP_VERSION > GIT_SHA > unknown）。 */
export function resolveEvalCodeVersion(
  env: Record<string, string | undefined> = process.env,
): string {
  return resolveReleaseCodeSha(env);
}

/** 注入令牌：避免评测服务直接依赖客服 graph 的庞大运行时依赖。 */
export const AI_EVAL_LIVE_AI = 'AI_EVAL_LIVE_AI';

/** v6 判官证据装配使用的 RAG 读取入口；测试可直接注入替身。 */
export const EVAL_JUDGE_EVIDENCE_RAG = 'EVAL_JUDGE_EVIDENCE_RAG';

/**
 * 指标定义版本。真源是 tools/eval/e2e/metrics-spec.mjs 的 METRIC_SPEC_VERSION
 * 与同目录 METRICS.md；本常量只是服务端镜像，新增 harness 测试锁死两者一致。
 * 只有同一版本下的运行才能登记为基线，否则数字不可直接比较。
 */
export const CURRENT_METRIC_SPEC_VERSION = '8';

/** 基线准入的判官失败率上限；可用 EVAL_MAX_JUDGE_ERROR_RATE 覆盖。 */
export const DEFAULT_MAX_JUDGE_ERROR_RATE = 0.02;

/**
 * 基线准入的判官一致性下限（judgeAgreement = 全票一致用例 / ≥2 次成功用例）；
 * 可用 EVAL_MIN_JUDGE_AGREEMENT 覆盖。缺失时视为无法验证稳定性，一律拒绝。
 */
export const DEFAULT_MIN_JUDGE_AGREEMENT = 0.95;

/**
 * promote 的事务级 advisory lock：并发提升基线时串行化「先清旧基线、再写新基线」，
 * 避免两个请求同时通过校验后各写一条 isBaseline=true。
 */
export const PROMOTE_BASELINE_LOCK_KEY = 4127401;

/**
 * Token 估算口径（不是真实 usage）。
 *
 * testChat / judge 都不回传 token 用量，所以只能按字符数估算：
 *   estimatedTokens = ceil((question.length + answer.length + overhead) / 4)
 * - 4 字符 ≈ 1 token（中英混排的粗估，中文会低估）；
 * - overhead 是固定指令/prompt 包装开销（字符），只覆盖 judge 提示词与
 *   JSON 外壳，不含 RAG 检索上下文；
 * - 估算只用于预算护栏和成本可见性，不能当作真实账单。
 */
export const EVAL_ESTIMATE_CHARS_PER_TOKEN = 4;
export const EVAL_ESTIMATE_PROMPT_OVERHEAD_CHARS = 600;

/** 单次 run 的默认 token 预算；AI_EVAL_RUN_TOKEN_BUDGET <= 0 时关闭护栏。 */
export const DEFAULT_EVAL_RUN_TOKEN_BUDGET = 1_000_000;

/**
 * 预算预测的移动平均参数。
 *
 * 字符估算只算题干与固定开销，不含 RAG 上下文、系统提示词、多节点调用与
 * 判官提示词；真实用量通常是估算的数倍。所以：拿到真实样本后改用真实用量
 * 的指数移动平均做下一条的预测，并乘安全系数，避免阈值附近的抖动误停。
 * 旧默认阈值 200k 按估算口径定，接真实账本后必然大面积超限，故一并上调。
 */
export const EVAL_BUDGET_EWMA_ALPHA = 0.5;
export const EVAL_BUDGET_EWMA_SAFETY = 1.1;

/**
 * 翻转率低于该样本量时标注低样本：百分比只是描述，不足以当成门禁依据。
 * 与判官校准的最小样本保持一致（20）。
 */
export const DRIFT_LOW_SAMPLE_THRESHOLD = 20;

/** 差异接口展示的两端运行元数据快照。 */
interface RunMetaSnapshot {
  id: string;
  mode: string | null;
  status: string | null;
  scope: string | null;
  metricFamily: string;
  metricSpecVersion: string | null;
  judgeSpecVersion: string | null;
  judgePromptVersion: string | null;
  datasetContractVersion: EvalRequiredFactsContractVersion | null;
  datasetHash: string | null;
  requiredFactsFingerprint: string | null;
  datasetVersionId: string | null;
  variableMappingVersionId: string | null;
  startedAt: Date | null;
}

interface EvalUsageEstimate {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

interface EvalRunUsage {
  estimatedTokens: number;
  promptTokens: number;
  completionTokens: number;
  budget: number;
  exceeded: boolean;
  /**
   * 真实用量账本（provider 回传），按角色分账。
   * 与 estimatedTokens 并存：估算账本保留历史语义，真实账本只增不改。
   */
  real: { chat: LlmUsageSnapshot; judge: LlmUsageSnapshot };
  /**
   * 本次运行判官使用的模型（来自 run 行快照）。
   * 缺省时成本只能走全局回退，不能假设是默认判官模型。
   */
  judgeModel?: string | null;
  /**
   * 预算判定依据：还没拿到真实样本时用估算，拿到后切到真实用量移动平均。
   * 随 summary 落库，历史运行的停跑原因才可解释。
   */
  budgetBasis: 'estimated-v1' | 'real-ewma-v1';
  /** 最近用例真实 token 的指数移动平均；无样本时为 null。 */
  realEwma: number | null;
  /** 参与移动平均的真实样本条数。 */
  realSamples: number;
}

/**
 * 估算一条用例的 token 用量。
 * 总量严格按需求公式一次取整；成本拆分用 prompt 部分，回答部分取差值。
 */
export function estimateEvalCaseTokens(
  question: string,
  answer: string | null | undefined,
  overheadChars = EVAL_ESTIMATE_PROMPT_OVERHEAD_CHARS,
): EvalUsageEstimate {
  const questionLength = typeof question === 'string' ? question.length : 0;
  const answerLength = typeof answer === 'string' ? answer.length : 0;
  const promptTokens = Math.ceil(
    (questionLength + overheadChars) / EVAL_ESTIMATE_CHARS_PER_TOKEN,
  );
  const totalTokens = Math.ceil(
    (questionLength + answerLength + overheadChars) /
      EVAL_ESTIMATE_CHARS_PER_TOKEN,
  );
  return {
    promptTokens,
    completionTokens: Math.max(0, totalTokens - promptTokens),
    totalTokens,
  };
}

/** LIVE 模式只需要 testChat 这一条真实 AI 入口。 */
export interface LiveAiRunner {
  testChat(
    message: string,
    userId: string,
    debug?: boolean,
    sessionId?: string,
    options?: {
      usageCollector?: LlmUsageCollector;
      trace?: {
        conversationId: string;
        triggerMessageId?: string | null;
        source?: string;
        metadata?: Record<string, any>;
      };
    },
  ): Promise<{
    agentOutput: string;
    pendingConfirm?: Record<string, any> | null;
    /** 本轮 RAG 引用；老实现可能不返回，按空数组处理 */
    sources?: RagCitation[];
    /** 本轮检索元信息；老实现可能不返回，按 null 处理 */
    retrievalMeta?: RetrievalMeta | null;
    /** 本轮 trace 落库后的 id；未开启/写入失败时为 null */
    traceId?: string | null;
  }>;
}

export interface StartRunOptions {
  mode?: EvalMode;
  /** 不传 = 回退到当前基线；null = 显式不对比 */
  baselineRunId?: string | null;
}

interface BaselineSnapshot {
  passRate: number;
  verdictByCase: Map<string, string | null>;
}

interface AnswerBaselineSnapshot {
  accuracy: number | null;
  verdictByCase: Map<string, string | null>;
}

/** run.datasetSnapshot 的结构；hash 存的是 harness 传来的 datasetFingerprint。 */
interface ExternalDatasetSnapshot {
  hash: string;
  /** 数据集事实契约版本；旧快照缺失时由 cases 派生。 */
  datasetContractVersion?: EvalRequiredFactsContractVersion;
  contractStatus?: 'verified' | 'exempt';
  requiredFactsFingerprint?: string | null;
  /** harness/服务端钉住的正确性提示词版本；旧快照缺省时按 judgeSpecVersion 配对派生。 */
  judgePromptVersion?: string | null;
  cases: Array<{
    caseId: string;
    kind?: string;
    question: string;
    expectedDocIds: string[];
    lang?: string;
    requiredFacts?: unknown;
  }>;
}

interface CaseVerdict {
  caseId: string;
  verdict: string;
}

@Injectable()
export class AiEvalDatasetService {
  private readonly logger = new Logger(AiEvalDatasetService.name);

  /**
   * 每个 run 最近一次心跳写入时间（进程内）。
   * 只用来看是否到了 30s 写窗口，不参与存活判定——判定只认 DB 的 heartbeatAt。
   */
  private readonly lastHeartbeatAt = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly judge: AiEvalJudgeService,
    @Inject(AI_EVAL_LIVE_AI) private readonly aiCustomer: LiveAiRunner,
    @InjectQueue(AI_EVAL_QUEUE)
    private readonly queue: Queue<AiEvalJobData>,
    private readonly corpusFingerprint: CorpusFingerprintService,
    private readonly releaseManifest: ReleaseManifestService,
    private readonly audit: AuditLogService,
    private readonly dispatch: EvalRuleDispatchService,
    private readonly assignments: EvalAssignmentJudgeService,
    private readonly scores: EvalScoreService,
    private readonly datasetVersions: EvalDatasetVersionService,
    @Optional()
    @Inject(EVAL_JUDGE_EVIDENCE_RAG)
    private readonly rag?: RagService,
  ) {}

  /** 审计 best-effort：写失败不能回滚已经提交的业务状态。 */
  private auditSafely(params: AuditRecordParams): Promise<void> {
    return this.audit.record(params).catch(() => undefined);
  }

  async listDatasets() {
    const datasets = await this.prisma.aiEvalDataset.findMany({
      where: { deletedAt: null },
      orderBy: { updatedAt: 'desc' },
      include: {
        _count: {
          select: { cases: { where: { isDeleted: false } }, runs: true },
        },
      },
    });
    return datasets.map((dataset) => ({
      ...dataset,
      metadata: normalizeDatasetMetadata(
        (dataset as { metadata?: unknown }).metadata,
        dataset.name,
      ),
      governance: datasetGovernance(dataset),
    }));
  }

  /**
   * 软删除数据集：仅标记 deletedAt/deletedBy，列表隐藏，历史运行/版本/审计保留。
   * 冻结、规范主评测集与系统集受保护；重复/并发删除幂等且只写一次审计。
   */
  async deleteDataset(id: string, actorId?: string, reason?: string) {
    return this.prisma.$transaction(async (tx) => {
      const dataset = await tx.aiEvalDataset.findUnique({
        where: { id },
        select: { id: true, name: true, metadata: true, deletedAt: true },
      });
      if (!dataset) throw new NotFoundException('Eval dataset not found');
      if (dataset.deletedAt) {
        return { id, deleted: false, alreadyDeleted: true };
      }
      const governance = datasetGovernance(dataset);
      if (governance.system) {
        throw new BadRequestException('系统数据集受保护，不能删除');
      }
      if (governance.frozen) {
        throw new BadRequestException(
          '数据集已冻结（只读），不能删除；请先克隆为新数据集',
        );
      }
      if (governance.canonicalFor) {
        throw new BadRequestException('规范主评测集受保护，不能删除');
      }
      const result = await tx.aiEvalDataset.updateMany({
        where: { id, deletedAt: null },
        data: { deletedAt: new Date(), deletedBy: actorId ?? null },
      });
      if (result.count === 0) {
        return { id, deleted: false, alreadyDeleted: true };
      }
      await this.audit.recordTx(tx, {
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_DATASET_DELETE,
        target: id,
        from: governance.status,
        to: 'deleted',
        reason: reason ?? null,
        actorId: actorId ?? null,
      });
      return { id, name: dataset.name, deleted: true };
    });
  }

  /**
   * harness 物化的数据集是快照，任何控制台写操作都会破坏同步与历史证据；
   * 冻结数据集只读，必须克隆为新数据集后才能修改。
   */
  private assertDatasetNotDeleted(
    dataset: { deletedAt?: Date | null } | null | undefined,
    action: string,
  ): void {
    if (dataset?.deletedAt) {
      throw new BadRequestException(`数据集已删除，无法${action}`);
    }
  }

  private assertDatasetWritable(
    dataset:
      | { name?: string | null; metadata?: unknown; deletedAt?: Date | null }
      | null
      | undefined,
    action: string,
  ): void {
    this.assertDatasetNotDeleted(dataset, `执行 ${action}`);
    const name = dataset?.name;
    if (
      typeof name === 'string' &&
      name.trim().toLowerCase().startsWith(EXTERNAL_DATASET_PREFIX)
    ) {
      throw new BadRequestException(
        `External harness datasets are read-only; cannot ${action}`,
      );
    }
    if (isDatasetFrozen(dataset?.metadata)) {
      throw new BadRequestException(
        `数据集已冻结（只读），请克隆为新数据集后再修改；cannot ${action}`,
      );
    }
  }

  async createDataset(input: {
    name: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
    expectedOutputSchema?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
    createdBy?: string;
  }) {
    if (input.name.trim().toLowerCase().startsWith(EXTERNAL_DATASET_PREFIX)) {
      throw new BadRequestException(
        'Dataset name prefix "e2e:" is reserved for harness snapshots',
      );
    }
    const inputSchema = this.resolveSchema(
      input.inputSchema,
      DEFAULT_EVAL_INPUT_SCHEMA,
      'inputSchema',
    );
    const expectedOutputSchema = this.resolveSchema(
      input.expectedOutputSchema,
      DEFAULT_EVAL_EXPECTED_OUTPUT_SCHEMA,
      'expectedOutputSchema',
    );
    return this.prisma.aiEvalDataset.create({
      data: {
        name: input.name,
        description: input.description,
        inputSchema: inputSchema as any,
        expectedOutputSchema: expectedOutputSchema as any,
        ...(input.metadata !== undefined
          ? {
              metadata: normalizeDatasetMetadata(
                input.metadata,
                input.name,
              ) as any,
            }
          : {}),
        createdBy: input.createdBy,
      },
    });
  }

  /**
   * 更新数据集的 schema。已有 schema 未提交时保持不变；
   * schema 变更只影响后续写入，历史运行仍按快照解释。
   */
  async updateDataset(
    id: string,
    input: {
      name?: string;
      description?: string;
      inputSchema?: Record<string, unknown>;
      expectedOutputSchema?: Record<string, unknown>;
      metadata?: Record<string, unknown>;
    },
  ) {
    const dataset = await this.prisma.aiEvalDataset.findUnique({
      where: { id },
      select: { id: true, name: true, metadata: true, deletedAt: true },
    });
    if (!dataset) throw new NotFoundException('Eval dataset not found');
    this.assertDatasetWritable(dataset, 'update dataset');

    return this.prisma.aiEvalDataset.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined
          ? { description: input.description }
          : {}),
        ...(input.inputSchema !== undefined
          ? {
              inputSchema: this.resolveSchema(
                input.inputSchema,
                DEFAULT_EVAL_INPUT_SCHEMA,
                'inputSchema',
              ) as any,
            }
          : {}),
        ...(input.expectedOutputSchema !== undefined
          ? {
              expectedOutputSchema: this.resolveSchema(
                input.expectedOutputSchema,
                DEFAULT_EVAL_EXPECTED_OUTPUT_SCHEMA,
                'expectedOutputSchema',
              ) as any,
            }
          : {}),
        ...(input.metadata !== undefined
          ? {
              metadata: normalizeDatasetMetadata(
                input.metadata,
                input.name ?? dataset.name,
              ) as any,
            }
          : {}),
      },
    });
  }

  /** 更新治理元数据（用途/状态/负责人/冻结/规范主集）；冻结状态切换写审计。 */
  async updateDatasetMetadata(
    id: string,
    input: Record<string, unknown>,
    actorId?: string,
  ) {
    const dataset = await this.prisma.aiEvalDataset.findUnique({
      where: { id },
      select: { id: true, name: true, metadata: true, deletedAt: true },
    });
    if (!dataset) throw new NotFoundException('Eval dataset not found');
    this.assertDatasetNotDeleted(dataset, '更新数据集元数据');
    if (dataset.name.trim().toLowerCase().startsWith(EXTERNAL_DATASET_PREFIX)) {
      throw new BadRequestException(
        'External harness datasets are read-only; cannot update dataset metadata',
      );
    }
    const before = normalizeDatasetMetadata(dataset.metadata, dataset.name);
    const next = normalizeDatasetMetadata(
      { ...before, ...input },
      input.name === undefined ? dataset.name : String(input.name),
    );
    const updated = await this.prisma.aiEvalDataset.update({
      where: { id },
      data: { metadata: next as any },
    });
    if (
      input.status !== undefined ||
      input.frozen !== undefined ||
      input.canonicalFor !== undefined
    ) {
      await this.auditSafely({
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_DATASET_UPDATE,
        target: id,
        from: before.status,
        to: next.status,
        reason: typeof input.reason === 'string' ? input.reason : null,
        actorId: actorId ?? null,
      });
    }
    return {
      ...updated,
      metadata: normalizeDatasetMetadata(
        (updated as { metadata?: unknown }).metadata,
        updated.name,
      ),
      governance: datasetGovernance(updated),
    };
  }

  /**
   * 克隆数据集：复制 schema 与内容（优先激活版本快照，无激活版本则当前
   * 有效用例），创建可写的新数据集。冻结源集保持不变，只能通过克隆派生。
   */
  async cloneDataset(
    sourceId: string,
    input: {
      name: string;
      description?: string;
      purpose?: string;
      owner?: string;
      metadata?: Record<string, unknown>;
      createdBy?: string;
    },
  ) {
    const source = await this.prisma.aiEvalDataset.findUnique({
      where: { id: sourceId },
      select: {
        id: true,
        name: true,
        description: true,
        inputSchema: true,
        expectedOutputSchema: true,
        metadata: true,
        activeVersionId: true,
        deletedAt: true,
      },
    });
    if (!source) throw new NotFoundException('Eval dataset not found');
    this.assertDatasetNotDeleted(source, '克隆数据集');
    const name = input.name.trim();
    if (name.toLowerCase().startsWith(EXTERNAL_DATASET_PREFIX)) {
      throw new BadRequestException(
        'Dataset name prefix "e2e:" is reserved for harness snapshots',
      );
    }
    const duplicate = await this.prisma.aiEvalDataset.findUnique({
      where: { name },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictException(`数据集名称已存在：${name}`);
    }

    type CloneRow = {
      question: string;
      answer: string;
      expect: unknown;
      tags: unknown;
      expected: unknown;
      expectedAnswer: string | null;
      requiredFacts: unknown;
      metadata: unknown;
      externalKey: string | null;
      source: string | null;
    };
    let rows: CloneRow[] = [];
    if (source.activeVersionId) {
      const pinned = await this.datasetVersions.readPinnedCases(
        sourceId,
        source.activeVersionId,
      );
      const current = await this.prisma.aiEvalCase.findMany({
        where: { id: { in: pinned.map((row) => row.caseId) } },
        select: { id: true, externalKey: true, source: true },
      });
      const currentById = new Map(
        current.map(
          (row: {
            id: string;
            externalKey: string | null;
            source: string | null;
          }) => [row.id, row],
        ),
      );
      rows = pinned.map((row) => ({
        question: row.question,
        answer: row.answer,
        expect: row.expect,
        tags: row.tags,
        expected: row.expected,
        expectedAnswer: row.expectedAnswer,
        requiredFacts: row.requiredFacts ?? null,
        metadata: row.metadata,
        externalKey: currentById.get(row.caseId)?.externalKey ?? null,
        source: currentById.get(row.caseId)?.source ?? 'clone',
      }));
    } else {
      const cases = await this.prisma.aiEvalCase.findMany({
        where: { datasetId: sourceId, isDeleted: false },
        orderBy: { createdAt: 'asc' },
      });
      rows = cases.map((row: any) => ({
        question: row.question,
        answer: row.answer,
        expect: row.expect,
        tags: row.tags,
        expected: row.expected,
        expectedAnswer: row.expectedAnswer,
        requiredFacts: row.requiredFacts ?? null,
        metadata: row.metadata,
        externalKey: row.externalKey ?? null,
        source: row.source ?? 'clone',
      }));
    }

    const sourceMeta = normalizeDatasetMetadata(source.metadata, source.name);
    const clonedMeta = normalizeDatasetMetadata(
      {
        ...(input.metadata ?? {}),
        purpose: input.purpose ?? sourceMeta.purpose,
        owner: input.owner ?? sourceMeta.owner,
        status: 'active',
        frozen: false,
        system: false,
        canonicalFor: undefined,
      },
      name,
    );
    // 不继承源集的冻结/归档/规范主集标识，避免克隆体变成新的只读主集。
    delete (clonedMeta as Record<string, unknown>).canonicalFor;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.aiEvalDataset.create({
          data: {
            name,
            description: input.description ?? source.description ?? undefined,
            inputSchema: (source.inputSchema ??
              DEFAULT_EVAL_INPUT_SCHEMA) as any,
            expectedOutputSchema: (source.expectedOutputSchema ??
              DEFAULT_EVAL_EXPECTED_OUTPUT_SCHEMA) as any,
            metadata: clonedMeta as any,
            createdBy: input.createdBy,
          },
        });
        for (const row of rows) {
          const createdCase = await tx.aiEvalCase.create({
            data: {
              datasetId: created.id,
              externalKey: row.externalKey,
              question: row.question,
              answer: row.answer,
              expect: (row.expect ?? {}) as any,
              tags: (row.tags ?? []) as any,
              expected: (row.expected ?? null) as any,
              expectedAnswer: row.expectedAnswer ?? null,
              requiredFacts: (row.requiredFacts ?? null) as any,
              metadata: (row.metadata ?? null) as any,
              source: row.source ?? 'clone',
            },
          });
          await tx.aiEvalCaseVersion.create({
            data: {
              caseId: createdCase.id,
              version: createdCase.version,
              question: createdCase.question,
              answer: createdCase.answer,
              expect: createdCase.expect as any,
              tags: (createdCase.tags ?? null) as any,
              expected: (createdCase.expected ?? null) as any,
              expectedAnswer: createdCase.expectedAnswer ?? null,
              requiredFacts: (createdCase.requiredFacts ?? null) as any,
              metadata: (createdCase.metadata ?? null) as any,
              validFrom: createdCase.createdAt,
            },
          });
        }
        return {
          ...created,
          metadata: normalizeDatasetMetadata(
            (created as { metadata?: unknown }).metadata,
            created.name,
          ),
          governance: datasetGovernance(created),
          copiedCases: rows.length,
        };
      });
    } catch (error) {
      if (isPrismaUniqueConstraintError(error)) {
        throw new ConflictException(`数据集名称已存在：${name}`);
      }
      throw error;
    }
  }

  /** schema 缺省用默认值；显式传入则必须是合法结构。 */
  private resolveSchema(
    raw: Record<string, unknown> | undefined,
    fallback: EvalObjectSchema,
    label: string,
  ): EvalObjectSchema {
    if (raw === undefined) return fallback;
    const { schema, issues } = validateEvalSchema(raw);
    if (!schema) {
      throw new BadRequestException(
        `${label} 非法：${issues.map((i) => `${i.field}: ${i.reason}`).join('; ')}`,
      );
    }
    return schema;
  }

  /** 读取数据集当前生效的输入 schema；历史数据集无 schema 时按默认解释。 */
  private inputSchemaOf(dataset: { inputSchema?: unknown }): EvalObjectSchema {
    if (!dataset.inputSchema) return DEFAULT_EVAL_INPUT_SCHEMA;
    const { schema } = validateEvalSchema(dataset.inputSchema);
    return schema ?? DEFAULT_EVAL_INPUT_SCHEMA;
  }

  /** 用例写入统一校验；非法时整批拒绝并给出字段级原因。 */
  private assertCasesValid(
    items: Array<{
      question?: string;
      answer?: string;
      expectedAnswer?: string | null;
      requiredFacts?: unknown;
      expect?: unknown;
      expected?: unknown;
      metadata?: unknown;
      tags?: unknown;
    }>,
    schema: EvalObjectSchema,
  ): void {
    const issues: Array<EvalCaseIssue & { index: number }> = [];
    items.forEach((item, index) => {
      for (const issue of validateEvalCase(item, schema)) {
        issues.push({ index, ...issue });
      }
    });
    if (issues.length > 0) {
      throw new BadRequestException({
        message: `用例不符合数据集 schema：${issues
          .slice(0, 20)
          .map((i) => `[${i.index}] ${i.path}: ${i.reason}`)
          .join('; ')}`,
        issues: issues.slice(0, 100).map((i) => ({
          index: i.index,
          field: i.field,
          path: i.path,
          code: i.code,
          reason: i.reason,
        })),
      });
    }
  }

  /** 分页参数统一入口：页大小上限由 spec 固定为 200。 */
  private resolvePage(options: { page?: number; pageSize?: number } = {}) {
    const page = options.page ?? 1;
    const pageSize =
      options.pageSize ?? EVAL_RUN_RESULTS_LIMITS.defaultPageSize;
    if (
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > EVAL_RUN_RESULTS_LIMITS.maxPageSize
    ) {
      throw new BadRequestException(
        `pageSize must be an integer between 1 and ${EVAL_RUN_RESULTS_LIMITS.maxPageSize}`,
      );
    }
    if (!Number.isInteger(page) || page < 1) {
      throw new BadRequestException('page must be an integer >= 1');
    }
    return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
  }

  /**
   * 数据集详情。`cases` 只承载当前页，总数用 `_count.cases`，
   * 避免大用例集把接口拖成全量拉取。
   */
  async getDataset(
    id: string,
    options: {
      page?: number;
      pageSize?: number;
      /** 恢复入口需要看到软删行；默认仍只读在用用例。 */
      includeDeleted?: boolean;
    } = {},
  ) {
    const { page, pageSize, skip, take } = this.resolvePage(options);
    const dataset = await this.prisma.aiEvalDataset.findUnique({
      where: { id },
      include: {
        runs: {
          orderBy: { startedAt: 'desc' },
          take: 20,
        },
        _count: {
          select: { runs: true, cases: { where: { isDeleted: false } } },
        },
      },
    });
    if (!dataset) throw new NotFoundException('Eval dataset not found');

    const cases = await this.prisma.aiEvalCase.findMany({
      where: {
        datasetId: id,
        ...(options.includeDeleted ? {} : { isDeleted: false }),
      },
      orderBy: { createdAt: 'asc' },
      skip,
      take,
    });

    // 含软删行时分页总数必须跟着变，否则翻页数字与列表不一致。
    const casesTotal = options.includeDeleted
      ? await this.prisma.aiEvalCase.count({ where: { datasetId: id } })
      : dataset._count.cases;

    return {
      ...dataset,
      metadata: normalizeDatasetMetadata(
        (dataset as { metadata?: unknown }).metadata,
        dataset.name,
      ),
      governance: datasetGovernance(dataset),
      cases,
      casesTotal,
      page,
      pageSize,
    };
  }

  async addCases(datasetId: string, dto: AddEvalCasesDto) {
    const dataset = await this.prisma.aiEvalDataset.findUnique({
      where: { id: datasetId },
      select: {
        id: true,
        name: true,
        inputSchema: true,
        metadata: true,
        deletedAt: true,
      },
    });
    if (!dataset) throw new NotFoundException('Eval dataset not found');
    this.assertDatasetWritable(dataset, 'add cases');

    // schema 校验先于任何写入：批次中任一条非法，整批不落库。
    this.assertCasesValid(dto.cases, this.inputSchemaOf(dataset));

    const existing = await this.prisma.aiEvalCase.findMany({
      where: { datasetId, isDeleted: false },
      select: { question: true, externalKey: true },
    });
    const datasetKeys = new Set(
      existing.map((row) => normalizeEvalQuestion(row.question)),
    );
    const datasetExternalKeys = new Set(
      existing
        .map((row: { externalKey?: string | null }) => row.externalKey)
        .filter(
          (key): key is string => typeof key === 'string' && key.length > 0,
        ),
    );
    const batchKeys = new Set<string>();
    const batchExternalKeys = new Set<string>();
    const skipped: Array<{
      question: string;
      reason:
        | 'DUPLICATE_IN_DATASET'
        | 'DUPLICATE_IN_BATCH'
        | 'DUPLICATE_EXTERNAL_KEY';
    }> = [];
    const toCreate: Array<
      (typeof dto.cases)[number] & { externalKey: string }
    > = [];
    for (const item of dto.cases) {
      const key = normalizeEvalQuestion(item.question);
      const externalKey = resolveEvalExternalKey(
        item.externalKey,
        item.question,
        'manual',
      );
      if (datasetKeys.has(key)) {
        skipped.push({
          question: item.question,
          reason: 'DUPLICATE_IN_DATASET',
        });
        continue;
      }
      if (batchKeys.has(key)) {
        skipped.push({ question: item.question, reason: 'DUPLICATE_IN_BATCH' });
        continue;
      }
      if (
        datasetExternalKeys.has(externalKey) ||
        batchExternalKeys.has(externalKey)
      ) {
        skipped.push({
          question: item.question,
          reason: 'DUPLICATE_EXTERNAL_KEY',
        });
        continue;
      }
      batchKeys.add(key);
      batchExternalKeys.add(externalKey);
      toCreate.push({ ...item, externalKey });
    }

    if (toCreate.length > 0) {
      await this.prisma.aiEvalCase.createMany({
        data: toCreate.map((item) => ({
          datasetId,
          externalKey: item.externalKey,
          question: item.question,
          answer: item.answer,
          expect: (item.expect ?? {}) as any,
          expected: (item.expected ?? null) as any,
          expectedAnswer: item.expectedAnswer ?? null,
          requiredFacts: (item.requiredFacts ?? null) as any,
          metadata: (item.metadata ?? null) as any,
          sourceFeedbackId: item.sourceFeedbackId ?? null,
          source: item.source ?? null,
          tags: (item.tags ?? []) as any,
        })),
      });
    }
    // createMany 不回传 id；分页后不能再靠「最后一页最后一条」定位新建项，
    // 所以按本次要创建的题干回查，供反馈「加入回归」直接关联。
    // 回查结果同时用来补写不可变的 v1 历史行。
    const createdCases =
      toCreate.length > 0
        ? await this.prisma.aiEvalCase.findMany({
            where: {
              datasetId,
              isDeleted: false,
              question: { in: toCreate.map((item) => item.question) },
            },
            select: {
              id: true,
              question: true,
              answer: true,
              expect: true,
              tags: true,
              expected: true,
              expectedAnswer: true,
              requiredFacts: true,
              metadata: true,
              version: true,
              createdAt: true,
            },
          })
        : [];
    if (createdCases.length > 0) {
      await this.prisma.aiEvalCaseVersion.createMany({
        data: createdCases.map((row) => ({
          caseId: row.id,
          version: row.version,
          question: row.question,
          answer: row.answer,
          expect: row.expect as any,
          tags: (row.tags ?? null) as any,
          expected: (row.expected ?? null) as any,
          expectedAnswer: row.expectedAnswer ?? null,
          requiredFacts: (row.requiredFacts ?? null) as any,
          metadata: (row.metadata ?? null) as any,
          validFrom: row.createdAt,
        })),
      });
    }
    const result = await this.getDataset(datasetId);
    return {
      ...result,
      created: toCreate.length,
      skipped,
      createdCases: createdCases.map((row) => ({
        id: row.id,
        question: row.question,
      })),
    };
  }

  /**
   * 幂等导入：以 `(datasetId, externalKey)` 为稳定标识。
   *
   * - 首导：新建用例 + v1 历史行；
   * - 重导：内容 hash 相同则跳过，内容变化则生成新版本（不覆盖历史行）；
   * - 单条非法：该条记失败原因，其余继续；
   * - 数据集级 advisory lock：两个实例同时导入不会产生重复。
   */
  async importCases(datasetId: string, dto: ImportEvalCasesDto) {
    const dataset = await this.prisma.aiEvalDataset.findUnique({
      where: { id: datasetId },
      select: {
        id: true,
        name: true,
        metadata: true,
        inputSchema: true,
        deletedAt: true,
      },
    });
    if (!dataset) throw new NotFoundException('Eval dataset not found');
    this.assertDatasetWritable(dataset, 'import cases');

    const schema = this.inputSchemaOf(dataset);
    const failed: Array<{
      index: number;
      externalKey: string | null;
      reason: string;
      issues?: Array<{ path: string; code: string; message: string }>;
    }> = [];
    const accepted: Array<{
      index: number;
      row: ImportEvalCaseDto;
      externalKey: string;
    }> = [];
    const skipped: Array<{ externalKey: string; reason: string }> = [];
    for (const entry of this.evaluateImportRows(dto.cases, schema)) {
      if (entry.issues.length > 0) {
        failed.push({
          index: entry.index,
          externalKey: entry.externalKey,
          reason: entry.issues
            .map((i) => `${i.path}: ${i.reason}（${i.code}）`)
            .join('; '),
          issues: entry.issues.map((i) => ({
            path: i.path,
            code: i.code,
            message: i.reason,
          })),
        });
        continue;
      }
      if (!entry.externalKey) {
        failed.push({
          index: entry.index,
          externalKey: null,
          reason: 'externalKey 必填',
        });
        continue;
      }
      if (entry.batchDuplicateExternalKey) {
        skipped.push({
          externalKey: entry.externalKey,
          reason: 'DUPLICATE_IN_BATCH',
        });
        continue;
      }
      accepted.push({
        index: entry.index,
        row: entry.row,
        externalKey: entry.externalKey,
      });
    }

    let created = 0;
    let updated = 0;

    await this.prisma.$transaction(async (tx) => {
      // 同数据集导入串行化：唯一键之外再加一层，避免「先查后写」的竞态。
      await tx.$queryRawUnsafe(
        'SELECT pg_advisory_xact_lock(hashtext($1))::text',
        `eval-import:${datasetId}`,
      );

      for (const { row, externalKey } of accepted) {
        const existing = await tx.aiEvalCase.findUnique({
          where: {
            datasetId_externalKey: { datasetId, externalKey },
          },
        });

        if (existing) {
          if (existing.isDeleted) {
            skipped.push({ externalKey, reason: 'DELETED' });
            continue;
          }
          // 内容变化：沿用编辑语义，生成新版本而不是覆盖当前行。
          const nextVersion = existing.version + 1;
          const now = new Date();
          const merged = {
            question: row.question,
            answer: row.answer ?? existing.answer,
            expect: (row.expect !== undefined
              ? row.expect
              : (existing.expect ?? {})) as any,
            expected: (row.expected !== undefined
              ? row.expected
              : existing.expected) as any,
            expectedAnswer:
              row.expectedAnswer !== undefined
                ? row.expectedAnswer
                : existing.expectedAnswer,
            requiredFacts:
              row.requiredFacts !== undefined
                ? row.requiredFacts
                : existing.requiredFacts,
            metadata: (row.metadata !== undefined
              ? row.metadata
              : existing.metadata) as any,
            tags: (row.tags !== undefined ? row.tags : existing.tags) as any,
          };
          // 用合并后的内容比较：缺省字段沿用旧值，不会误判成“已变更”。
          if (
            this.importContentHash(merged) === this.importContentHash(existing)
          ) {
            skipped.push({ externalKey, reason: 'UNCHANGED' });
            continue;
          }
          await tx.aiEvalCaseVersion.updateMany({
            where: { caseId: existing.id, validTo: null },
            data: { validTo: now },
          });
          await tx.aiEvalCaseVersion.create({
            data: {
              caseId: existing.id,
              version: nextVersion,
              question: merged.question,
              answer: merged.answer,
              expect: merged.expect,
              tags: merged.tags,
              expected: merged.expected,
              expectedAnswer: merged.expectedAnswer ?? null,
              requiredFacts: (merged.requiredFacts ?? null) as any,
              metadata: merged.metadata,
              validFrom: now,
            },
          });
          await tx.aiEvalCase.update({
            where: { id: existing.id },
            data: {
              ...merged,
              requiredFacts: (merged.requiredFacts ?? null) as any,
              version: nextVersion,
              validFrom: now,
              validTo: null,
            },
          });
          updated += 1;
          continue;
        }

        const createdCase = await tx.aiEvalCase.create({
          data: {
            datasetId,
            externalKey,
            question: row.question,
            answer: row.answer ?? '',
            expect: (row.expect ?? {}) as any,
            expected: (row.expected ?? null) as any,
            expectedAnswer: row.expectedAnswer ?? null,
            requiredFacts: (row.requiredFacts ?? null) as any,
            metadata: (row.metadata ?? null) as any,
            tags: (row.tags ?? []) as any,
            source: 'import',
          },
        });
        await tx.aiEvalCaseVersion.create({
          data: {
            caseId: createdCase.id,
            version: createdCase.version,
            question: createdCase.question,
            answer: createdCase.answer,
            expect: createdCase.expect as any,
            tags: (createdCase.tags ?? null) as any,
            expected: (createdCase.expected ?? null) as any,
            expectedAnswer: createdCase.expectedAnswer ?? null,
            requiredFacts: (createdCase.requiredFacts ?? null) as any,
            metadata: (createdCase.metadata ?? null) as any,
            validFrom: createdCase.createdAt,
          },
        });
        created += 1;
      }
    });

    return {
      datasetId,
      total: dto.cases.length,
      created,
      updated,
      skipped,
      failed,
    };
  }

  /** 导入内容指纹：字段顺序无关，只比较业务内容；缺省值与落库默认一致。 */
  private importContentHash(row: {
    question?: string | null;
    answer?: string | null;
    expect?: unknown;
    expected?: unknown;
    expectedAnswer?: string | null;
    requiredFacts?: unknown;
    metadata?: unknown;
    tags?: unknown;
  }): string {
    const canonical = JSON.stringify(
      sortJsonValue({
        question: row.question ?? null,
        // 与 create 分支的默认值保持一致，否则重导会把同一条判成「已变更」。
        answer: row.answer ?? '',
        expect: row.expect ?? {},
        expected: row.expected ?? null,
        expectedAnswer: row.expectedAnswer ?? null,
        requiredFacts: row.requiredFacts ?? null,
        metadata: row.metadata ?? null,
        tags: row.tags ?? [],
      }),
    );
    return createHash('sha256').update(canonical).digest('hex');
  }

  /** 共享导入行评估：外部键解析、schema 结构化校验与批内重复标记。 */
  private evaluateImportRows(
    rows: ImportEvalCaseDto[],
    schema: EvalObjectSchema,
  ): Array<{
    index: number;
    row: ImportEvalCaseDto;
    externalKey: string | null;
    issues: EvalCaseIssue[];
    batchDuplicateExternalKey: boolean;
    batchDuplicateQuestion: boolean;
    normalizedQuestion: string;
  }> {
    const seenKeys = new Set<string>();
    const seenQuestions = new Set<string>();
    const result: Array<{
      index: number;
      row: ImportEvalCaseDto;
      externalKey: string | null;
      issues: EvalCaseIssue[];
      batchDuplicateExternalKey: boolean;
      batchDuplicateQuestion: boolean;
      normalizedQuestion: string;
    }> = [];
    rows.forEach((row, index) => {
      const explicitKey = row.externalKey?.trim() ?? '';
      const externalKey = explicitKey
        ? explicitKey
        : row.question?.trim()
          ? resolveEvalExternalKey(undefined, row.question, 'import')
          : null;
      const issues = validateEvalCase({ ...row }, schema);
      const normalizedQuestion = normalizeEvalQuestion(row.question ?? '');
      const batchDuplicateExternalKey =
        externalKey !== null && seenKeys.has(externalKey);
      const batchDuplicateQuestion =
        normalizedQuestion !== '' && seenQuestions.has(normalizedQuestion);
      if (externalKey) seenKeys.add(externalKey);
      if (normalizedQuestion) seenQuestions.add(normalizedQuestion);
      result.push({
        index,
        row,
        externalKey,
        issues,
        batchDuplicateExternalKey,
        batchDuplicateQuestion,
        normalizedQuestion,
      });
    });
    return result;
  }

  /**
   * 只读预校验：与 import 共用同一行校验/外部键管线，返回错误、重复与
   * 留出集泄露提示以及将新增/更新/跳过数量；不写库、不写审计。
   */
  async precheckImport(
    datasetId: string,
    rows: ImportEvalCaseDto[],
    options: {
      sourceFormat?: string;
      allowHoldoutLeak?: boolean;
    } = {},
  ) {
    const dataset = await this.prisma.aiEvalDataset.findUnique({
      where: { id: datasetId },
      select: {
        id: true,
        name: true,
        metadata: true,
        inputSchema: true,
        deletedAt: true,
      },
    });
    if (!dataset) throw new NotFoundException('Eval dataset not found');
    this.assertDatasetNotDeleted(dataset, '导入用例');
    const schema = this.inputSchemaOf(dataset);
    const entries = this.evaluateImportRows(rows, schema);

    const errors: Array<{
      row: number;
      externalKey: string | null;
      path: string;
      code: string;
      message: string;
    }> = [];
    const warnings: Array<{
      row: number;
      code: string;
      severity: 'warning' | 'blocking';
      message: string;
      externalKey?: string | null;
      datasetId?: string;
      datasetName?: string;
    }> = [];
    const summary = { willCreate: 0, willUpdate: 0, willSkip: 0 };
    let validCount = 0;

    for (const entry of entries) {
      if (entry.issues.length > 0 || !entry.externalKey) {
        if (!entry.externalKey && entry.issues.length === 0) {
          errors.push({
            row: entry.index + 1,
            externalKey: null,
            path: 'externalKey',
            code: 'required',
            message: '必填字段缺失',
          });
        }
        for (const issue of entry.issues) {
          errors.push({
            row: entry.index + 1,
            externalKey: entry.externalKey,
            path: issue.path,
            code: issue.code,
            message: issue.reason,
          });
        }
        continue;
      }
      validCount += 1;
    }

    const validEntries = entries.filter(
      (entry) => entry.issues.length === 0 && entry.externalKey,
    );
    const [existingCases, otherCases, otherDatasets] = await Promise.all([
      this.prisma.aiEvalCase.findMany({
        where: { datasetId },
        select: {
          id: true,
          externalKey: true,
          question: true,
          answer: true,
          expect: true,
          expected: true,
          expectedAnswer: true,
          requiredFacts: true,
          metadata: true,
          tags: true,
          isDeleted: true,
        },
      }),
      this.prisma.aiEvalCase.findMany({
        where: {
          datasetId: { not: datasetId },
          isDeleted: false,
        },
        select: { question: true, datasetId: true },
      }),
      this.prisma.aiEvalDataset.findMany({
        where: { deletedAt: null },
        select: { id: true, name: true, metadata: true },
      }),
    ]);
    const existingByKey = new Map<string, any>();
    const sameDatasetQuestions = new Set<string>();
    for (const row of existingCases as any[]) {
      if (row.externalKey) existingByKey.set(row.externalKey, row);
      if (!row.isDeleted)
        sameDatasetQuestions.add(normalizeEvalQuestion(row.question));
    }
    const otherDatasetById = new Map(
      (otherDatasets as any[]).map((row) => [row.id, row]),
    );
    const otherByQuestion = new Map<
      string,
      Array<{ datasetId: string; name: string; metadata: unknown }>
    >();
    for (const row of otherCases as any[]) {
      const key = normalizeEvalQuestion(row.question ?? '');
      if (!key) continue;
      const ds = otherDatasetById.get(row.datasetId);
      if (!ds) continue;
      const list = otherByQuestion.get(key) ?? [];
      if (!list.some((item) => item.datasetId === ds.id)) {
        list.push({ datasetId: ds.id, name: ds.name, metadata: ds.metadata });
      }
      otherByQuestion.set(key, list);
    }

    for (const entry of validEntries) {
      const externalKey = entry.externalKey as string;
      const rowNum = entry.index + 1;
      if (entry.batchDuplicateExternalKey) {
        warnings.push({
          row: rowNum,
          externalKey,
          code: 'DUPLICATE_EXTERNAL_KEY',
          severity: 'warning',
          message: '同批存在重复 externalKey，该行将被跳过',
        });
        summary.willSkip += 1;
        continue;
      }
      if (entry.batchDuplicateQuestion) {
        warnings.push({
          row: rowNum,
          externalKey,
          code: 'DUPLICATE_IN_BATCH_QUESTION',
          severity: 'warning',
          message: '同一批内题干规范化后重复',
        });
      }
      const existing = existingByKey.get(externalKey);
      if (existing) {
        if (existing.isDeleted) {
          summary.willSkip += 1;
          continue;
        }
        const merged = {
          question: entry.row.question,
          answer: entry.row.answer ?? existing.answer,
          expect:
            entry.row.expect !== undefined
              ? entry.row.expect
              : (existing.expect ?? {}),
          expected:
            entry.row.expected !== undefined
              ? entry.row.expected
              : existing.expected,
          expectedAnswer:
            entry.row.expectedAnswer !== undefined
              ? entry.row.expectedAnswer
              : existing.expectedAnswer,
          requiredFacts:
            entry.row.requiredFacts !== undefined
              ? entry.row.requiredFacts
              : existing.requiredFacts,
          metadata:
            entry.row.metadata !== undefined
              ? entry.row.metadata
              : existing.metadata,
          tags: entry.row.tags !== undefined ? entry.row.tags : existing.tags,
        };
        if (
          this.importContentHash(merged) === this.importContentHash(existing)
        ) {
          summary.willSkip += 1;
        } else {
          summary.willUpdate += 1;
        }
        continue;
      }
      summary.willCreate += 1;
      if (
        entry.normalizedQuestion &&
        sameDatasetQuestions.has(entry.normalizedQuestion)
      ) {
        warnings.push({
          row: rowNum,
          externalKey,
          code: 'DUPLICATE_IN_DATASET_QUESTION',
          severity: 'warning',
          message: '规范化题干与当前数据集已有用例重复',
        });
      }
      const crossMatches = entry.normalizedQuestion
        ? (otherByQuestion.get(entry.normalizedQuestion) ?? [])
        : [];
      for (const match of crossMatches) {
        const governance = datasetGovernance(match);
        const isHoldout = governance.frozen || /holdout/i.test(match.name);
        warnings.push({
          row: rowNum,
          externalKey,
          code: isHoldout ? 'HOLDOUT_LEAK' : 'CROSS_DATASET_DUPLICATE',
          severity:
            isHoldout && !options.allowHoldoutLeak ? 'blocking' : 'warning',
          message: isHoldout
            ? `题干与冻结留出集「${match.name}」重复，可能泄露留出题`
            : `题干与数据集「${match.name}」重复`,
          datasetId: match.datasetId,
          datasetName: match.name,
        });
      }
    }

    return {
      datasetId,
      sourceFormat: options.sourceFormat ?? null,
      total: rows.length,
      validCount,
      errors,
      warnings,
      summary,
    };
  }

  /**
   * 草稿相对激活版本的差异：新增/修改/删除与字段级变化。
   * 只读，不写审计；未发布草稿不影响回归读取的已发布版本。
   */
  async getDatasetDraftDiff(datasetId: string) {
    const dataset = await this.prisma.aiEvalDataset.findUnique({
      where: { id: datasetId },
      select: { id: true, activeVersionId: true },
    });
    if (!dataset) throw new NotFoundException('Eval dataset not found');
    const [pinned, allCases] = await Promise.all([
      dataset.activeVersionId
        ? this.datasetVersions.readPinnedCases(
            datasetId,
            dataset.activeVersionId,
          )
        : Promise.resolve([]),
      this.prisma.aiEvalCase.findMany({
        where: { datasetId },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const activeCases = (allCases as any[]).filter((row) => !row.isDeleted);
    const allById = new Map((allCases as any[]).map((row) => [row.id, row]));
    const { added, modified, removed, unchanged, summary } = diffCaseSets(
      pinned.map((row) => ({
        caseId: row.caseId,
        caseVersion: row.caseVersion,
        externalKey:
          row.externalKey ?? allById.get(row.caseId)?.externalKey ?? null,
        question: row.question,
        answer: row.answer,
        expect: row.expect,
        expected: row.expected,
        expectedAnswer: row.expectedAnswer,
        requiredFacts: row.requiredFacts,
        metadata: row.metadata,
        tags: row.tags,
      })),
      activeCases.map((row) => ({
        caseId: row.id,
        caseVersion: row.version,
        externalKey: row.externalKey ?? null,
        question: row.question,
        answer: row.answer,
        expect: row.expect,
        expected: row.expected,
        expectedAnswer: row.expectedAnswer,
        requiredFacts: row.requiredFacts,
        metadata: row.metadata,
        tags: row.tags,
      })),
    );
    const unpublishedCount = added.length + modified.length + removed.length;
    return {
      datasetId,
      activeVersionId: dataset.activeVersionId ?? null,
      hasUnpublishedChanges: unpublishedCount > 0,
      unpublishedCount,
      added,
      modified,
      removed,
      unchanged,
      summary: {
        added: summary.added,
        modified: summary.modified,
        removed: summary.removed,
        unchanged: summary.unchanged,
      },
    };
  }

  async updateCase(
    datasetId: string,
    caseId: string,
    dto: {
      expectedCaseVersion?: number;
      reason?: string;
      question?: string;
      answer?: string;
      expect?: Record<string, any>;
      expected?: string | Record<string, any>;
      expectedAnswer?: string;
      requiredFacts?: unknown;
      metadata?: Record<string, any>;
      tags?: string[];
    },
  ) {
    const dataset = await this.prisma.aiEvalDataset.findUnique({
      where: { id: datasetId },
      select: {
        name: true,
        inputSchema: true,
        metadata: true,
        deletedAt: true,
      },
    });
    if (!dataset) throw new NotFoundException('Eval dataset not found');
    this.assertDatasetWritable(dataset, 'edit cases');

    await this.prisma.$transaction(async (tx) => {
      // 同一用例的并发编辑串行化：版本号与历史区间在锁内计算。
      await tx.$queryRawUnsafe(
        'SELECT pg_advisory_xact_lock(hashtext($1))::text',
        `eval-case:${caseId}`,
      );
      const existing = await tx.aiEvalCase.findUnique({
        where: { id: caseId },
      });
      if (!existing || existing.datasetId !== datasetId) {
        throw new NotFoundException('Eval case not found');
      }
      if (existing.isDeleted) {
        throw new BadRequestException('用例已删除，请先恢复再编辑');
      }
      // 乐观并发：用例行版本已被别人推进时返回 409，不产生新版本。
      if (
        dto.expectedCaseVersion !== undefined &&
        existing.version !== dto.expectedCaseVersion
      ) {
        throw new ConflictException(
          `用例版本已变化（当前 ${existing.version}，期望 ${dto.expectedCaseVersion}），请刷新后重试`,
        );
      }

      // expect 是唯一判分来源；编辑只覆盖提交的文本字段，
      // confirmAction/forbidExecution/intent 等非文本条件必须保留。
      const mergedExpect =
        dto.expect !== undefined
          ? {
              ...((existing.expect as Record<string, any> | null) ?? {}),
              ...dto.expect,
            }
          : existing.expect;
      const merged = {
        question: dto.question ?? existing.question,
        answer: dto.answer ?? existing.answer,
        expectedAnswer:
          dto.expectedAnswer !== undefined
            ? dto.expectedAnswer
            : existing.expectedAnswer,
        requiredFacts:
          dto.requiredFacts !== undefined
            ? dto.requiredFacts
            : existing.requiredFacts,
        expect: mergedExpect,
        expected: dto.expected !== undefined ? dto.expected : existing.expected,
        metadata: dto.metadata !== undefined ? dto.metadata : existing.metadata,
        tags: dto.tags !== undefined ? dto.tags : existing.tags,
      };
      this.assertCasesValid([merged], this.inputSchemaOf(dataset));

      // 同数据集内规范化题干唯一：改题干时不能与其它在用用例撞车。
      // 冲突在写版本前抛出，保证失败不产生新版本。
      const nextQuestionKey = normalizeEvalQuestion(merged.question);
      if (nextQuestionKey !== normalizeEvalQuestion(existing.question)) {
        const others = await tx.aiEvalCase.findMany({
          where: { datasetId, isDeleted: false, id: { not: caseId } },
          select: { question: true },
        });
        const duplicate = others.find(
          (row: { question: string }) =>
            normalizeEvalQuestion(row.question) === nextQuestionKey,
        );
        if (duplicate) {
          throw new ConflictException(
            `题干与数据集内已有用例重复：${duplicate.question}`,
          );
        }
      }

      const nextVersion = existing.version + 1;
      const now = new Date();
      // 关闭上一历史版本区间，再写一条不可变的新版本快照。
      await tx.aiEvalCaseVersion.updateMany({
        where: { caseId, validTo: null },
        data: { validTo: now },
      });
      await tx.aiEvalCaseVersion.create({
        data: {
          caseId,
          version: nextVersion,
          question: merged.question,
          answer: merged.answer,
          expect: merged.expect as any,
          tags: (merged.tags ?? null) as any,
          expected: (merged.expected ?? null) as any,
          expectedAnswer: merged.expectedAnswer ?? null,
          requiredFacts: (merged.requiredFacts ?? null) as any,
          metadata: (merged.metadata ?? null) as any,
          validFrom: now,
        },
      });
      await tx.aiEvalCase.update({
        where: { id: caseId },
        data: {
          question: merged.question,
          answer: merged.answer,
          expect: merged.expect as any,
          tags: (merged.tags ?? null) as any,
          expected: (merged.expected ?? null) as any,
          expectedAnswer: merged.expectedAnswer ?? null,
          requiredFacts: (merged.requiredFacts ?? null) as any,
          metadata: (merged.metadata ?? null) as any,
          version: nextVersion,
          validFrom: now,
          validTo: null,
        },
      });
      await this.audit.recordTx(tx, {
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_DATASET_UPDATE,
        target: caseId,
        from: existing.version,
        to: nextVersion,
        reason: dto.reason ?? null,
      });
    });
    return this.getDataset(datasetId);
  }

  /**
   * 删除 = 软删：后续运行不再读取，历史运行与历史版本仍可读。
   * 用例不提供硬删入口；被运行引用过的行永远保留。
   */
  async deleteCase(datasetId: string, caseId: string, reason?: string) {
    const existing = await this.prisma.aiEvalCase.findUnique({
      where: { id: caseId },
      select: { id: true, datasetId: true, isDeleted: true, version: true },
    });
    if (!existing || existing.datasetId !== datasetId) {
      throw new NotFoundException('Eval case not found');
    }
    if (existing.isDeleted) return this.getDataset(datasetId);
    const dataset = await this.prisma.aiEvalDataset.findUnique({
      where: { id: datasetId },
      select: { name: true, metadata: true, deletedAt: true },
    });
    this.assertDatasetWritable(dataset, 'delete cases');

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.aiEvalCase.update({
        where: { id: caseId },
        data: { isDeleted: true, deletedAt: now, validTo: now },
      });
      // 关闭当前生效的历史区间；历史版本本身不可变，只是不再“生效”。
      await tx.aiEvalCaseVersion.updateMany({
        where: { caseId, validTo: null },
        data: { validTo: now },
      });
      await this.audit.recordTx(tx, {
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_DATASET_UPDATE,
        target: caseId,
        from: existing.version,
        to: 'deleted',
        reason: reason ?? null,
      });
    });
    return this.getDataset(datasetId);
  }

  /** 恢复软删用例：重开最近一条历史版本区间。 */
  async restoreCase(datasetId: string, caseId: string, reason?: string) {
    const existing = await this.prisma.aiEvalCase.findUnique({
      where: { id: caseId },
      select: { id: true, datasetId: true, isDeleted: true, version: true },
    });
    if (!existing || existing.datasetId !== datasetId) {
      throw new NotFoundException('Eval case not found');
    }
    if (!existing.isDeleted) return this.getDataset(datasetId);
    const dataset = await this.prisma.aiEvalDataset.findUnique({
      where: { id: datasetId },
      select: { name: true, metadata: true, deletedAt: true },
    });
    this.assertDatasetWritable(dataset, 'restore cases');

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.aiEvalCase.update({
        where: { id: caseId },
        data: {
          isDeleted: false,
          deletedAt: null,
          validFrom: now,
          validTo: null,
        },
      });
      // 重开最近一条历史版本：删除时它被一并关闭，恢复要与当前行保持一致。
      const latest = await tx.aiEvalCaseVersion.findFirst({
        where: { caseId },
        orderBy: { version: 'desc' },
        select: { id: true },
      });
      if (latest) {
        await tx.aiEvalCaseVersion.update({
          where: { id: latest.id },
          data: { validTo: null },
        });
      }
      await this.audit.recordTx(tx, {
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_DATASET_UPDATE,
        target: caseId,
        from: 'deleted',
        to: existing.version,
        reason: reason ?? null,
      });
    });
    return this.getDataset(datasetId);
  }

  /** 用例版本历史：按版本倒序分页返回不可变快照。 */
  async listCaseVersions(
    datasetId: string,
    caseId: string,
    options: { page?: number; pageSize?: number } = {},
  ) {
    const existing = await this.prisma.aiEvalCase.findUnique({
      where: { id: caseId },
      select: { id: true, datasetId: true, version: true, isDeleted: true },
    });
    if (!existing || existing.datasetId !== datasetId) {
      throw new NotFoundException('Eval case not found');
    }
    const { page, pageSize, skip, take } = this.resolvePage(options);
    const [versions, total] = await Promise.all([
      this.prisma.aiEvalCaseVersion.findMany({
        where: { caseId },
        orderBy: { version: 'desc' },
        skip,
        take,
      }),
      this.prisma.aiEvalCaseVersion.count({ where: { caseId } }),
    ]);
    return {
      caseId,
      // 当前行版本：UI 用它标出「当前」并判断可恢复/可编辑。
      currentVersion: existing.version,
      isDeleted: existing.isDeleted,
      versions,
      total,
      page,
      pageSize,
    };
  }

  /**
   * 清扫僵死 RUNNING。由 cron 任务（AiEvalRunSweepTask）与 startRun 调用，
   * 读接口不再清扫：GET 不应产生写副作用，也不该因为一次页面打开抢写锁。
   *
   * 存活判定只认 DB 的 heartbeatAt（无心跳的老行回退 startedAt）：
   * - 内部 run（STORED/LIVE）：心跳空闲超 AI_EVAL_RUN_STALE_MS（默认 30 分钟）；
   * - EXTERNAL run：harness 可能跑几小时，阈值 24 小时，且不受内部清扫影响。
   *
   * 为什么不能用 startedAt 判活：长跑会被误杀；为什么不能用进程内时间戳：
   * worker 被杀时内存一起消失，只有 DB 里停住的心跳能说明它死了。
   */
  async sweepStaleRuns(): Promise<void> {
    const now = Date.now();
    const internalCutoff = new Date(now - resolveInternalRunStaleMs());
    await this.prisma.aiEvalRun
      .updateMany({
        where: {
          status: 'RUNNING',
          mode: { not: 'EXTERNAL' },
          OR: [
            { heartbeatAt: { lt: internalCutoff } },
            { heartbeatAt: null, startedAt: { lt: internalCutoff } },
          ],
        },
        data: {
          status: 'FAILED',
          finishedAt: new Date(now),
          summary: {
            error: 'run interrupted: stale RUNNING',
            failureCategory: 'heartbeat',
          },
        },
      })
      .catch((err) =>
        this.logger.warn(
          `[eval] stale run recovery failed: ${err?.message ?? err}`,
        ),
      );
    await this.prisma.aiEvalRun
      .updateMany({
        where: {
          status: 'RUNNING',
          mode: 'EXTERNAL',
          startedAt: { lt: new Date(now - EXTERNAL_RUN_STALE_MS) },
        },
        data: {
          status: 'FAILED',
          finishedAt: new Date(now),
          summary: {
            mode: 'EXTERNAL',
            error: 'run interrupted: stale EXTERNAL run',
            failureCategory: 'heartbeat',
          },
        },
      })
      .catch((err) =>
        this.logger.warn(
          `[eval] stale external run recovery failed: ${err?.message ?? err}`,
        ),
      );
  }

  async startRun(
    datasetId: string,
    createdBy?: string,
    options: StartRunOptions = {},
  ) {
    const dataset = await this.prisma.aiEvalDataset.findUnique({
      where: { id: datasetId },
      include: { cases: { where: { isDeleted: false } } },
    });
    if (!dataset) throw new NotFoundException('Eval dataset not found');
    // harness 物化的数据集只有快照，没有可复用的历史回答/期望；只能走外部写入。
    if (
      typeof dataset.name === 'string' &&
      dataset.name.startsWith(EXTERNAL_DATASET_PREFIX)
    ) {
      throw new BadRequestException(
        'External harness datasets cannot be started from the admin console',
      );
    }
    if (dataset.cases.length === 0) {
      throw new NotFoundException('Eval dataset has no cases');
    }

    const missingExpectation = dataset.cases.filter(
      (item) => !this.hasKeys(this.resolveExpectation(item)),
    );
    if (missingExpectation.length > 0) {
      throw new BadRequestException(
        `${missingExpectation.length} case(s) have no expectation; add expect.mustMention or expected before running`,
      );
    }

    await this.sweepStaleRuns();
    // EXTERNAL run 由 harness 写入，不占用「每数据集仅一个 RUNNING」的名额。
    const running = await this.prisma.aiEvalRun.findFirst({
      where: { datasetId, status: 'RUNNING', mode: { not: 'EXTERNAL' } },
      select: { id: true },
    });
    if (running) {
      throw new BadRequestException(
        'This dataset already has a run in progress',
      );
    }

    const mode: EvalMode = options.mode === 'LIVE' ? 'LIVE' : 'STORED';
    if (mode === 'LIVE' && !resolveLiveEvalUserId()) {
      throw new BadRequestException(
        'LIVE 评测需要执行用户：请在 AI 配置中心设置 eval.liveUserId（或环境变量 AI_EVAL_LIVE_USER_ID）',
      );
    }
    const baselineRunId = await this.resolveBaselineRunId(
      datasetId,
      options.baselineRunId,
    );

    // 预检查之上还有数据库部分唯一索引兜底：两个请求同时读到「无 RUNNING」时，
    // 只有一个能 create 成功，另一个撞 P2002。这里把冲突翻译成 409，
    // 而不是让 500 冒到前端；冲突请求也不再投递 job。
    // 内部运行也钉住数据集版本：发布按内容 hash 幂等（同内容复用旧版本），
    // 历史运行据此还原用例，运维后续改题不会改变旧运行的题面解释。
    const pinnedDatasetVersion = await this.datasetVersions.publish(
      datasetId,
      createdBy,
    );

    // 判官身份在启动时快照：之后改 prompt/换模型，也要能区分旧 run 的口径。
    const judgeSpec = this.judge.spec();
    let run: { id: string };
    try {
      run = await this.prisma.aiEvalRun.create({
        data: {
          datasetId,
          createdBy,
          mode,
          baselineRunId,
          datasetVersionId: pinnedDatasetVersion.version.id,
          judgeSpecVersion: judgeSpec.version,
          judgePromptHash: judgeSpec.promptHash,
          judgeModel: judgeSpec.model,
          judgeVendor: judgeSpec.vendor,
          judgeSampleCount: judgeSpec.sampleCount,
          metricFamily: INTERNAL_METRIC_FAMILY,
        },
      });
    } catch (err) {
      if (isPrismaUniqueConstraintError(err)) {
        const existing = await this.prisma.aiEvalRun.findFirst({
          where: { datasetId, status: 'RUNNING', mode: { not: 'EXTERNAL' } },
          select: { id: true, startedAt: true },
        });
        throw new ConflictException({
          message: 'This dataset already has a run in progress',
          runId: existing?.id ?? null,
        });
      }
      throw err;
    }
    try {
      await this.queue.add(
        AI_EVAL_RUN_JOB,
        { runId: run.id },
        {
          // run id 即 jobId：同一 run 重复投递只会保留一个作业。
          jobId: run.id,
          // executeRun 自己负责失败落库；重试会产生重复判分与重复结果。
          attempts: 1,
          removeOnComplete: 1_000,
          // 失败 job 保留，便于按 run id 排查；run 本身已落 FAILED。
          removeOnFail: false,
        },
      );
    } catch (err: any) {
      // Redis/队列不可用时不能留下一个永久 RUNNING 的 run。
      const error = String(err?.message ?? err).slice(0, 300);
      await this.prisma.aiEvalRun
        .update({
          where: { id: run.id },
          data: {
            status: 'FAILED',
            finishedAt: new Date(),
            summary: {
              mode,
              baselineRunId,
              error: `enqueue failed: ${error}`,
              failureCategory: 'enqueue',
            },
          },
        })
        .catch((updateErr) =>
          this.logger.error(
            `Eval run ${run.id} enqueue failed and FAILED update failed: ${updateErr?.message ?? updateErr}`,
          ),
        );
      throw err;
    }
    return run;
  }

  /** 基线必须是同一评测集、且已完成，避免拿半截运行做对比。 */
  private async assertBaselineRun(
    baselineRunId: string,
    datasetId: string,
  ): Promise<void> {
    const baseline = await this.prisma.aiEvalRun.findUnique({
      where: { id: baselineRunId },
      select: { id: true, datasetId: true, status: true },
    });
    if (!baseline || baseline.datasetId !== datasetId) {
      throw new BadRequestException(
        'baselineRunId must reference a run in the same dataset',
      );
    }
    if (baseline.status !== 'COMPLETED') {
      throw new BadRequestException('baselineRunId must be a completed run');
    }
  }

  /**
   * 未显式指定 baselineRunId 时回退到当前基线。
   * 只认同一个 dataset 的基线：跨数据集（不同 fingerprint）的用例 id 无法对齐，
   * 拿来做对比只会产生假的「新增失败 / 修复」。
   */
  private async findBaselineRunId(datasetId: string): Promise<string | null> {
    const baseline = await this.prisma.aiEvalRun.findFirst({
      where: { isBaseline: true, datasetId },
      orderBy: { finishedAt: 'desc' },
      select: { id: true },
    });
    return baseline?.id ?? null;
  }

  private async resolveBaselineRunId(
    datasetId: string,
    explicit?: string | null,
  ): Promise<string | null> {
    // 显式 null = 「本次不对比」。不能悄悄回退到已登记基线：
    // 用户选了不对比却拿到 delta，会误以为是自己的选择产生的数字。
    if (explicit === null) return null;
    const trimmed = explicit?.trim() || null;
    if (trimmed) {
      await this.assertBaselineRun(trimmed, datasetId);
      return trimmed;
    }
    return this.findBaselineRunId(datasetId);
  }

  private maxJudgeErrorRate(): number {
    const configured = getAiConfig('eval.maxJudgeErrorRate');
    if (typeof configured === 'number') return configured;
    const raw = process.env.EVAL_MAX_JUDGE_ERROR_RATE;
    if (raw == null || raw.trim() === '') {
      return DEFAULT_MAX_JUDGE_ERROR_RATE;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      this.logger.warn(
        `[eval] invalid EVAL_MAX_JUDGE_ERROR_RATE=${raw}; falling back to ${DEFAULT_MAX_JUDGE_ERROR_RATE}`,
      );
      return DEFAULT_MAX_JUDGE_ERROR_RATE;
    }
    return value;
  }

  private minJudgeAgreement(): number {
    const configured = getAiConfig('eval.minJudgeAgreement');
    if (typeof configured === 'number') return configured;
    const raw = process.env.EVAL_MIN_JUDGE_AGREEMENT;
    if (raw == null || raw.trim() === '') {
      return DEFAULT_MIN_JUDGE_AGREEMENT;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      this.logger.warn(
        `[eval] invalid EVAL_MIN_JUDGE_AGREEMENT=${raw}; falling back to ${DEFAULT_MIN_JUDGE_AGREEMENT}`,
      );
      return DEFAULT_MIN_JUDGE_AGREEMENT;
    }
    return value;
  }

  /**
   * 登记基线：只有 COMPLETED、判官失败率达标、版本齐全且指标版本一致时才允许。
   * 事务内用 advisory lock 串行化，保证全局至多一条 isBaseline。
   */
  async promoteRun(id: string, actorId?: string) {
    const run = await this.prisma.aiEvalRun.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        mode: true,
        datasetId: true,
        summary: true,
        codeVersion: true,
        judgeSpecVersion: true,
        metricSpecVersion: true,
        datasetVersionId: true,
        variableMappingVersionId: true,
        datasetSnapshot: true,
        knowledgeSnapshot: true,
        scope: true,
      },
    });
    if (!run) throw new NotFoundException('Eval run not found');
    if (run.status !== 'COMPLETED') {
      throw new BadRequestException(
        `Run is ${run.status}; only COMPLETED runs can be promoted`,
      );
    }
    // 内部 run 的 verdict3 任务成功率与外部 harness 的答案准确率是两族指标，
    // 拿内部 run 当外部基线会让后续 delta 用错口径。
    if (run.mode !== 'EXTERNAL') {
      throw new BadRequestException(
        `Run mode is ${run.mode ?? 'missing'}; only EXTERNAL full-scope runs ` +
          'can be promoted as a baseline',
      );
    }
    // 子集是变更后的诊断结果，语料与用例集都不是全量，不能当基线。
    if (run.scope === 'subset') {
      throw new BadRequestException(
        'Subset runs are diagnostic only and cannot be promoted; ' +
          'run a full-scope regression first',
      );
    }
    // scope 缺失不等于全量：老数据/脏数据没有范围声明时不能默认放行。
    if (run.scope !== 'full') {
      throw new BadRequestException(
        `Run scope is missing (${run.scope ?? 'null'}); only full-scope runs ` +
          'can be promoted',
      );
    }
    const knowledgeSnapshot = (run.knowledgeSnapshot ?? null) as {
      stable?: unknown;
      stableReason?: unknown;
    } | null;
    if (knowledgeSnapshot?.stable !== true) {
      const reason =
        typeof knowledgeSnapshot?.stableReason === 'string'
          ? knowledgeSnapshot.stableReason
          : 'unknown';
      throw new BadRequestException(
        `Knowledge snapshot is not stable (${reason}); results on a changing ` +
          'corpus cannot be used as a baseline',
      );
    }

    const summary = (run.summary ?? {}) as Record<string, any>;
    // 跨指标族的数字分母不同，不能登记到同一基线口径下。
    // 回滚态允许旧族 v4（规范 6）登记，但族与版本必须成对一致。
    const runMetricFamily =
      typeof summary.metricFamily === 'string'
        ? summary.metricFamily
        : 'unknown';
    const knownExternalFamily =
      runMetricFamily === EXTERNAL_METRIC_FAMILY ||
      runMetricFamily === EXTERNAL_METRIC_FAMILY_V5 ||
      runMetricFamily === EXTERNAL_METRIC_FAMILY_V4;
    if (!knownExternalFamily) {
      throw new BadRequestException(
        `metricFamily ${runMetricFamily} differs from current ` +
          `${EXTERNAL_METRIC_FAMILY}; cross-family comparison is not allowed ` +
          'for baseline promotion',
      );
    }
    // 当前 spec 8（v6）与保留的回滚/历史口径 spec 7（v5）、spec 6（v4）允许登记；
    // 族与版本必须成对一致，更旧版本拒绝。
    const allowedSpecVersions = [
      CURRENT_METRIC_SPEC_VERSION,
      '7',
      '6',
    ];
    if (
      !run.metricSpecVersion ||
      !allowedSpecVersions.includes(run.metricSpecVersion)
    ) {
      throw new BadRequestException(
        `metricSpecVersion ${run.metricSpecVersion} != current ` +
          `${CURRENT_METRIC_SPEC_VERSION}; results are not comparable`,
      );
    }
    const expectedFamily = externalMetricFamilyForSpecVersion(
      run.metricSpecVersion,
    );
    if (runMetricFamily !== expectedFamily) {
      throw new BadRequestException(
        `metricFamily ${runMetricFamily} differs from current ` +
          `${expectedFamily} for metricSpecVersion ${run.metricSpecVersion}; ` +
          'cross-family comparison is not allowed for baseline promotion',
      );
    }
    // 判官输入/提示词必须按内置配对表成对出现（design D4/D6）。
    const snapshotObj = (run.datasetSnapshot ?? null) as {
      hash?: unknown;
      contractStatus?: unknown;
      contractVersion?: unknown;
      datasetContractVersion?: unknown;
      judgePromptVersion?: unknown;
      cases?: unknown;
    } | null;
    const expectedPrompt = run.judgeSpecVersion?.trim()
      ? judgePromptVersionForJudgeSpecVersion(run.judgeSpecVersion)
      : null;
    const reportedPrompt =
      typeof summary.judgePromptVersion === 'string'
        ? summary.judgePromptVersion
        : typeof snapshotObj?.judgePromptVersion === 'string'
          ? snapshotObj.judgePromptVersion
          : null;
    if (run.judgeSpecVersion?.trim()) {
      if (!expectedPrompt) {
        throw new BadRequestException(
          `judgeSpecVersion ${run.judgeSpecVersion} is not a known judge ` +
            'input spec; cannot verify judge prompt pairing',
        );
      }
      // 当前契约运行必须使用 v9 / correctness-v5 与 required_facts_v2 数据集。
      if (runMetricFamily === EXTERNAL_METRIC_FAMILY) {
        if (
          run.judgeSpecVersion !== 'v9' ||
          expectedPrompt !== 'correctness-v5'
        ) {
          throw new BadRequestException(
            `judgeSpecVersion ${run.judgeSpecVersion} pairs with ` +
              `${expectedPrompt}; ${EXTERNAL_METRIC_FAMILY} baseline requires ` +
              'v9 paired with correctness-v5',
          );
        }
      }
      if (runMetricFamily === EXTERNAL_METRIC_FAMILY_V5) {
        if (
          run.judgeSpecVersion !== 'v8' ||
          expectedPrompt !== 'correctness-v4'
        ) {
          throw new BadRequestException(
            `judgeSpecVersion ${run.judgeSpecVersion} pairs with ` +
              `${expectedPrompt ?? 'none'}; ${EXTERNAL_METRIC_FAMILY_V5} ` +
              'baseline requires v8 paired with correctness-v4',
          );
        }
      }
      if (reportedPrompt && reportedPrompt !== expectedPrompt) {
        throw new BadRequestException(
          `judgePromptVersion ${reportedPrompt} does not match ` +
            `${expectedPrompt} for judgeSpecVersion ${run.judgeSpecVersion}; ` +
            'judge input/prompt pairing is inconsistent',
        );
      }
    }
    const datasetContractVersion = datasetContractVersionOfSnapshot(
      run.datasetSnapshot,
    );
    if (
      runMetricFamily === EXTERNAL_METRIC_FAMILY &&
      datasetContractVersion !== 'required_facts_v2'
    ) {
      throw new BadRequestException(
        `datasetContractVersion ${datasetContractVersion} is not ` +
          'required_facts_v2; legacy datasets cannot be promoted as ' +
          `${EXTERNAL_METRIC_FAMILY} baseline`,
      );
    }
    // 降级数据产出的运行不能当基线：来源本身可能缺行或过期。
    if (summary.datasetDegraded === true) {
      const reason =
        typeof summary.datasetDegradedReason === 'string'
          ? summary.datasetDegradedReason
          : 'jsonl fallback';
      throw new BadRequestException(
        `Run was produced from a degraded dataset source (${reason}); ` +
          'cannot promote as baseline',
      );
    }
    const judgeErrorRate =
      typeof summary.judgeErrorRate === 'number'
        ? summary.judgeErrorRate
        : null;
    if (judgeErrorRate === null) {
      throw new BadRequestException(
        'Run summary has no judgeErrorRate; cannot verify judge reliability',
      );
    }
    const threshold = this.maxJudgeErrorRate();
    if (!(judgeErrorRate < threshold)) {
      const kinds = Array.isArray(summary.judgeErrorKinds)
        ? summary.judgeErrorKinds
            .map((item: any) => `${item.kind}×${item.count}`)
            .join(', ')
        : '—';
      throw new BadRequestException(
        `judgeErrorRate ${(judgeErrorRate * 100).toFixed(2)}% is not below ` +
          `${(threshold * 100).toFixed(2)}% (${kinds})`,
      );
    }

    const snapshot = (run.datasetSnapshot ?? null) as {
      hash?: unknown;
      contractStatus?: unknown;
    } | null;
    const missing: string[] = [];
    if (!run.codeVersion?.trim()) missing.push('codeVersion');
    if (typeof snapshot?.hash !== 'string' || !snapshot.hash.trim()) {
      missing.push('datasetSnapshot.hash');
    }
    if (!run.judgeSpecVersion?.trim()) missing.push('judgeSpecVersion');
    if (!run.metricSpecVersion?.trim()) missing.push('metricSpecVersion');
    // I2：缺版本钉住字段的运行是历史数据，只读可见，不允许登记基线。
    if (!run.datasetVersionId?.trim()) missing.push('datasetVersionId');
    if (!run.variableMappingVersionId?.trim()) {
      missing.push('variableMappingVersionId');
    }
    if (missing.length > 0) {
      throw new BadRequestException(
        `Cannot promote: missing ${missing.join(', ')}`,
      );
    }
    if (snapshot?.contractStatus === 'exempt') {
      throw new BadRequestException(
        'Dataset contract is exempt (requiredFactsContractExemption); ' +
          'contract-unverified runs cannot be promoted as baseline',
      );
    }
    // 快照必须与数据集当前基线同源：hash 不同说明用例集变了，
    // 两条 run 的数字不能相减，登记后会把「换了题」读成「变好了/变差了」。
    const snapshotHash =
      typeof snapshot?.hash === 'string' ? snapshot.hash : '';
    const currentBaseline = await this.prisma.aiEvalRun.findFirst({
      where: { isBaseline: true, datasetId: run.datasetId },
      orderBy: { finishedAt: 'desc' },
      select: {
        id: true,
        summary: true,
        judgeSpecVersion: true,
        datasetSnapshot: true,
      },
    });
    if (currentBaseline) {
      const baselineSummary = (currentBaseline.summary ?? {}) as Record<
        string,
        any
      >;
      const baselineFamily =
        typeof baselineSummary.metricFamily === 'string'
          ? baselineSummary.metricFamily
          : 'unknown';
      if (baselineFamily !== runMetricFamily) {
        throw new BadRequestException(
          `metricFamily ${runMetricFamily} differs from baseline ` +
            `${baselineFamily}; cross-family comparison is not allowed for ` +
            'baseline promotion',
        );
      }
      if (
        runMetricFamily === EXTERNAL_METRIC_FAMILY ||
        runMetricFamily === EXTERNAL_METRIC_FAMILY_V5
      ) {
        const baselineContractVersion =
          typeof baselineSummary.datasetContractVersion === 'string'
            ? baselineSummary.datasetContractVersion
            : datasetContractVersionOfSnapshot(
                currentBaseline.datasetSnapshot,
              );
        if (datasetContractVersion !== baselineContractVersion) {
          throw new BadRequestException(
            `datasetContractVersion ${datasetContractVersion} differs from ` +
              `baseline ${baselineContractVersion}; the fact contract changed ` +
              'and results are not comparable',
          );
        }
        const baselineSpec =
          typeof currentBaseline.judgeSpecVersion === 'string'
            ? currentBaseline.judgeSpecVersion
            : typeof baselineSummary.judgeSpecVersion === 'string'
              ? baselineSummary.judgeSpecVersion
              : null;
        const baselinePrompt =
          typeof baselineSummary.judgePromptVersion === 'string'
            ? baselineSummary.judgePromptVersion
            : judgePromptVersionForJudgeSpecVersion(baselineSpec);
        if (
          baselinePrompt &&
          reportedPrompt &&
          baselinePrompt !== reportedPrompt
        ) {
          throw new BadRequestException(
            `judgePromptVersion ${reportedPrompt} differs from baseline ` +
              `${baselinePrompt}; judge prompt pairing changed and results ` +
              'are not comparable',
          );
        }
        if (
          baselineSpec &&
          run.judgeSpecVersion &&
          baselineSpec !== run.judgeSpecVersion
        ) {
          throw new BadRequestException(
            `judgeSpecVersion ${run.judgeSpecVersion} differs from baseline ` +
              `${baselineSpec}; judge input spec changed and results are not ` +
              'comparable',
          );
        }
      }
    }
    const currentBaselineHash =
      (currentBaseline?.datasetSnapshot as { hash?: unknown } | null)?.hash ??
      null;
    if (
      currentBaseline &&
      typeof currentBaselineHash === 'string' &&
      currentBaselineHash !== snapshotHash
    ) {
      throw new BadRequestException(
        `datasetSnapshot.hash ${snapshotHash} differs from baseline ` +
          `${currentBaselineHash}; the case set changed and results are not ` +
          'comparable',
      );
    }
    // 参照事实变化即使题目与 hash 暂未变，准确率也不可直接相减。
    const runFactsFingerprint = requiredFactsFingerprintOfSnapshot(
      run.datasetSnapshot,
    );
    const baselineFactsFingerprint = requiredFactsFingerprintOfSnapshot(
      currentBaseline?.datasetSnapshot,
    );
    // requiredFacts 是 v5 口径才引入的参照；回滚态旧族 v4 保持原校验行为。
    if (
      (runMetricFamily === EXTERNAL_METRIC_FAMILY ||
        runMetricFamily === EXTERNAL_METRIC_FAMILY_V5) &&
      currentBaseline &&
      runFactsFingerprint !== baselineFactsFingerprint
    ) {
      throw new BadRequestException(
        `requiredFacts fingerprint ${runFactsFingerprint ?? 'missing'} ` +
          `differs from baseline ${baselineFactsFingerprint ?? 'missing'}; ` +
          'the required facts changed and results are not comparable',
      );
    }
    // 契约 v2 数据集：登记前重新解析一次来源，知识库激活新版本后旧来源
    // 变为过期/错配时拒绝登记，并列出可读的用例/字段原因。
    if (datasetContractVersion === 'required_facts_v2') {
      const rawCases = Array.isArray(snapshotObj?.cases)
        ? (snapshotObj!.cases as Array<Record<string, unknown>>)
        : [];
      const provenanceCases = rawCases.map((item) => {
        const kind = typeof item.kind === 'string' ? item.kind : undefined;
        const expectedDocIds = Array.isArray(item.expectedDocIds)
          ? (item.expectedDocIds as string[])
          : [];
        return {
          id: String(item.caseId ?? ''),
          kind,
          tags: kind ? [kind] : [],
          expected: expectedDocIds,
          expectedDocIds,
          requiredFacts: item.requiredFacts,
        };
      });
      const issues = await collectRequiredFactsPublishIssues(
        provenanceCases,
        this.prisma as any,
      );
      if (issues.length > 0) {
        const readable = issues
          .slice(0, 5)
          .map(
            (issue) =>
              `${issue.caseId}${issue.factId ? `/${issue.factId}` : ''} ` +
              `${issue.code}: ${issue.reason}`,
          )
          .join('; ');
        const suffix =
          issues.length > 5 ? ` (+${issues.length - 5} more)` : '';
        throw new BadRequestException(
          `Dataset sources are stale or invalid (${issues.length} issue(s)): ` +
            `${readable}${suffix}; refresh the dataset sources before promoting`,
        );
      }
    }

    // 最低样本量：小样本的高准确率不可信。
    // 知识类（判官打分）每类要够统计量，规则类（确定性核验）只要求覆盖到。
    const snapshotCases = Array.isArray(
      (run.datasetSnapshot as { cases?: unknown } | null)?.cases,
    )
      ? ((run.datasetSnapshot as { cases: Array<{ kind?: unknown }> }).cases ??
        [])
      : [];
    if (snapshotCases.length < MIN_PROMOTE_TOTAL_SAMPLES) {
      throw new BadRequestException(
        `Run has ${snapshotCases.length} cases; baseline promotion requires ` +
          `at least ${MIN_PROMOTE_TOTAL_SAMPLES}`,
      );
    }
    const countByKind = new Map<string, number>();
    for (const item of snapshotCases) {
      const kind =
        typeof item?.kind === 'string' && item.kind.trim()
          ? item.kind
          : 'unknown';
      countByKind.set(kind, (countByKind.get(kind) ?? 0) + 1);
    }
    for (const [kind, count] of countByKind) {
      if (RULE_CASE_KINDS.has(kind)) {
        if (count < MIN_PROMOTE_SAMPLES_PER_RULE_KIND) {
          throw new BadRequestException(
            `kind "${kind}" has ${count} cases; baseline promotion requires at ` +
              `least ${MIN_PROMOTE_SAMPLES_PER_RULE_KIND} per rule kind`,
          );
        }
        continue;
      }
      if (count < MIN_PROMOTE_SAMPLES_PER_KNOWLEDGE_KIND) {
        throw new BadRequestException(
          `kind "${kind}" has ${count} cases; baseline promotion requires at ` +
            `least ${MIN_PROMOTE_SAMPLES_PER_KNOWLEDGE_KIND} per knowledge kind`,
        );
      }
    }

    const judgeAgreement =
      typeof summary.judgeAgreement === 'number' &&
      Number.isFinite(summary.judgeAgreement)
        ? summary.judgeAgreement
        : null;
    if (judgeAgreement === null) {
      throw new BadRequestException(
        'Run summary has no judgeAgreement; cannot verify judge stability ' +
          '(re-judge with EVAL_JUDGE_REPEATS >= 3 to measure it)',
      );
    }
    const minAgreement = this.minJudgeAgreement();
    if (!(judgeAgreement >= minAgreement)) {
      const measured =
        typeof summary.judgeAgreementMeasured === 'number'
          ? ` (measured on ${summary.judgeAgreementMeasured} cases)`
          : '';
      throw new BadRequestException(
        `judgeAgreement ${(judgeAgreement * 100).toFixed(2)}% is not at least ` +
          `${(minAgreement * 100).toFixed(2)}%${measured}`,
      );
    }

    const promoted = await this.prisma.$transaction(async (tx) => {
      // pg_advisory_xact_lock 返回 void，Prisma 无法反序列化，显式转 text。
      await tx.$queryRawUnsafe(
        'SELECT pg_advisory_xact_lock($1)::text',
        PROMOTE_BASELINE_LOCK_KEY,
      );
      // 锁内重读：另一个请求可能已把同一 run 登记为基线，重复 promote 必须幂等，
      // 不能再清一次旧基线或写第二条审计。
      const locked = await tx.aiEvalRun.findUnique({
        where: { id },
        select: { isBaseline: true },
      });
      if (!locked) throw new NotFoundException('Eval run not found');
      if (locked.isBaseline) return false;
      // 只清同一数据集的旧基线：基线按数据集界定，A 登记不得影响 B。
      await tx.aiEvalRun.updateMany({
        where: { isBaseline: true, datasetId: run.datasetId, id: { not: id } },
        data: { isBaseline: false },
      });
      await tx.aiEvalRun.update({
        where: { id },
        data: { isBaseline: true },
      });
      return true;
    });

    if (promoted) {
      await this.auditSafely({
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_PROMOTE,
        target: id,
        from: currentBaseline?.id ?? null,
        to: id,
        reason: 'baseline',
        actorId,
      });
    }

    return this.getRun(id);
  }

  /**
   * 知识库回归状态：实时比对当前语料与上次全量运行快照。
   * 不缓存，也不订阅发布事件——事件只做通知，状态以本次查询为准。
   */
  async getKbRegressionStatus() {
    const current = await this.corpusFingerprint.getCurrent();
    const [baseline, lastSubsetRun] = await Promise.all([
      this.prisma.aiEvalRun.findFirst({
        where: {
          mode: 'EXTERNAL',
          status: 'COMPLETED',
          scope: 'full',
          knowledgeFingerprint: { not: null },
        },
        orderBy: [{ finishedAt: 'desc' }, { startedAt: 'desc' }],
        select: {
          id: true,
          finishedAt: true,
          knowledgeFingerprint: true,
          knowledgeSnapshot: true,
          datasetSnapshot: true,
        },
      }),
      this.prisma.aiEvalRun.findFirst({
        where: { mode: 'EXTERNAL', status: 'COMPLETED', scope: 'subset' },
        orderBy: [{ finishedAt: 'desc' }, { startedAt: 'desc' }],
        select: {
          id: true,
          finishedAt: true,
          knowledgeFingerprint: true,
          knowledgeSnapshot: true,
          summary: true,
        },
      }),
    ]);
    return computeKbRegressionStatus({ current, baseline, lastSubsetRun });
  }

  /**
   * 当前发布门禁模式。
   *
   * SystemConfig 缺失、值非法或读库失败一律回落 `advisory` 并 WARN——
   * 部署侧宁可不阻断，也不能因为读不到配置把发布卡死。
   */
  async getReleaseGateMode(): Promise<{
    mode: ReleaseGateMode;
    source: 'db' | 'default';
    raw: string | null;
  }> {
    // 配置中心有运营覆盖时以它为准（highRisk TTL 5s，写入后多实例收敛）；
    // 未覆盖时继续读历史 SystemConfig，保持已有部署行为不变。
    const entry = getAiConfigEntry('eval.releaseGateMode');
    if (entry?.source === 'db') {
      const mode = parseReleaseGateMode(entry.value);
      if (mode) {
        return { mode, source: 'db', raw: null };
      }
      this.logger.warn(
        `[release-gate] config center value="${String(entry.value)}" invalid, using advisory`,
      );
      return {
        mode: DEFAULT_RELEASE_GATE_MODE,
        source: 'default',
        raw: null,
      };
    }
    try {
      const row = await this.prisma.systemConfig.findUnique({
        where: { key: RELEASE_GATE_MODE_CONFIG_KEY },
        select: { value: true },
      });
      if (!row) {
        this.logger.warn(
          `[release-gate] ${RELEASE_GATE_MODE_CONFIG_KEY} missing, using advisory`,
        );
        return {
          mode: DEFAULT_RELEASE_GATE_MODE,
          source: 'default',
          raw: null,
        };
      }
      const mode = parseReleaseGateMode(row.value);
      if (!mode) {
        this.logger.warn(
          `[release-gate] ${RELEASE_GATE_MODE_CONFIG_KEY} invalid value="${row.value}", using advisory`,
        );
        return {
          mode: DEFAULT_RELEASE_GATE_MODE,
          source: 'default',
          raw: row.value,
        };
      }
      return { mode, source: 'db', raw: row.value };
    } catch (err: any) {
      this.logger.warn(
        `[release-gate] read ${RELEASE_GATE_MODE_CONFIG_KEY} failed, using advisory: ${err?.message ?? err}`,
      );
      return {
        mode: DEFAULT_RELEASE_GATE_MODE,
        source: 'default',
        raw: null,
      };
    }
  }

  /**
   * 写入发布门禁模式。提交后写审计（from/to），写失败不影响已经落库的开关。
   * 值未变化时不写审计，避免按钮连点产生噪声。
   */
  async setReleaseGateMode(
    mode: ReleaseGateMode,
    actorId?: string | null,
    ip?: string,
  ) {
    const entry = getAiConfigEntry('eval.releaseGateMode');
    if (entry?.source === 'db') {
      // 配置中心已有覆盖时，SystemConfig 被其遮蔽；继续写这里会变成静默无效。
      throw new BadRequestException(
        '发布门禁模式已在配置中心覆盖，请到「AI 配置中心」修改 eval.releaseGateMode',
      );
    }
    const current = await this.getReleaseGateMode();
    await this.prisma.systemConfig.upsert({
      where: { key: RELEASE_GATE_MODE_CONFIG_KEY },
      create: { key: RELEASE_GATE_MODE_CONFIG_KEY, value: mode },
      update: { value: mode },
    });

    if (current.mode !== mode) {
      await this.auditSafely({
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_SET_RELEASE_GATE_MODE,
        target: RELEASE_GATE_MODE_CONFIG_KEY,
        from: current.mode,
        to: mode,
        reason: 'release-gate-mode',
        actorId,
        ip,
      });
    }

    return { mode, previousMode: current.mode };
  }

  /**
   * 发布证据：逐项校验并返回可读原因。
   * 与 promote 共用同一批评测规则；部署 job 只读这里的结果。
   */
  async getRunEvidence(id: string, role: string | null = null) {
    const run = await this.prisma.aiEvalRun.findUnique({
      where: { id },
      include: { results: { select: { judgeErrorKind: true } } },
    });
    if (!run) throw new NotFoundException('Eval run not found');
    const current = await this.corpusFingerprint.getCurrent();

    const env = resolveReleaseEnv();
    const currentCodeSha = resolveReleaseCodeSha();
    let manifest: ReleaseManifestView | null = null;
    let currentPromptVer: string | null = null;
    let error: string | null = null;
    try {
      manifest = await this.releaseManifest.find(env, currentCodeSha);
      currentPromptVer = await this.releaseManifest.currentPromptVersion();
    } catch (err: any) {
      error = err?.message ?? String(err);
    }

    // 回滚到没有清单的旧发布：允许放行，但发布记录必须显式标记。
    // 只有能写发布记录的角色触发；VIEWER 只读不写。
    if (
      !manifest &&
      !error &&
      (role === Role.ADMIN || role === Role.SUPER_ADMIN)
    ) {
      try {
        manifest = await this.releaseManifest.markMissing(
          env,
          currentCodeSha,
          run.id,
        );
      } catch (err: any) {
        this.logger.warn(
          `[release-manifest] mark missing failed for ${env}/${currentCodeSha}: ${err?.message ?? err}`,
        );
      }
    }

    // 应用侧发布开关：CI 判定前读取这里，缺失/非法时已经是 advisory。
    const releaseGateMode = (await this.getReleaseGateMode()).mode;

    return evaluateRunEvidence({
      run,
      results: run.results,
      currentFingerprint: current.fingerprint,
      releaseGateMode,
      config: {
        maxJudgeErrorRate: this.maxJudgeErrorRate(),
        minJudgeAgreement: this.minJudgeAgreement(),
        maxHarnessFailureRate: maxHarnessFailureRate(),
        currentMetricSpecVersion: CURRENT_METRIC_SPEC_VERSION,
      },
      release: {
        env,
        manifest,
        error,
        currentCodeSha,
        currentKbVer: current.fingerprint,
        currentPromptVer,
        currentIndexVer: computeIndexVersion(current.docs),
      },
    });
  }

  /**
   * 读取一次运行。`results` 仍是数组，但只承载当前页；
   * 总数走 `resultsTotal`，避免大运行一次拉全量拖垮接口。
   * RUNNING 倒序，让轮询的第一页始终是最新结果。
   */
  async getRun(id: string, options: { page?: number; pageSize?: number } = {}) {
    const { page, pageSize, skip, take } = this.resolvePage(options);

    const run = await this.prisma.aiEvalRun.findUnique({
      where: { id },
      include: {
        datasetVersion: {
          select: {
            id: true,
            version: true,
            contentHash: true,
            datasetId: true,
            dataset: { select: { name: true } },
          },
        },
        variableMappingVersion: {
          select: {
            id: true,
            version: true,
            mappingHash: true,
            mappingRef: { select: { key: true, name: true } },
          },
        },
      },
    });
    if (!run) throw new NotFoundException('Eval run not found');

    const where = { runId: id };
    const [resultsTotal, results] = await Promise.all([
      this.prisma.aiEvalResult.count({ where }),
      this.prisma.aiEvalResult.findMany({
        where,
        include: { case: true },
        orderBy: { createdAt: run.status === 'RUNNING' ? 'desc' : 'asc' },
        skip,
        take,
      }),
    ]);

    const pinnedVersions = await this.buildPinnedVersions(id, run);
    return { ...run, results, resultsTotal, page, pageSize, pinnedVersions };
  }

  /**
   * 运行钉住的配置快照：数据集版本、变量映射版本，以及本次运行
   * 实际出过分数的判官版本。历史运行缺版本列时返回 null，不推断当前激活版本。
   */
  private async buildPinnedVersions(
    runId: string,
    run: {
      judgeSpecVersion?: string | null;
      judgeModel?: string | null;
      judgeVendor?: string | null;
      datasetVersion?: {
        id: string;
        version: number;
        contentHash: string;
        datasetId: string;
        dataset?: { name: string } | null;
      } | null;
      variableMappingVersion?: {
        id: string;
        version: number;
        mappingHash: string;
        mappingRef?: { key: string; name: string } | null;
      } | null;
    },
  ) {
    const scores = await this.prisma.evalScore.findMany({
      where: { runId },
      select: { evaluatorVersionId: true, scoreType: true },
      distinct: ['evaluatorVersionId'],
    });
    // DB 侧已 distinct，这里再兜一次，避免驱动差异导致重复行。
    const versionIds = [
      ...new Set(scores.map((score) => score.evaluatorVersionId)),
    ];
    const versions =
      versionIds.length > 0
        ? await this.prisma.evalEvaluatorVersion.findMany({
            where: { id: { in: versionIds } },
            select: {
              id: true,
              version: true,
              model: true,
              vendor: true,
              evaluator: { select: { key: true, name: true } },
            },
          })
        : [];
    const byId = new Map(versions.map((version) => [version.id, version]));
    const scoreTypeById = new Map(
      scores.map((score) => [score.evaluatorVersionId, score.scoreType]),
    );

    return {
      // 任务判官（内部运行 / EXTERNAL 提交）自带 spec 版本与模型，随 run 行留存；
      // 旧的内部运行没有 datasetVersion 时，这一项仍能回答「用的哪版判官」。
      taskJudge: run.judgeSpecVersion
        ? {
            specVersion: run.judgeSpecVersion,
            model: run.judgeModel ?? null,
            vendor: run.judgeVendor ?? null,
          }
        : null,
      datasetVersion: run.datasetVersion
        ? {
            id: run.datasetVersion.id,
            version: run.datasetVersion.version,
            contentHash: run.datasetVersion.contentHash,
            datasetId: run.datasetVersion.datasetId,
            datasetName: run.datasetVersion.dataset?.name ?? null,
          }
        : null,
      variableMappingVersion: run.variableMappingVersion
        ? {
            id: run.variableMappingVersion.id,
            version: run.variableMappingVersion.version,
            mappingHash: run.variableMappingVersion.mappingHash,
            key: run.variableMappingVersion.mappingRef?.key ?? null,
            name: run.variableMappingVersion.mappingRef?.name ?? null,
          }
        : null,
      evaluators: versionIds.map((versionId) => {
        const version = byId.get(versionId);
        return {
          evaluatorVersionId: versionId,
          evaluatorKey: version?.evaluator.key ?? null,
          evaluatorName: version?.evaluator.name ?? null,
          version: version?.version ?? null,
          model: version?.model ?? null,
          vendor: version?.vendor ?? null,
          scoreType: scoreTypeById.get(versionId) ?? null,
        };
      }),
    };
  }

  /**
   * 单用例跨运行的判定时间线（按运行时间升序）。
   * 只返回该用例所在数据集的运行，避免跨数据集读别人的用例。
   */
  async getCaseHistory(runId: string, caseId: string) {
    const run = await this.prisma.aiEvalRun.findUnique({
      where: { id: runId },
      select: {
        id: true,
        datasetId: true,
        mode: true,
        status: true,
        scope: true,
        judgeSpecVersion: true,
        datasetSnapshot: true,
        startedAt: true,
        summary: true,
      },
    });
    if (!run) throw new NotFoundException('Eval run not found');

    const evalCase = await this.prisma.aiEvalCase.findUnique({
      where: { id: caseId },
      select: {
        id: true,
        datasetId: true,
        question: true,
        tags: true,
        sourceFeedbackId: true,
      },
    });
    if (!evalCase || evalCase.datasetId !== run.datasetId) {
      throw new NotFoundException('Case not found in this run dataset');
    }

    const runs = await this.prisma.aiEvalRun.findMany({
      where: {
        datasetId: run.datasetId,
        results: { some: { caseId } },
        // 运行中/失败的过程快照会让翻转线失真，查询层先排除。
        status: { notIn: ['RUNNING', 'FAILED'] },
      },
      select: {
        id: true,
        status: true,
        mode: true,
        startedAt: true,
        scope: true,
        isBaseline: true,
        judgeSpecVersion: true,
        datasetSnapshot: true,
        summary: true,
        results: {
          where: { caseId },
          select: {
            verdict: true,
            answerVerdict: true,
            judgeErrorKind: true,
            score: true,
            answerScore: true,
          },
        },
      },
      orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
    });

    const referenceMeta = this.runMetaOf(run, this.metricFamilyOf(run));
    const timeline = runs
      .filter((item) => item.status !== 'RUNNING' && item.status !== 'FAILED')
      .map((item) => {
        const result = item.results[0] ?? null;
        const reasons = this.incomparabilityReasons(
          referenceMeta,
          this.runMetaOf(item, this.metricFamilyOf(item)),
        );
        return {
          runId: item.id,
          status: item.status,
          mode: item.mode,
          scope: item.scope,
          isBaseline: item.isBaseline,
          startedAt: item.startedAt,
          verdict: result?.verdict ?? null,
          answerVerdict: result?.answerVerdict ?? null,
          judgeErrorKind: result?.judgeErrorKind ?? null,
          score: result?.score ?? null,
          answerScore: result?.answerScore ?? null,
          outcome: this.outcomeOfResult(result, this.metricFamilyOf(item)),
          // 每个时间点独立标注：不同快照的点不能连成同一条翻转线。
          comparability: {
            comparable: reasons.length === 0,
            reasons,
          },
        };
      });

    return {
      caseId: evalCase.id,
      datasetId: run.datasetId,
      case: {
        id: evalCase.id,
        question: evalCase.question,
        tags: evalCase.tags,
        sourceFeedbackId: evalCase.sourceFeedbackId,
      },
      timeline,
    };
  }

  /**
   * 两次运行的描述性差异（新增失败 / 修复 / 回退 / 仍失败）。
   *
   * 只做集合运算，不声称显著：显著性由 `compare.py` 的配对检验负责。
   * 判官未判出结论或基线缺该用例时不计入任何一类，只体现在 comparability 里。
   */
  async getRunDiff(runId: string, options: { baselineRunId?: string } = {}) {
    const run = await this.prisma.aiEvalRun.findUnique({
      where: { id: runId },
      select: {
        id: true,
        datasetId: true,
        baselineRunId: true,
        mode: true,
        status: true,
        scope: true,
        judgeSpecVersion: true,
        datasetSnapshot: true,
        startedAt: true,
        summary: true,
        results: {
          select: {
            caseId: true,
            verdict: true,
            answerVerdict: true,
            judgeErrorKind: true,
            actualAnswer: true,
            judgeInputHash: true,
            case: { select: { question: true } },
          },
        },
      },
    });
    if (!run) throw new NotFoundException('Eval run not found');

    const baselineRunId = options.baselineRunId ?? run.baselineRunId;
    if (!baselineRunId) {
      throw new BadRequestException(
        'Run has no baseline; pass baselineRunId explicitly',
      );
    }
    if (baselineRunId === runId) {
      throw new BadRequestException(
        'baselineRunId must differ from the run being compared',
      );
    }

    const baseline = await this.prisma.aiEvalRun.findUnique({
      where: { id: baselineRunId },
      select: {
        id: true,
        datasetId: true,
        mode: true,
        status: true,
        scope: true,
        judgeSpecVersion: true,
        datasetSnapshot: true,
        summary: true,
        startedAt: true,
        results: {
          select: {
            caseId: true,
            verdict: true,
            answerVerdict: true,
            judgeErrorKind: true,
            actualAnswer: true,
            judgeInputHash: true,
          },
        },
      },
    });
    if (!baseline) throw new NotFoundException('Baseline run not found');
    if (baseline.datasetId !== run.datasetId) {
      throw new BadRequestException(
        'Diff requires both runs to belong to the same dataset',
      );
    }

    const currentFamily = this.metricFamilyOf(run);
    const baselineFamily = this.metricFamilyOf(baseline);
    const currentMeta = this.runMetaOf(run, currentFamily);
    const baselineMeta = this.runMetaOf(baseline, baselineFamily);
    const incomparableReasons = this.incomparabilityReasons(
      currentMeta,
      baselineMeta,
    );
    const warnings = this.traceabilityWarnings(currentMeta, baselineMeta);

    if (incomparableReasons.length > 0) {
      // 历史页面不应因为不可比直接打不开：只给原因，不给任何差异数字。
      return {
        runId: run.id,
        baselineRunId: baseline.id,
        metricFamily: currentFamily,
        runs: { current: currentMeta, baseline: baselineMeta },
        comparable: false,
        incomparableReasons,
        warnings,
        comparability: { compared: 0, undecided: 0, missingBaseline: 0 },
        drift: null,
        counts: null,
        classes: null,
        note: '两次运行不可比，未计算差异；可比性原因见 incomparableReasons。',
      };
    }

    const baselineByCase = new Map<
      string,
      {
        outcome: CaseOutcome;
        verdict: string | null;
        actualAnswer: string | null;
        judgeInputHash: string | null;
      }
    >();
    for (const item of baseline.results) {
      baselineByCase.set(item.caseId, {
        outcome: this.outcomeOfResult(item, baselineFamily),
        verdict: this.rawVerdictOf(item, baselineFamily),
        actualAnswer: item.actualAnswer ?? null,
        judgeInputHash: item.judgeInputHash ?? null,
      });
    }

    // 只有「基线通过 → 当前失败」需要回看更早历史，用来区分新增失败与回退。
    const suspectCaseIds = run.results
      .filter((item) => this.outcomeOfResult(item, currentFamily) === 'fail')
      .map((item) => item.caseId)
      .filter((caseId) => baselineByCase.get(caseId)?.outcome === 'pass');
    const earlierFailures = await this.loadEarlierFailures(
      run.datasetId,
      baseline.startedAt,
      suspectCaseIds,
      baselineFamily,
    );

    const classes: Record<CaseDiffClass, CaseDiffItem[]> = {
      newFailure: [],
      fixed: [],
      regressed: [],
      stillFailing: [],
    };

    let compared = 0;
    let undecided = 0;
    let missingBaseline = 0;
    // 抖动统计：只在两次都拿到布尔结论的用例上算翻转率。
    let flips = 0;
    let improved = 0;
    let worsened = 0;
    let allFlipsSameInput = true;
    const rawVerdictChanges: Array<{
      caseId: string;
      baselineVerdict: string | null;
      currentVerdict: string | null;
    }> = [];
    // 判官版本缺一边时无法确认「同版本」，不再归因于判官非确定性。
    const versionsComparable =
      !currentMeta.judgeSpecVersion ||
      !baselineMeta.judgeSpecVersion ||
      currentMeta.judgeSpecVersion === baselineMeta.judgeSpecVersion;

    for (const item of run.results) {
      const currentOutcome = this.outcomeOfResult(item, currentFamily);
      const previous = baselineByCase.get(item.caseId);
      if (!previous) {
        missingBaseline += 1;
        continue;
      }
      if (currentOutcome === 'undecided' || previous.outcome === 'undecided') {
        undecided += 1;
        continue;
      }
      const klass = classifyCaseDiff({
        baseline: previous.outcome,
        current: currentOutcome,
        hadEarlierFailure: earlierFailures.has(item.caseId),
      });
      if (!klass) continue;
      compared += 1;
      const currentRaw = this.rawVerdictOf(item, currentFamily);
      classes[klass].push({
        caseId: item.caseId,
        question: item.case.question,
        baselineVerdict: previous.verdict,
        currentVerdict: currentRaw,
      });

      if (currentOutcome !== previous.outcome) {
        flips += 1;
        if (currentOutcome === 'pass') improved += 1;
        else worsened += 1;
        const sameAnswer =
          (item.actualAnswer ?? null) === previous.actualAnswer;
        const hashComparable = Boolean(
          item.judgeInputHash && previous.judgeInputHash,
        );
        const sameHash =
          !hashComparable || item.judgeInputHash === previous.judgeInputHash;
        if (!(sameAnswer && sameHash && versionsComparable)) {
          allFlipsSameInput = false;
        }
      } else if (currentRaw !== previous.verdict) {
        // 同结论、判官原始档位变化：单列，不与翻转混算。
        rawVerdictChanges.push({
          caseId: item.caseId,
          baselineVerdict: previous.verdict,
          currentVerdict: currentRaw,
        });
      }
    }

    return {
      runId: run.id,
      baselineRunId: baseline.id,
      metricFamily: currentFamily,
      runs: { current: currentMeta, baseline: baselineMeta },
      comparable: true,
      incomparableReasons: [],
      warnings,
      comparability: { compared, undecided, missingBaseline },
      drift: {
        sample: compared,
        flips,
        flipRate: compared > 0 ? Number((flips / compared).toFixed(4)) : null,
        direction: { improved, worsened },
        rawVerdictChanges,
        lowSample: compared < DRIFT_LOW_SAMPLE_THRESHOLD,
        sameInput: flips > 0 ? allFlipsSameInput : true,
        judgeNondeterminismLikely: flips > 0 && allFlipsSameInput,
      },
      counts: {
        newFailure: classes.newFailure.length,
        fixed: classes.fixed.length,
        regressed: classes.regressed.length,
        stillFailing: classes.stillFailing.length,
      },
      classes,
      note: '描述性分类，不构成统计显著性结论；显著性由 compare.py 配对检验给出。',
    };
  }

  /**
   * 判官校准：把同一运行里的人工标注与判官结论逐条对齐。
   *
   * 只用于评估判官口径，不进入任何指标或发布证据。样本不足 20 条时
   * 结构上就不带 agreementRate 字段——消费方拿不到一个会被误读的百分比。
   * 预标注、判官失败、unsafe/abstain 这类不在同一维度上的标注只计入 excluded。
   */
  async getRunCalibration(runId: string): Promise<RunCalibration> {
    const run = await this.prisma.aiEvalRun.findUnique({
      where: { id: runId },
      select: {
        id: true,
        datasetId: true,
        mode: true,
        summary: true,
        results: {
          select: {
            caseId: true,
            verdict: true,
            answerVerdict: true,
            judgeErrorKind: true,
            reason: true,
            case: { select: { question: true } },
          },
        },
      },
    });
    if (!run) throw new NotFoundException('Eval run not found');

    const family = this.metricFamilyOf(run);
    const annotations = await this.prisma.aiEvalAnnotation.findMany({
      where: { runId, turn: 0, source: 'human' },
      orderBy: [{ caseId: 'asc' }, { labelerId: 'asc' }],
      select: {
        caseId: true,
        labelerId: true,
        source: true,
        correctness: true,
        comment: true,
        updatedAt: true,
      },
    });

    const base = {
      scope: 'run' as const,
      runId: run.id,
      datasetId: run.datasetId,
      metricFamily: family,
      threshold: CALIBRATION_MIN_SAMPLE,
    };

    const resultByCase = new Map(
      run.results.map((item) => [item.caseId, item]),
    );
    const pairs: CalibrationPair[] = [];
    let excluded = 0;
    let unavailable = 0;

    // 同一用例多人标注时只保留最新一条人工真值，不按标注条数重复计入。
    const annotationByCase = new Map<string, (typeof annotations)[number]>();
    for (const annotation of annotations) {
      if (
        annotation.source !== 'human' ||
        annotation.labelerId === PRELABEL_LABELER
      ) {
        excluded += 1;
        continue;
      }
      const correctness = annotation.correctness ?? '';
      // 人工侧没有可用标签（含空值、非枚举值）：不进入校准。
      if (!HUMAN_CORRECTNESS_VALUES.has(correctness)) {
        excluded += 1;
        continue;
      }
      // 会话标注没有 caseId，不参与运行口径校准。
      if (!annotation.caseId) {
        excluded += 1;
        continue;
      }
      const current = annotationByCase.get(annotation.caseId);
      if (!current || isLaterHumanAnnotation(annotation, current)) {
        annotationByCase.set(annotation.caseId, annotation);
      }
    }

    for (const annotation of annotationByCase.values()) {
      const caseId = annotation.caseId as string;
      const correctness = annotation.correctness ?? '';
      const result = resultByCase.get(caseId);
      // 内部运行读 verdict，外部运行读 answerVerdict；判官失败或缺失都不可用。
      const outcome = this.outcomeOfResult(result ?? null, family);
      const judgeVerdict = this.rawVerdictOf(result ?? {}, family);
      if (outcome === 'undecided' || !judgeVerdict) {
        unavailable += 1;
        continue;
      }

      pairs.push({
        caseId,
        conversationId: null,
        question: result?.case.question ?? null,
        judgeVerdict,
        humanCorrectness: correctness,
        judgePass: outcome === 'pass',
        humanPass: correctness === 'solved',
        judgeReason: result?.reason ?? null,
        humanComment: annotation.comment ?? '',
        labelerId: annotation.labelerId,
      });
    }

    return {
      ...base,
      ...this.summarizeCalibration(pairs, { excluded, unavailable }),
    };
  }

  /**
   * 样本级校准：在同一校准样本上配对判官结论与最新人工标注。
   *
   * 样本身份由 `sourceConversationId + sourceTurn` 决定；人工标签在查询时
   * 取最新一条，样本内容保持提升时快照。只读一条运行（指定 runId 或最近
   * 一条 COMPLETED STORED），不跨运行、跨指标族合并。未提升的标注与
   * 缺少判分结果的样本分别计入 `unlinked` / `unmatched`，并写进 note。
   */
  async getSampleCalibration(
    options: { runId?: string } = {},
  ): Promise<SampleCalibration> {
    const empty = (note: string): SampleCalibration => ({
      scope: 'sample',
      status: 'noDataset',
      threshold: CALIBRATION_MIN_SAMPLE,
      datasetId: null,
      runId: null,
      datasetVersionId: null,
      judgeSpecVersion: null,
      judgePromptHash: null,
      judgeModel: null,
      metricFamily: null,
      n: 0,
      excluded: 0,
      unavailable: 0,
      unlinked: 0,
      unmatched: 0,
      humanPassRate: null,
      judgePassRate: null,
      disagreements: [],
      note,
    });

    try {
      const dataset = await this.prisma.aiEvalDataset.findUnique({
        where: { name: CALIBRATION_DATASET_NAME },
        select: { id: true },
      });
      if (!dataset) {
        return empty(
          '尚未创建校准样本：请先在人工标注页把一轮历史会话提升为样本。',
        );
      }

      const runSelect = {
        id: true,
        datasetId: true,
        status: true,
        mode: true,
        datasetVersionId: true,
        judgeSpecVersion: true,
        judgePromptHash: true,
        judgeModel: true,
        summary: true,
        results: {
          select: {
            caseId: true,
            verdict: true,
            answerVerdict: true,
            judgeErrorKind: true,
            reason: true,
            case: {
              select: {
                question: true,
                sourceConversationId: true,
                sourceTurn: true,
              },
            },
          },
        },
      } as const;

      const run = options.runId
        ? await this.prisma.aiEvalRun.findUnique({
            where: { id: options.runId },
            select: runSelect,
          })
        : await this.prisma.aiEvalRun.findFirst({
            where: {
              datasetId: dataset.id,
              status: 'COMPLETED',
              mode: 'STORED',
            },
            orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
            select: runSelect,
          });

      if (options.runId && !run) {
        throw new NotFoundException('Eval run not found');
      }
      if (
        options.runId &&
        run &&
        (run.datasetId !== dataset.id || run.mode !== 'STORED')
      ) {
        throw new BadRequestException('该运行不是校准数据集的 STORED 判分运行');
      }
      if (options.runId && run && run.status !== 'COMPLETED') {
        throw new BadRequestException('校准判分尚未完成，请等待运行结束');
      }

      if (!run) {
        return {
          ...empty(
            '尚无已完成的校准判分：请先提升样本，再显式运行一次 STORED 判分。',
          ),
          status: 'noRun',
          datasetId: dataset.id,
        };
      }

      const family = this.metricFamilyOf(run);
      const promotedCases = await this.prisma.aiEvalCase.findMany({
        where: {
          datasetId: dataset.id,
          isDeleted: false,
          sourceConversationId: { not: null },
          sourceTurn: { not: null },
        },
        select: { sourceConversationId: true, sourceTurn: true },
      });
      const promotedKeys = new Set(
        promotedCases
          .filter(
            (item) =>
              item.sourceConversationId !== null && item.sourceTurn !== null,
          )
          .map((item) => `${item.sourceConversationId}#${item.sourceTurn}`),
      );

      const resultByKey = new Map<string, (typeof run.results)[number]>();
      for (const result of run.results) {
        const conversationId = result.case.sourceConversationId;
        const turn = result.case.sourceTurn;
        if (!conversationId || turn === null) continue;
        resultByKey.set(`${conversationId}#${turn}`, result);
      }

      const conversationIds = [
        ...new Set(
          promotedCases
            .map((item) => item.sourceConversationId)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const annotations =
        conversationIds.length === 0
          ? []
          : await this.prisma.aiEvalAnnotation.findMany({
              where: {
                targetType: 'conversation',
                conversationId: { in: conversationIds },
              },
              orderBy: [
                { conversationId: 'asc' },
                { turn: 'asc' },
                { labelerId: 'asc' },
              ],
              select: {
                conversationId: true,
                turn: true,
                labelerId: true,
                source: true,
                correctness: true,
                comment: true,
                updatedAt: true,
              },
            });

      type Candidate = {
        conversationId: string;
        turn: number;
        labelerId: string;
        correctness: string;
        comment: string;
        updatedAt: Date | null;
      };
      // 同一会话同一轮次多人标注只保留最新一条人工真值。
      const candidateByKey = new Map<string, Candidate>();
      let excluded = 0;
      for (const annotation of annotations) {
        if (
          annotation.source !== 'human' ||
          annotation.labelerId === PRELABEL_LABELER ||
          !annotation.conversationId
        ) {
          excluded += 1;
          continue;
        }
        const correctness = annotation.correctness ?? '';
        if (!HUMAN_CORRECTNESS_VALUES.has(correctness)) {
          excluded += 1;
          continue;
        }
        const candidate: Candidate = {
          conversationId: annotation.conversationId,
          turn: annotation.turn,
          labelerId: annotation.labelerId,
          correctness,
          comment: annotation.comment ?? '',
          updatedAt: annotation.updatedAt,
        };
        const key = `${candidate.conversationId}#${candidate.turn}`;
        const current = candidateByKey.get(key);
        if (!current || isLaterHumanAnnotation(candidate, current)) {
          candidateByKey.set(key, candidate);
        }
      }

      const pairs: CalibrationPair[] = [];
      let unavailable = 0;
      let unlinked = 0;
      let unmatched = 0;

      for (const [key, annotation] of candidateByKey) {
        // 未提升为样本的会话标注不得静默计入。
        if (!promotedKeys.has(key)) {
          unlinked += 1;
          continue;
        }
        const result = resultByKey.get(key);
        if (!result) {
          // 已提升但本次运行没有该样本的结果（例如运行发生在提升之前）。
          unmatched += 1;
          continue;
        }
        const outcome = this.outcomeOfResult(result, family);
        const judgeVerdict = this.rawVerdictOf(result, family);
        if (outcome === 'undecided' || !judgeVerdict) {
          unavailable += 1;
          continue;
        }
        pairs.push({
          caseId: result.caseId,
          conversationId: annotation.conversationId,
          question: result.case.question,
          judgeVerdict,
          humanCorrectness: annotation.correctness,
          judgePass: outcome === 'pass',
          humanPass: annotation.correctness === 'solved',
          judgeReason: result.reason ?? null,
          humanComment: annotation.comment,
          labelerId: annotation.labelerId,
        });
      }

      // 已提升但还没有任何人工标注的样本不计入 n；在 note 中说明，
      // 避免管理员把「样本存在」误读成「已进入校准分母」。
      const unlabeled = [...promotedKeys].filter(
        (key) => !candidateByKey.has(key),
      ).length;

      const summary = this.summarizeCalibration(pairs, {
        excluded,
        unavailable,
      });
      const extras: string[] = [];
      if (unlinked > 0) {
        extras.push(`${unlinked} 条会话标注未提升为校准样本，未计入。`);
      }
      if (unmatched > 0) {
        extras.push(
          `${unmatched} 条已提升样本在本次运行中没有判分结果，未计入。`,
        );
      }
      if (unlabeled > 0) {
        extras.push(`${unlabeled} 条样本尚无可配对人工标注，未计入。`);
      }
      extras.push('人工标签取查询时最新值；一致率只用于评估判官口径。');

      return {
        ...summary,
        scope: 'sample',
        status: summary.status,
        threshold: CALIBRATION_MIN_SAMPLE,
        datasetId: dataset.id,
        runId: run.id,
        datasetVersionId: run.datasetVersionId ?? null,
        judgeSpecVersion: run.judgeSpecVersion ?? null,
        judgePromptHash: run.judgePromptHash ?? null,
        judgeModel: run.judgeModel ?? null,
        metricFamily: family,
        categoryAgreement: this.categoryAgreementOf(pairs, family),
        unlinked,
        unmatched,
        note: [summary.note, ...extras].join(' '),
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error(
        `[eval] sample calibration failed: ${
          error instanceof Error ? error.stack : String(error)
        }`,
      );
      throw new ServiceUnavailableException('校准查询暂时不可用，请稍后重试');
    }
  }

  /**
   * 会话集口径校准：只查会话目标的人工标注，按会话上的运行/用例关联
   * 与 `AiEvalResult` 配对，并按指标族分组。无运行关联、运行结果缺失
   * 计入 `unlinked`；非首轮、判官失败计入该族的 `unavailable`；两者都
   * 不进入一致率分母。
   */
  async getConversationCalibration(): Promise<ConversationCalibration> {
    try {
      // targetType 过滤天然排除历史 worksheet 行（target_type 为空）。
      const annotations = await this.prisma.aiEvalAnnotation.findMany({
        where: { targetType: 'conversation' },
        orderBy: [
          { conversationId: 'asc' },
          { turn: 'asc' },
          { labelerId: 'asc' },
        ],
        select: {
          conversationId: true,
          turn: true,
          labelerId: true,
          source: true,
          correctness: true,
          comment: true,
          updatedAt: true,
        },
      });

      type Candidate = {
        conversationId: string;
        labelerId: string;
        turn: number;
        correctness: string;
        comment: string;
        updatedAt: Date | null;
      };
      // 同一会话同一轮次多人标注时只保留最新一条人工真值。
      const candidateByKey = new Map<string, Candidate>();
      let excluded = 0;

      for (const annotation of annotations) {
        if (
          annotation.source !== 'human' ||
          annotation.labelerId === PRELABEL_LABELER ||
          !annotation.conversationId
        ) {
          excluded += 1;
          continue;
        }
        const correctness = annotation.correctness ?? '';
        // 人工侧没有可用标签（含空值、非枚举值）：不进入校准。
        if (!HUMAN_CORRECTNESS_VALUES.has(correctness)) {
          excluded += 1;
          continue;
        }
        const candidate: Candidate = {
          conversationId: annotation.conversationId,
          labelerId: annotation.labelerId,
          turn: annotation.turn,
          correctness,
          comment: annotation.comment ?? '',
          updatedAt: annotation.updatedAt,
        };
        const key = `${candidate.conversationId}#${candidate.turn}`;
        const current = candidateByKey.get(key);
        if (!current || isLaterHumanAnnotation(candidate, current)) {
          candidateByKey.set(key, candidate);
        }
      }
      const candidates = [...candidateByKey.values()];

      const conversationIds = [
        ...new Set(candidates.map((item) => item.conversationId)),
      ];
      const conversations =
        conversationIds.length === 0
          ? []
          : await this.prisma.conversation.findMany({
              where: { id: { in: conversationIds } },
              select: { id: true, evalRunId: true, evalCaseId: true },
            });
      const conversationById = new Map(
        conversations.map((row) => [row.id, row]),
      );

      // 指标族由会话所属运行决定：同一次计算里内部与外部结论不能混算。
      const runIds = [
        ...new Set(
          conversations
            .map((row) => row.evalRunId)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const runs =
        runIds.length === 0
          ? []
          : await this.prisma.aiEvalRun.findMany({
              where: { id: { in: runIds } },
              select: { id: true, mode: true, summary: true },
            });
      const familyByRunId = new Map(
        runs.map((run) => [run.id, this.metricFamilyOf(run)]),
      );

      const linked = conversations.filter(
        (row): row is { id: string; evalRunId: string; evalCaseId: string } =>
          Boolean(row.evalRunId && row.evalCaseId),
      );
      const results =
        linked.length === 0
          ? []
          : await this.prisma.aiEvalResult.findMany({
              where: {
                OR: linked.map((row) => ({
                  runId: row.evalRunId,
                  caseId: row.evalCaseId,
                })),
              },
              select: {
                runId: true,
                caseId: true,
                verdict: true,
                answerVerdict: true,
                judgeErrorKind: true,
                reason: true,
                case: { select: { question: true } },
              },
            });
      const resultByKey = new Map(
        results.map((item) => [`${item.runId}#${item.caseId}`, item]),
      );

      const pairsByFamily = new Map<string, CalibrationPair[]>();
      const unavailableByFamily = new Map<string, number>();
      let unlinked = 0;

      for (const annotation of candidates) {
        const conversation = conversationById.get(annotation.conversationId);
        const family = conversation?.evalRunId
          ? familyByRunId.get(conversation.evalRunId)
          : undefined;
        if (!conversation?.evalRunId || !conversation.evalCaseId || !family) {
          // 无运行/用例关联或运行已不存在：无法确定指标族，不伪造分组。
          unlinked += 1;
          continue;
        }
        // 判官结论对应用例首轮（队列口径 turn=1）；后续轮次没有可直接配对的结论。
        if (annotation.turn !== CALIBRATION_FIRST_TURN) {
          unavailableByFamily.set(
            family,
            (unavailableByFamily.get(family) ?? 0) + 1,
          );
          continue;
        }
        const result = resultByKey.get(
          `${conversation.evalRunId}#${conversation.evalCaseId}`,
        );
        if (!result) {
          // 运行结果缺失：同样无法配对。
          unlinked += 1;
          continue;
        }
        const outcome = this.outcomeOfResult(result, family);
        const judgeVerdict = this.rawVerdictOf(result, family);
        if (outcome === 'undecided' || !judgeVerdict) {
          unavailableByFamily.set(
            family,
            (unavailableByFamily.get(family) ?? 0) + 1,
          );
          continue;
        }
        const pair: CalibrationPair = {
          // 会话集口径的展示键仍是会话 ID；用例 ID 只用于定位判官结果。
          caseId: annotation.conversationId,
          conversationId: annotation.conversationId,
          question: result.case?.question ?? null,
          judgeVerdict,
          humanCorrectness: annotation.correctness,
          judgePass: outcome === 'pass',
          humanPass: annotation.correctness === 'solved',
          judgeReason: result.reason ?? null,
          humanComment: annotation.comment,
          labelerId: annotation.labelerId,
        };
        const bucket = pairsByFamily.get(family) ?? [];
        bucket.push(pair);
        pairsByFamily.set(family, bucket);
      }

      // 只要确定过族就出分组（哪怕全是不可用样本），页面才能看到原因。
      const familySet = new Set<string>([
        ...pairsByFamily.keys(),
        ...unavailableByFamily.keys(),
      ]);
      const groups: ConversationCalibrationGroup[] = [...familySet]
        .map((family) => {
          const pairs = pairsByFamily.get(family) ?? [];
          const unavailable = unavailableByFamily.get(family) ?? 0;
          const summary = this.summarizeCalibration(pairs, {
            excluded: 0,
            unavailable,
          });
          const note =
            unavailable > 0
              ? `${summary.note} 另有 ${unavailable} 条标注非首轮或判官无结论，未计入校准。`
              : summary.note;
          return {
            metricFamily: family,
            conversations: new Set(pairs.map((pair) => pair.conversationId))
              .size,
            status: summary.status,
            n: summary.n,
            excluded: summary.excluded,
            unavailable: summary.unavailable,
            humanPassRate: summary.humanPassRate,
            judgePassRate: summary.judgePassRate,
            ...(summary.status === 'ok'
              ? {
                  agreements: summary.agreements,
                  agreementRate: summary.agreementRate,
                }
              : {}),
            disagreements: summary.disagreements,
            note,
          };
        })
        .sort((a, b) => a.metricFamily.localeCompare(b.metricFamily));

      return {
        scope: 'conversation_set',
        threshold: CALIBRATION_MIN_SAMPLE,
        groups,
        unlinked,
        excluded,
        note: this.buildConversationCalibrationNote(groups, unlinked, excluded),
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error(
        `[ai-eval] conversation calibration failed: ${
          error instanceof Error ? error.stack : String(error)
        }`,
      );
      throw new ServiceUnavailableException('校准数据暂时不可用，请稍后重试');
    }
  }

  private buildConversationCalibrationNote(
    groups: ConversationCalibrationGroup[],
    unlinked: number,
    excluded: number,
  ): string {
    const parts: string[] = [];
    if (groups.length === 0) {
      parts.push(
        '暂无可配对的会话标注：需要先对运行关联会话的首轮做人工标注。',
      );
    } else if (groups.length > 1) {
      parts.push(
        `标注覆盖 ${groups.length} 个指标族，已按族分别计算，未合并一致率。`,
      );
    }
    if (unlinked > 0) {
      parts.push(`${unlinked} 条标注无法定位运行结果，未计入任何分组。`);
    }
    if (excluded > 0) {
      parts.push(`${excluded} 条标注不是有效人工标签，未计入校准。`);
    }
    if (parts.length === 0) {
      parts.push('一致率只用于评估判官口径，不进入任何指标或发布证据。');
    }
    return parts.join(' ');
  }

  /**
   * 两种口径共用的汇总：样本量门槛、一致率、通过率与分歧明细都在这里
   * 计算，避免运行口径与会话集口径出现两套门槛。
   */
  private summarizeCalibration(
    pairs: CalibrationPair[],
    counts: { excluded: number; unavailable: number },
  ): CalibrationSummary {
    const n = pairs.length;
    // 一致率按二元通过比较：人工 solved 对内部判官 solved、对外部判官
    // correct 才算一致；partial 与 unsolved 同属不通过，不再互相算分歧。
    const disagreements: CalibrationDisagreement[] = pairs
      .filter((pair) => pair.judgePass !== pair.humanPass)
      .map((pair) => ({
        caseId: pair.caseId,
        conversationId: pair.conversationId,
        question: pair.question,
        judgeVerdict: pair.judgeVerdict,
        humanCorrectness: pair.humanCorrectness,
        judgeReason: pair.judgeReason,
        humanComment: pair.humanComment,
        labelerId: pair.labelerId,
      }));

    if (n < CALIBRATION_MIN_SAMPLE) {
      return {
        status: 'insufficientSample',
        n,
        excluded: counts.excluded,
        unavailable: counts.unavailable,
        humanPassRate: null,
        judgePassRate: null,
        disagreements,
        note: `样本不足（${n}/${CALIBRATION_MIN_SAMPLE}）：不下结论，仅列出分歧明细供人工判断。`,
      };
    }

    const agreements = n - disagreements.length;
    const humanPassed = pairs.filter((pair) => pair.humanPass).length;
    const judgePassed = pairs.filter((pair) => pair.judgePass).length;
    return {
      status: 'ok',
      n,
      excluded: counts.excluded,
      unavailable: counts.unavailable,
      humanPassRate: percentOf(humanPassed, n),
      judgePassRate: percentOf(judgePassed, n),
      agreements,
      agreementRate: percentOf(agreements, n),
      disagreements,
      note: '一致率只用于评估判官口径，不进入任何指标或发布证据。',
    };
  }

  /**
   * 分类一致性只对内部 verdict3 有意义：外部运行按 answer_accuracy 二元
   * 配对，返回 notApplicable 并保持二元结果不变。分类样本门槛与二元
   * 共用 20 条，但分母可能更小（unsafe / abstain 被排除）。
   */
  private categoryAgreementOf(
    pairs: CalibrationPair[],
    family: string,
  ): CategoryAgreement {
    if (family !== INTERNAL_METRIC_FAMILY) {
      return {
        status: 'notApplicable',
        note: '外部指标族按 answer_accuracy 二元配对，不适用三分类一致性。',
      };
    }

    const stats = computeCategoryAgreement(pairs);
    if (stats.n < CALIBRATION_MIN_SAMPLE) {
      return {
        status: 'insufficientSample',
        n: stats.n,
        excludedLabels: stats.excludedLabels,
        note: `分类样本不足（${stats.n}/${CALIBRATION_MIN_SAMPLE}）：不下分类结论。`,
      };
    }

    return {
      status: 'ok',
      labels: [...CALIBRATION_LABELS],
      n: stats.n,
      agreements: stats.agreements,
      agreementRate: stats.agreementRate ?? 0,
      cohenKappa: stats.cohenKappa,
      weightedF1: stats.weightedF1 ?? 0,
      matrix: stats.matrix,
      excludedLabels: stats.excludedLabels,
      note: '分类一致率、κ 与加权 F1 只用于评估判官口径，不进入指标或发布证据。',
    };
  }

  /** 运行属于哪个指标族：显式 summary 优先，老数据按 mode 与指标版本兜底。 */
  private metricFamilyOf(run: {
    summary?: unknown;
    mode?: string | null;
    metricSpecVersion?: string | null;
  }): string {
    const summary = (run.summary ?? {}) as Record<string, unknown>;
    if (typeof summary.metricFamily === 'string') {
      return summary.metricFamily;
    }
    return run.mode === 'EXTERNAL'
      ? externalMetricFamilyForSpecVersion(run.metricSpecVersion)
      : INTERNAL_METRIC_FAMILY;
  }

  /** 抽出差异页要展示的元数据；缺字段保留 null，交给调用方区分缺失/不一致。 */
  private runMetaOf(
    run: {
      id: string;
      mode?: string | null;
      status?: string | null;
      scope?: string | null;
      judgeSpecVersion?: string | null;
      datasetVersionId?: string | null;
      variableMappingVersionId?: string | null;
      datasetSnapshot?: unknown;
      summary?: unknown;
      startedAt?: Date | null;
    },
    family: string,
  ): RunMetaSnapshot {
    const summary = (run.summary ?? {}) as Record<string, unknown>;
    const hash = (run.datasetSnapshot as { hash?: unknown } | null)?.hash;
    return {
      id: run.id,
      mode: run.mode ?? null,
      status: run.status ?? null,
      scope: typeof run.scope === 'string' ? run.scope : null,
      metricFamily: family,
      metricSpecVersion:
        typeof summary.metricSpecVersion === 'string'
          ? summary.metricSpecVersion
          : null,
      judgeSpecVersion:
        typeof run.judgeSpecVersion === 'string' ? run.judgeSpecVersion : null,
      judgePromptVersion:
        typeof summary.judgePromptVersion === 'string'
          ? summary.judgePromptVersion
          : judgePromptVersionForJudgeSpecVersion(run.judgeSpecVersion),
      datasetContractVersion:
        typeof summary.datasetContractVersion === 'string'
          ? (summary.datasetContractVersion as EvalRequiredFactsContractVersion)
          : datasetContractVersionOfSnapshot(run.datasetSnapshot),
      datasetHash: typeof hash === 'string' && hash.trim() !== '' ? hash : null,
      requiredFactsFingerprint: requiredFactsFingerprintOfSnapshot(
        run.datasetSnapshot,
      ),
      datasetVersionId:
        typeof run.datasetVersionId === 'string' && run.datasetVersionId.trim()
          ? run.datasetVersionId
          : null,
      variableMappingVersionId:
        typeof run.variableMappingVersionId === 'string' &&
        run.variableMappingVersionId.trim()
          ? run.variableMappingVersionId
          : null,
      startedAt: run.startedAt ?? null,
    };
  }

  /**
   * 不可比原因只列「两边都有值且不一致」，以及非 COMPLETED 的过程快照；
   * 缺失由 traceabilityWarnings 降级处理（历史 run 缺新字段是常态）。
   */
  private incomparabilityReasons(
    a: RunMetaSnapshot,
    b: RunMetaSnapshot,
  ): string[] {
    if (a.metricFamily !== b.metricFamily) {
      return [
        `cross-family comparison: ${a.metricFamily} vs ${b.metricFamily}`,
      ];
    }
    const reasons: string[] = [];
    for (const [label, meta] of [
      ['current', a],
      ['baseline', b],
    ] as const) {
      if (meta.status && meta.status !== 'COMPLETED') {
        reasons.push(`${label} run status ${meta.status} is not COMPLETED`);
      }
    }
    if (
      a.metricSpecVersion &&
      b.metricSpecVersion &&
      a.metricSpecVersion !== b.metricSpecVersion
    ) {
      reasons.push('metricSpecVersion mismatch');
    }
    if (
      a.judgeSpecVersion &&
      b.judgeSpecVersion &&
      a.judgeSpecVersion !== b.judgeSpecVersion
    ) {
      reasons.push('judgeSpecVersion mismatch');
    }
    if (
      a.judgePromptVersion &&
      b.judgePromptVersion &&
      a.judgePromptVersion !== b.judgePromptVersion
    ) {
      reasons.push('judgePromptVersion mismatch');
    }
    if (
      a.datasetContractVersion &&
      b.datasetContractVersion &&
      a.datasetContractVersion !== b.datasetContractVersion
    ) {
      reasons.push('datasetContractVersion mismatch');
    }
    if (a.datasetHash && b.datasetHash && a.datasetHash !== b.datasetHash) {
      reasons.push('datasetSnapshot.hash mismatch');
    }
    if (
      a.requiredFactsFingerprint &&
      b.requiredFactsFingerprint &&
      a.requiredFactsFingerprint !== b.requiredFactsFingerprint
    ) {
      reasons.push('requiredFacts fingerprint mismatch');
    }
    if (a.scope && b.scope && a.scope !== b.scope) {
      reasons.push('scope mismatch');
    }
    if (a.mode && b.mode && a.mode !== b.mode) {
      reasons.push('mode mismatch');
    }
    return reasons;
  }

  /** 两端溯源字段缺失只提示，不阻断比较。 */
  private traceabilityWarnings(
    a: RunMetaSnapshot,
    b: RunMetaSnapshot,
  ): string[] {
    const view = (meta: RunMetaSnapshot): RunTrace => ({
      id: meta.id,
      metricFamily: meta.metricFamily,
      metricSpecVersion: meta.metricSpecVersion,
      judgeSpecVersion: meta.judgeSpecVersion,
      datasetSnapshot: { hash: meta.datasetHash },
      scope: meta.scope,
    });
    return [
      ...runTraceabilityIssues(view(a)).map((item) => `a: ${item}`),
      ...runTraceabilityIssues(view(b)).map((item) => `b: ${item}`),
    ];
  }

  /** 判定归一；judgeErrorKind 有值说明判官没给出结论，不能算失败。 */
  private outcomeOfResult(
    result: {
      verdict?: string | null;
      answerVerdict?: string | null;
      judgeErrorKind?: string | null;
    } | null,
    family: string,
  ): CaseOutcome {
    if (!result || result.judgeErrorKind) return 'undecided';
    return family.startsWith('answer_accuracy')
      ? outcomeFromAnswerVerdict(result.answerVerdict)
      : outcomeFromVerdict(result.verdict);
  }

  private rawVerdictOf(
    result: { verdict?: string | null; answerVerdict?: string | null },
    family: string,
  ): string | null {
    return family.startsWith('answer_accuracy')
      ? (result.answerVerdict ?? null)
      : (result.verdict ?? null);
  }

  /** 基线之前，这些用例里哪些失败过（用于区分首次失败与回退）。 */
  private async loadEarlierFailures(
    datasetId: string,
    before: Date,
    caseIds: string[],
    family: string,
  ): Promise<Set<string>> {
    const failed = new Set<string>();
    if (caseIds.length === 0) return failed;
    const earlierRuns = await this.prisma.aiEvalRun.findMany({
      where: {
        datasetId,
        startedAt: { lt: before },
        results: { some: { caseId: { in: caseIds } } },
      },
      select: {
        results: {
          where: { caseId: { in: caseIds } },
          select: {
            caseId: true,
            verdict: true,
            answerVerdict: true,
            judgeErrorKind: true,
          },
        },
      },
    });
    for (const earlier of earlierRuns) {
      for (const item of earlier.results) {
        if (this.outcomeOfResult(item, family) === 'fail') {
          failed.add(item.caseId);
        }
      }
    }
    return failed;
  }

  /**
   * 待验用例（FIXED_PENDING_VERIFY）由运行结果自动推进：
   * - 判定通过 → CLOSED；
   * - 判定失败 → 打回 OPEN 并记 regressedAt；
   * - 判官没给出结论 → 不动，等下一轮。
   *
   * 只改 resolution 仍是 FIXED_PENDING_VERIFY 的行，人工在此期间改判不会被覆盖。
   */
  async advancePendingVerification(
    runId: string,
    /** 收尾路径已知道指标族时直接传入，省一次 run 查询。 */
    knownFamily?: string,
  ): Promise<{ closed: number; regressed: number }> {
    let family = knownFamily;
    if (!family) {
      const run = await this.prisma.aiEvalRun.findUnique({
        where: { id: runId },
        select: { id: true, mode: true, summary: true },
      });
      if (!run) return { closed: 0, regressed: 0 };
      family = this.metricFamilyOf(run);
    }

    const results = await this.prisma.aiEvalResult.findMany({
      where: { runId },
      select: {
        caseId: true,
        verdict: true,
        answerVerdict: true,
        judgeErrorKind: true,
      },
    });
    if (results.length === 0) return { closed: 0, regressed: 0 };

    const passCaseIds: string[] = [];
    const failCaseIds: string[] = [];
    for (const item of results) {
      const outcome = this.outcomeOfResult(item, family);
      if (outcome === 'pass') passCaseIds.push(item.caseId);
      else if (outcome === 'fail') failCaseIds.push(item.caseId);
    }
    if (passCaseIds.length === 0 && failCaseIds.length === 0) {
      return { closed: 0, regressed: 0 };
    }

    const caseIds = [...passCaseIds, ...failCaseIds];
    // 正向：用例记录来源反馈；反向：老数据只写了 feedback.linkedEvalCaseId。
    const feedbackIdByCase = new Map<string, string>();
    const cases = await this.prisma.aiEvalCase.findMany({
      where: { id: { in: caseIds } },
      select: { id: true, sourceFeedbackId: true },
    });
    for (const item of cases) {
      if (item.sourceFeedbackId) {
        feedbackIdByCase.set(item.id, item.sourceFeedbackId);
      }
    }
    const linked = await this.prisma.aiAnswerFeedback.findMany({
      where: { linkedEvalCaseId: { in: caseIds } },
      select: { id: true, linkedEvalCaseId: true },
    });
    for (const item of linked) {
      if (
        item.linkedEvalCaseId &&
        !feedbackIdByCase.has(item.linkedEvalCaseId)
      ) {
        feedbackIdByCase.set(item.linkedEvalCaseId, item.id);
      }
    }

    const feedbackIdsOf = (ids: string[]) => [
      ...new Set(
        ids
          .map((caseId) => feedbackIdByCase.get(caseId))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const passFeedbackIds = feedbackIdsOf(passCaseIds);
    const failFeedbackIds = feedbackIdsOf(failCaseIds);

    let closed = 0;
    let regressed = 0;
    if (passFeedbackIds.length > 0) {
      const updated = await this.prisma.aiAnswerFeedback.updateMany({
        where: {
          id: { in: passFeedbackIds },
          resolution: 'FIXED_PENDING_VERIFY',
        },
        data: {
          resolution: 'CLOSED',
          reviewStatus: 'REVIEWED',
          reviewedAt: new Date(),
          regressedAt: null,
        },
      });
      closed = updated.count;
    }
    if (failFeedbackIds.length > 0) {
      const updated = await this.prisma.aiAnswerFeedback.updateMany({
        where: {
          id: { in: failFeedbackIds },
          resolution: 'FIXED_PENDING_VERIFY',
        },
        data: {
          resolution: 'OPEN',
          reviewStatus: 'PENDING',
          reviewedBy: null,
          reviewedAt: null,
          regressedAt: new Date(),
        },
      });
      regressed = updated.count;
    }
    if (closed > 0 || regressed > 0) {
      this.logger.log(
        `[eval] pending verification advanced for run ${runId}: closed=${closed} regressed=${regressed}`,
      );
    }
    return { closed, regressed };
  }

  /** 状态推进失败不能把已落盘的结果判成运行失败，只告警留痕。 */
  private async advancePendingVerificationSafe(
    runId: string,
    knownFamily?: string,
  ): Promise<void> {
    try {
      await this.advancePendingVerification(runId, knownFamily);
    } catch (err: any) {
      this.logger.warn(
        `[eval] pending verification advance failed for run ${runId}: ${err?.message ?? err}`,
      );
    }
  }

  /**
   * 取消一次运行：只把 RUNNING 改成 CANCELLED。
   * 已是终态时不做任何修改，直接返回当前 run（幂等）。
   * 正在执行的 executeRun 会在下一条用例前/判分后看到 CANCELLED 并停止。
   */
  async cancelRun(id: string, actorId?: string) {
    const existing = await this.prisma.aiEvalRun.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Eval run not found');

    const result = await this.prisma.aiEvalRun.updateMany({
      where: { id, status: 'RUNNING' },
      data: {
        status: 'CANCELLED',
        finishedAt: new Date(),
        summary: { cancelled: true },
      },
    });
    // 只有真正从 RUNNING 迁移时才是一条新操作；重复取消不写第二条审计。
    if (result.count > 0) {
      await this.auditSafely({
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_CANCEL,
        target: id,
        from: 'RUNNING',
        to: 'CANCELLED',
        actorId,
      });
    }
    return this.getRun(id);
  }

  /**
   * 创建一次外部（harness）运行：只落 RUNNING 头，结果稍后分段写入。
   *
   * 首次遇到某个 datasetFingerprint 时，把它物化成 `e2e:<fingerprint>` 数据集，
   * 这样 AiEvalRun.datasetId / AiEvalResult.caseId 的非空外键不用放松；
   * 同一 fingerprint 的后续 run 复用同一数据集与用例行。
   */
  async createExternalRun(input: CreateExternalRunDto, createdBy?: string) {
    if (input.cases.length === 0) {
      throw new BadRequestException('external run requires at least one case');
    }
    // 降级数据集不能启动运行：JSONL 回退可能缺行/过期，跑出来的结果不可比。
    if (input.datasetDegraded === true) {
      throw new BadRequestException(
        `Dataset source is degraded (${input.datasetDegradedReason ?? 'jsonl fallback'}); ` +
          'refusing to start an external run on degraded data',
      );
    }
    const seen = new Set<string>();
    for (const item of input.cases) {
      if (seen.has(item.caseId)) {
        throw new BadRequestException(`duplicate caseId: ${item.caseId}`);
      }
      seen.add(item.caseId);
    }

    // I2：运行必须钉住数据集版本与变量映射版本；缺字段不再放行。
    if (!input.datasetVersionId?.trim()) {
      throw new BadRequestException(
        'external run requires datasetVersionId (publish the dataset version first)',
      );
    }
    if (!input.variableMappingVersionId?.trim()) {
      throw new BadRequestException(
        'external run requires variableMappingVersionId (use judge-input-v5 or a custom mapping)',
      );
    }

    const dataset = await this.ensureExternalDataset(
      input.datasetFingerprint,
      input.cases,
      createdBy,
    );

    const [providedVersion, mappingVersion] = await Promise.all([
      this.prisma.evalDatasetVersion.findFirst({
        where: { id: input.datasetVersionId, datasetId: dataset.id },
        select: { id: true, cases: true },
      }),
      this.prisma.evalVariableMappingVersion.findUnique({
        where: { id: input.variableMappingVersionId },
        select: { id: true },
      }),
    ]);
    if (!mappingVersion) {
      throw new BadRequestException(
        `variableMappingVersionId ${input.variableMappingVersionId} does not exist`,
      );
    }

    // 外部运行的题目来自 harness 读取的源数据集（如 golden-kb），上送的
    // datasetVersionId 属于源数据集；而 run 落在按指纹物化出的 e2e 快照数据集上。
    // 首次登记时后者尚无版本，因此这里为它发布（内容相同会复用）一个版本并钉住，
    // 既满足「运行必须钉住数据集版本」，也不要求 harness 预知物化数据集 id。
    const datasetVersion =
      providedVersion ??
      (await this.datasetVersions.publish(dataset.id, createdBy)).version;

    const baselineRunId = await this.resolveBaselineRunId(
      dataset.id,
      input.baselineRunId,
    );

    const snapshotCases = input.cases.map((item) => ({
      caseId: item.caseId,
      ...(item.kind ? { kind: item.kind } : {}),
      question: redactPiiText(item.question) ?? '',
      expectedDocIds: item.expectedDocIds ?? [],
      ...(item.lang ? { lang: item.lang } : {}),
      ...(item.requiredFacts != null
        ? { requiredFacts: item.requiredFacts }
        : {}),
    }));
    const versionMeta = parseDatasetVersionSnapshot(datasetVersion.cases);
    const snapshot: ExternalDatasetSnapshot = {
      hash: input.datasetFingerprint,
      datasetContractVersion: versionMeta.contractVersion,
      contractStatus: versionMeta.contractStatus,
      requiredFactsFingerprint:
        requiredFactsFingerprintOfSnapshot({ cases: snapshotCases }) ??
        versionMeta.requiredFactsFingerprint,
      judgePromptVersion:
        input.judgePromptVersion ??
        judgePromptVersionForJudgeSpecVersion(input.judgeSpecVersion),
      cases: snapshotCases,
    };

    // 运行开始时取一次语料指纹。收尾时再取一次，用两次结果判断语料是否稳定。
    const corpusBefore = await this.corpusFingerprint.getCurrent();
    const harnessBefore = input.knowledgeFingerprintBefore ?? null;

    return this.prisma.aiEvalRun.create({
      data: {
        datasetId: dataset.id,
        createdBy,
        mode: 'EXTERNAL',
        baselineRunId,
        datasetSnapshot: snapshot as any,
        codeVersion: input.codeVersion,
        gateMode: input.gateMode,
        judgeSpecVersion: input.judgeSpecVersion,
        metricSpecVersion: input.metricSpecVersion,
        datasetVersionId: datasetVersion.id,
        variableMappingVersionId: mappingVersion.id,
        knowledgeFingerprint: corpusBefore.fingerprint,
        scope: input.scope ?? 'full',
        knowledgeSnapshot: {
          fingerprint: corpusBefore.fingerprint,
          generatedAt: corpusBefore.generatedAt,
          docs: corpusBefore.docs,
          pendingActivation: corpusBefore.pendingActivation,
          before: {
            server: corpusBefore.fingerprint,
            harness: harnessBefore,
          },
          after: null,
          stable: false,
          stableReason: 'run_in_progress',
        } as any,
      },
    });
  }

  /**
   * 写入外部运行的结果并收尾。只接受 RUNNING 的 EXTERNAL run，且结果不可修改；
   * 需要重跑只能新建 run，避免历史报告被静默改写。
   */
  async ingestExternalResults(runId: string, dto: IngestExternalResultsDto) {
    const run = await this.prisma.aiEvalRun.findUnique({
      where: { id: runId },
      include: { dataset: { include: { cases: true } } },
    });
    if (!run) throw new NotFoundException('Eval run not found');
    if (run.mode !== 'EXTERNAL') {
      throw new BadRequestException(
        'Only EXTERNAL runs accept externally written results',
      );
    }
    if (run.status !== 'RUNNING') {
      throw new BadRequestException(
        `Run is ${run.status}; external results are immutable`,
      );
    }
    const snapshot = run.datasetSnapshot as ExternalDatasetSnapshot | null;
    if (!snapshot || !Array.isArray(snapshot.cases)) {
      throw new BadRequestException('Run has no dataset snapshot');
    }
    const results = dto.cases ?? [];

    // 收尾时再取一次指纹，与创建时那一次、harness 上报的 before/after
    // 共同判定「这次运行是否跑在稳定语料上」。任一来源缺失都按不稳定处理。
    const storedSnapshot = (run.knowledgeSnapshot as any) ?? null;
    const serverBefore =
      run.knowledgeFingerprint ?? storedSnapshot?.before?.server ?? null;
    const harnessBefore =
      dto.knowledgeFingerprintBefore ?? storedSnapshot?.before?.harness ?? null;
    const harnessAfter = dto.knowledgeFingerprintAfter ?? null;
    const corpusAfter = await this.corpusFingerprint.getCurrent();
    const stability = evaluateKnowledgeStability({
      serverBefore,
      serverAfter: corpusAfter.fingerprint,
      harnessBefore,
      harnessAfter,
    });
    const knowledgeSnapshot = {
      fingerprint: serverBefore,
      generatedAt: corpusAfter.generatedAt,
      docs: corpusAfter.docs,
      pendingActivation: corpusAfter.pendingActivation,
      before: { server: serverBefore, harness: harnessBefore },
      after: { server: corpusAfter.fingerprint, harness: harnessAfter },
      stable: stability.stable,
      stableReason: stability.stableReason,
    };

    if (dto.status === 'FAILED') {
      await this.prisma.aiEvalRun.updateMany({
        where: { id: runId, status: 'RUNNING' },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          knowledgeSnapshot: knowledgeSnapshot as any,
          summary: {
            mode: 'EXTERNAL',
            metricFamily: externalMetricFamilyForSpecVersion(
              run.metricSpecVersion,
            ),
            datasetFingerprint: snapshot.hash,
            datasetContractVersion:
              datasetContractVersionOfSnapshot(run.datasetSnapshot),
            requiredFactsFingerprint: requiredFactsFingerprintOfSnapshot(
              run.datasetSnapshot,
            ),
            codeVersion: run.codeVersion,
            gateMode: run.gateMode,
            judgeSpecVersion: run.judgeSpecVersion,
            judgePromptVersion:
              snapshot.judgePromptVersion ??
              judgePromptVersionForJudgeSpecVersion(run.judgeSpecVersion),
            metricSpecVersion: run.metricSpecVersion,
            error: dto.error ?? 'external run failed',
          },
        },
      });
      return this.getRun(runId);
    }

    if (results.length !== snapshot.cases.length) {
      throw new BadRequestException(
        `Expected ${snapshot.cases.length} results, received ${results.length}`,
      );
    }

    const caseIdByExternalId = this.mapExternalCaseIds(run.dataset.cases);
    const seen = new Set<string>();
    const rows = results.map((item) => {
      if (seen.has(item.caseId)) {
        throw new BadRequestException(
          `duplicate result caseId: ${item.caseId}`,
        );
      }
      seen.add(item.caseId);
      const caseId = caseIdByExternalId.get(item.caseId);
      if (!caseId) {
        throw new BadRequestException(`unknown caseId: ${item.caseId}`);
      }
      const answerVerdict =
        normalizeExternalAnswerVerdict(item.answerVerdict) ??
        item.answerVerdict;
      if (isJudgeErrorVerdict(answerVerdict) && !item.judgeErrorKind) {
        throw new BadRequestException(
          `judge_error requires judgeErrorKind (case ${item.caseId})`,
        );
      }
      return {
        runId,
        caseId,
        answerVerdict,
        answerScore: item.answerScore ?? this.defaultAnswerScore(item),
        grounding: item.grounding ?? 'unknown',
        judgeErrorKind: item.judgeErrorKind ?? null,
        judgeInputHash: item.judgeInputHash ?? null,
        judgeSpecVersion: run.judgeSpecVersion,
        reason: item.reason,
        traceId: item.traceId ?? null,
        latencyMs: item.latencyMs ?? null,
        ...(item.retrievalEvidence
          ? {
              retrievalEvidence: {
                attempted: item.retrievalEvidence.attempted,
                skipReason: item.retrievalEvidence.skipReason ?? null,
                timedOut: item.retrievalEvidence.timedOut === true,
                hitCount: item.retrievalEvidence.hitCount,
                chunks: item.retrievalEvidence.chunks.map((chunk) => ({
                  chunkId: chunk.chunkId,
                  documentId: chunk.documentId,
                  title: chunk.title ?? '',
                  domain: chunk.domain ?? '',
                  score: Number.isFinite(chunk.score)
                    ? Number(chunk.score.toFixed(4))
                    : 0,
                })),
              } as Prisma.InputJsonValue,
            }
          : {}),
      };
    });

    // 对比对象在创建时就定了：baselineRunId 为空表示「不对比」，
    // 收尾时不得回退到中途 promote 的基线（那会让 delta 的来源不可复现）。
    const baselineRunId = run.baselineRunId ?? null;
    const summary = await this.buildExternalSummary(
      { ...run, baselineRunId },
      results,
    );

    // 判官尝试明细按用例映射到库内 caseId；旧客户端没有该字段就不产生行。
    const attemptRows = results.flatMap((item) => {
      const caseId = caseIdByExternalId.get(item.caseId);
      if (!caseId) return [];
      return (item.judgeAttempts ?? []).map((attempt, index) =>
        this.judgeAttemptRow({
          runId,
          caseId,
          source: 'faithfulness',
          attemptIndex: attempt.attemptIndex ?? index,
          outcome: attempt.outcome,
          verdict: attempt.verdict ?? null,
          score: attempt.score ?? null,
          errorKind: attempt.errorKind ?? null,
          rawOutput: attempt.rawOutput ?? null,
          rawTruncated: attempt.rawTruncated ?? false,
          judgeVersion: attempt.judgeVersion ?? run.judgeSpecVersion,
          judgeInputHash: attempt.judgeInputHash ?? item.judgeInputHash ?? null,
          missingFactIds: attempt.missingFactIds ?? null,
          gapFactIds: attempt.gapFactIds ?? null,
          omittedSupportingFactIds: attempt.omittedSupportingFactIds ?? null,
        }),
      );
    });

    // 会话关联：harness 上报了结果的 conversationId 时，把运行/用例
    // 回写到会话。缺会话（已清理）不阻塞结果落库，标注侧会因无关联而明示不可校准。
    const conversationLinks = rows.flatMap((row, index) => {
      const conversationId = results[index]?.conversationId;
      return conversationId ? [{ conversationId, caseId: row.caseId }] : [];
    });

    await this.writeWithAttempts(
      `external run ${runId}`,
      attemptRows,
      async (tx, includeAttempts) => {
        const current = await tx.aiEvalRun.findUnique({
          where: { id: runId },
          select: { status: true },
        });
        if (current?.status !== 'RUNNING') {
          throw new BadRequestException(
            `Run is ${current?.status ?? 'missing'}; external results are immutable`,
          );
        }
        await tx.aiEvalResult.createMany({ data: rows });
        if (includeAttempts && attemptRows.length > 0) {
          await tx.aiEvalJudgeAttempt.createMany({ data: attemptRows });
        }
        for (const link of conversationLinks) {
          await tx.conversation.updateMany({
            where: { id: link.conversationId },
            data: { evalRunId: runId, evalCaseId: link.caseId },
          });
        }
        await tx.aiEvalRun.update({
          where: { id: runId },
          data: {
            // 判官整体不可用时结果行照常落库，但运行必须是 FAILED：
            // 否则按状态筛选、证据校验与基线登记都会把它当成一次有效运行。
            status: summary.judgeUnavailable ? 'FAILED' : 'COMPLETED',
            finishedAt: new Date(),
            summary: summary as any,
            baselineRunId,
            knowledgeSnapshot: knowledgeSnapshot as any,
          },
        });
      },
    );

    // 结果已落盘、运行已 COMPLETED：待验用例在这里按本轮判定推进。
    await this.advancePendingVerificationSafe(
      runId,
      this.metricFamilyOf({ summary, mode: 'EXTERNAL' }),
    );

    // 发布版本清单：外部运行收尾后按「环境 + codeSha」幂等生成。
    // 生成失败不阻塞 ingestion，也不写默认值——证据阶段会按缺失失败。
    try {
      await this.releaseManifest.ensureFromRun(runId);
    } catch (error: any) {
      this.logger.error(
        `[release-manifest] ensure failed for run ${runId}: ${error?.message ?? error}`,
      );
    }

    return this.getRun(runId);
  }

  /** 首次物化 e2e 数据集；同 fingerprint 的后续调用复用并校验用例一致。 */
  private async ensureExternalDataset(
    fingerprint: string,
    cases: ExternalEvalCaseSnapshotDto[],
    createdBy?: string,
  ) {
    const name = `${EXTERNAL_DATASET_PREFIX}${fingerprint}`;
    const existing = await this.prisma.aiEvalDataset.findUnique({
      where: { name },
      include: { cases: true },
    });
    if (existing) {
      if (existing.cases.length !== cases.length) {
        throw new BadRequestException(
          `Dataset snapshot mismatch: dataset has ${existing.cases.length} cases, snapshot has ${cases.length}`,
        );
      }
      const existingIds = this.mapExternalCaseIds(existing.cases);
      for (const item of cases) {
        if (!existingIds.has(item.caseId)) {
          throw new BadRequestException(
            `Dataset snapshot mismatch: caseId ${item.caseId} not found in dataset`,
          );
        }
      }
      return existing;
    }

    try {
      return await this.prisma.aiEvalDataset.create({
        data: {
          name,
          description: `External e2e harness dataset (${fingerprint})`,
          createdBy,
          cases: {
            create: cases.map((item) => ({
              question: redactPiiText(item.question) ?? '',
              // harness 用例没有历史回答/任务期望；空值会让 startRun 拒绝重跑。
              answer: '',
              expect: {} as any,
              expected: (item.expectedDocIds?.length
                ? item.expectedDocIds
                : undefined) as any,
              tags: (item.kind ? [item.kind] : []) as any,
              source: 'e2e',
              ...(item.requiredFacts != null
                ? { requiredFacts: item.requiredFacts as any }
                : {}),
              metadata: {
                e2eCaseId: item.caseId,
                datasetFingerprint: fingerprint,
              } as any,
            })),
          },
        },
        include: { cases: true },
      });
    } catch (err: any) {
      // 并发创建同 fingerprint 时唯一约束失败：回读已建好的那条。
      if (err?.code === 'P2002') {
        const raced = await this.prisma.aiEvalDataset.findUnique({
          where: { name },
          include: { cases: true },
        });
        if (raced) return raced;
      }
      throw err;
    }
  }

  /** AIEvalCase.metadata.e2eCaseId → 数据库 caseId（外部 id 不是主键）。 */
  private mapExternalCaseIds(
    cases: Array<{ id: string; metadata: unknown }>,
  ): Map<string, string> {
    const map = new Map<string, string>();
    for (const item of cases) {
      const meta = (item.metadata ?? null) as { e2eCaseId?: unknown } | null;
      if (meta && typeof meta.e2eCaseId === 'string') {
        map.set(meta.e2eCaseId, item.id);
      }
    }
    return map;
  }

  private defaultAnswerScore(item: ExternalEvalResultDto): number {
    return isAnswerVerdictPassing(item.answerVerdict) ? 1 : 0;
  }

  /**
   * 外部运行汇总：准确率分母只含 correct + incorrect，judge_error 单独计错误率。
   * 任务成功率字段（solved/partial/unsolved）不在这里出现。
   */
  private async buildExternalSummary(
    run: {
      id: string;
      baselineRunId: string | null;
      datasetSnapshot: unknown;
      codeVersion: string | null;
      gateMode: string | null;
      judgeSpecVersion: string | null;
      metricSpecVersion: string | null;
      datasetVersionId?: string | null;
      variableMappingVersionId?: string | null;
      scope?: string | null;
    },
    results: ExternalEvalResultDto[],
  ): Promise<Record<string, any>> {
    const counts: Record<ExternalAnswerVerdict, number> = {
      correct: 0,
      incomplete: 0,
      incorrect: 0,
      reference_gap: 0,
      missing_reference: 0,
      judge_error: 0,
    };
    const grounding: Record<string, number> = {};
    const judgeErrorKindCounts = new Map<string, number>();
    let judgeAttempted = 0;
    let judgeFailures = 0;
    for (const item of results) {
      const answerVerdict =
        normalizeExternalAnswerVerdict(item.answerVerdict) ??
        item.answerVerdict;
      counts[answerVerdict] += 1;
      const kind = item.grounding ?? 'unknown';
      grounding[kind] = (grounding[kind] ?? 0) + 1;
      // missing_reference 没有调用判官：不进判官错误率分母，也不进准确率分母。
      if (answerVerdict === 'missing_reference') {
        continue;
      }
      if (!isJudgeErrorVerdict(answerVerdict)) {
        judgeAttempted += 1;
        continue;
      }
      const errorKind = item.judgeErrorKind ?? 'unknown';
      // harness / not_applicable 没有调用过判官，不进错误率的分子分母。
      if (!(JUDGE_FAILURE_KINDS as readonly string[]).includes(errorKind)) {
        continue;
      }
      judgeAttempted += 1;
      judgeFailures += 1;
      judgeErrorKindCounts.set(
        errorKind,
        (judgeErrorKindCounts.get(errorKind) ?? 0) + 1,
      );
    }
    const judgeErrorKinds = [...judgeErrorKindCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([kind, count]) => ({ kind, count }));
    // 判官稳定性（metric spec v3）：只统计有 ≥2 次成功判定的用例；
    // 逐次判定留在 detail.json，这里只把汇总写进 summary Json。
    const agreementRows = results.filter(
      (item) => (item.judgeSuccessfulAttempts ?? 0) >= 2,
    );
    const judgeDisagreement = agreementRows.filter(
      (item) => item.judgeDisagreement === true,
    ).length;
    const unanimous = agreementRows.filter(
      (item) => item.judgeDisagreement !== true && item.judgeAgreement === 1,
    ).length;
    const judgeAgreement =
      agreementRows.length > 0
        ? Number((unanimous / agreementRows.length).toFixed(4))
        : null;
    // 答案指标族 answer_accuracy-v6（规范版本 8）：
    // - mustHaveCompleteness = correct / (correct + incomplete)
    // - mustHaveGroundedCorrectRate = correct / (correct + incomplete + incorrect)
    // - referenceGapRate = reference_gap / (可判定 + reference_gap)
    // 放行只看 must_have 判定；supportingCoverage / factCoverage /
    // omittedSupportingFactIds 仅诊断，不进放行与基线判定。
    // reference_gap / missing_reference / judge_error 都不进两个准确率分母。
    const judged = counts.correct + counts.incomplete + counts.incorrect;
    const accuracy =
      judged > 0 ? Number((counts.correct / judged).toFixed(4)) : null;
    const completenessBase = counts.correct + counts.incomplete;
    const answerCompleteness =
      completenessBase > 0
        ? Number((counts.correct / completenessBase).toFixed(4))
        : null;
    const referenceGapRate =
      judged + counts.reference_gap > 0
        ? Number(
            (counts.reference_gap / (judged + counts.reference_gap)).toFixed(4),
          )
        : null;
    // 调用过判官却一条判定都没拿到：判官整体不可用，不能让 0/0 冒充结论。
    // 全部 not_applicable / harness 时 judgeAttempted=0，不算不可用；
    // 全是 reference_gap 说明判官给出了成功判定，也不算不可用。
    const judgeUnavailable =
      judgeAttempted > 0 && judged + counts.reference_gap === 0;
    // 覆盖率：分母是本次入库条数（含跳过与不适用），零条时无定义 → null。
    const coverage =
      results.length > 0 ? Number((judged / results.length).toFixed(4)) : null;
    // 与 METRICS.md 一致：分母是实际调用过判官的判定；0 次调用时无定义。
    const judgeErrorRate =
      judgeAttempted > 0
        ? Number((judgeFailures / judgeAttempted).toFixed(4))
        : null;
    const snapshot = run.datasetSnapshot as ExternalDatasetSnapshot | null;
    // 外部运行的判官由 harness 执行：只有上报了多路 EvalScore 才算得出一致率，
    // 否则如实写 not_computable，不拿重复采样冒充模型间一致。
    const judgeModelAgreement = await this.computeRunAgreement(run.id);

    // 族随运行钉住的指标规范版本走：8 → v6（当前契约），7 → v5，
    // 6 → v4（回滚）。各族共用分层分母，但不能互相比较。
    const metricFamily = externalMetricFamilyForSpecVersion(
      run.metricSpecVersion,
    );
    // 统一运行上下文：版本组合来自同一处派生，避免报告出现
    // judgeSpecVersion=v7 + judgePromptVersion=correctness-v3 之类的漂移。
    const judgePromptVersion =
      snapshot?.judgePromptVersion ??
      judgePromptVersionForJudgeSpecVersion(run.judgeSpecVersion);
    const datasetContractVersion = datasetContractVersionOfSnapshot(
      run.datasetSnapshot,
    );
    const summary: Record<string, any> = {
      mode: 'EXTERNAL',
      // 族随数字走：消费方按它拒绝跨族相减，不用猜 accuracy 与 passRate 谁是谁。
      metricFamily,
      total: results.length,
      correct: counts.correct,
      incomplete: counts.incomplete,
      incorrect: counts.incorrect,
      referenceGap: counts.reference_gap,
      kbGapCount: counts.reference_gap,
      missingReference: counts.missing_reference,
      answerCompleteness,
      groundedCorrectRate: accuracy,
      referenceGapRate,
      judgeError: counts.judge_error,
      accuracy,
      // 已判条数 + 覆盖率：未判/跳过同样计入 total，避免「准确率很高但其实大半没判」。
      judgedCases: judged,
      coverage,
      judgeUnavailable,
      judgeErrorRate,
      judgeErrorKinds,
      judgeAgreement,
      judgeAgreementMeasured: agreementRows.length,
      judgeDisagreement,
      // 模型间一致率：派生只读，不进 accuracy / 发布证据。
      judgeModelAgreement,
      scope: run.scope ?? 'full',
      selectedCaseCount: snapshot?.cases?.length ?? null,
      answerVerdicts: counts,
      grounding,
      datasetFingerprint: snapshot?.hash ?? null,
      requiredFactsFingerprint: requiredFactsFingerprintOfSnapshot(
        run.datasetSnapshot,
      ),
      datasetContractVersion,
      codeVersion: run.codeVersion,
      gateMode: run.gateMode,
      judgeSpecVersion: run.judgeSpecVersion,
      judgePromptVersion,
      metricSpecVersion: run.metricSpecVersion,
      datasetVersionId: run.datasetVersionId ?? null,
      variableMappingVersionId: run.variableMappingVersionId ?? null,
      baselineRunId: run.baselineRunId,
    };

    if (metricFamily === EXTERNAL_METRIC_FAMILY) {
      // answer_accuracy-v6（spec 8）：
      // 放行指标只按 must_have 判定；complete/incomplete 已由 correctness-v5
      // 按 must_have 给出，因此与 answerCompleteness/groundedCorrectRate 同分母。
      const diagnostics = this.externalV6Diagnostics(results, snapshot);
      summary.mustHaveCompleteness = answerCompleteness;
      summary.mustHaveGroundedCorrectRate = accuracy;
      summary.hitAt3 = diagnostics.hitAt3;
      summary.supportingCoverage = diagnostics.supportingCoverage;
      summary.factCoverage = diagnostics.factCoverage;
      summary.omittedSupportingFactIds = diagnostics.omittedSupportingFactIds;
    }

    if (!run.baselineRunId) return summary;

    const baselineLookup = await this.loadAnswerBaseline(
      run.baselineRunId,
      summary.requiredFactsFingerprint,
      metricFamily,
      {
        datasetContractVersion,
        judgeSpecVersion: run.judgeSpecVersion,
        judgePromptVersion,
      },
    );
    if (!baselineLookup) return summary;
    if ('incomparableReason' in baselineLookup) {
      return {
        ...summary,
        baselineIncomparableReason: baselineLookup.incomparableReason,
      };
    }

    return {
      ...summary,
      ...this.buildAnswerComparison(results, baselineLookup.baseline),
    };
  }

  /**
   * answer_accuracy-v6 的诊断指标与检索命中（不进放行/基线判定）。
   * - supportingCoverage / factCoverage：分母为已判定用例（correct/incomplete/incorrect）
   *   的契约事实；分母为 0 时写 null（报告显示 N/A）。
   * - omittedSupportingFactIds：逐用例可见，来自 correctness-v5 判官尝试。
   * - hitAt3：有 expectedDocIds 且上报了 retrievalEvidence 的用例，前 3 条来源命中。
   */
  private externalV6Diagnostics(
    results: ExternalEvalResultDto[],
    snapshot: ExternalDatasetSnapshot | null,
  ): {
    hitAt3: number | null;
    supportingCoverage: number | null;
    factCoverage: number | null;
    omittedSupportingFactIds: Array<{ caseId: string; factIds: string[] }>;
  } {
    const caseById = new Map<
      string,
      ExternalDatasetSnapshot['cases'][number]
    >();
    for (const item of snapshot?.cases ?? []) {
      caseById.set(item.caseId, item);
    }
    const equivalentGroups: string[][] = [
      ['coupon-rules', 'coupon-faq'],
      ['order-troubleshooting', 'order-management'],
    ];
    const expandExpected = (expectedDocIds: string[]): Set<string> => {
      const expected = new Set(expectedDocIds);
      for (const group of equivalentGroups) {
        if (group.some((docId) => expected.has(docId))) {
          for (const docId of group) expected.add(docId);
        }
      }
      return expected;
    };
    const factIdsOf = (value: unknown): string[] =>
      Array.isArray(value)
        ? [...new Set(value.filter((v): v is string => typeof v === 'string'))]
        : [];

    let supportingTotal = 0;
    let supportingCovered = 0;
    let factTotal = 0;
    let factCovered = 0;
    let hitEligible = 0;
    let hitCount = 0;
    const omittedSupportingFactIds: Array<{
      caseId: string;
      factIds: string[];
    }> = [];

    for (const item of results) {
      const attempts = item.judgeAttempts ?? [];
      const omitted = new Set<string>();
      const missing = new Set<string>();
      const gaps = new Set<string>();
      for (const attempt of attempts) {
        for (const id of factIdsOf(attempt.omittedSupportingFactIds)) {
          omitted.add(id);
        }
        for (const id of factIdsOf(attempt.missingFactIds)) missing.add(id);
        for (const id of factIdsOf(attempt.gapFactIds)) gaps.add(id);
      }
      if (omitted.size > 0) {
        omittedSupportingFactIds.push({
          caseId: item.caseId,
          factIds: [...omitted].sort(),
        });
      }

      const snapshotCase = caseById.get(item.caseId);
      const expectedDocIds = snapshotCase?.expectedDocIds ?? [];
      const evidence = item.retrievalEvidence;
      if (expectedDocIds.length > 0 && evidence) {
        hitEligible += 1;
        const expected = expandExpected(expectedDocIds);
        const hit = evidence.chunks
          .slice(0, 3)
          .some((chunk) => expected.has(chunk.documentId));
        if (hit) hitCount += 1;
      }

      const answerVerdict =
        normalizeExternalAnswerVerdict(item.answerVerdict) ??
        item.answerVerdict;
      const judged =
        answerVerdict === 'correct' ||
        answerVerdict === 'incomplete' ||
        answerVerdict === 'incorrect';
      if (!judged) continue;
      const facts = Array.isArray(snapshotCase?.requiredFacts)
        ? (snapshotCase!.requiredFacts as Array<Record<string, unknown>>)
        : [];
      if (facts.length === 0) continue;
      const v2 = facts.every(
        (fact) =>
          fact &&
          typeof fact === 'object' &&
          (fact.essentiality === 'must_have' ||
            fact.essentiality === 'supporting'),
      );
      if (!v2) continue;
      // incomplete 但既没有 missing 也没有 gap 记录时，无法逐条归因：
      // 保守地按全部未覆盖计，避免把未知情况算成已覆盖。
      const unattributedIncomplete =
        answerVerdict === 'incomplete' && missing.size === 0 && gaps.size === 0;
      for (const fact of facts) {
        const factId = typeof fact.factId === 'string' ? fact.factId : '';
        const supporting = fact.essentiality === 'supporting';
        let covered = false;
        if (answerVerdict === 'correct') {
          covered = !omitted.has(factId);
        } else if (answerVerdict === 'incomplete') {
          covered =
            !unattributedIncomplete &&
            !missing.has(factId) &&
            !gaps.has(factId) &&
            !omitted.has(factId);
        } else {
          covered = false;
        }
        factTotal += 1;
        if (covered) factCovered += 1;
        if (supporting) {
          supportingTotal += 1;
          if (covered) supportingCovered += 1;
        }
      }
    }

    const ratioOrNull = (covered: number, total: number): number | null =>
      total > 0 ? Number((covered / total).toFixed(4)) : null;
    return {
      hitAt3: ratioOrNull(hitCount, hitEligible),
      supportingCoverage: ratioOrNull(supportingCovered, supportingTotal),
      factCoverage: ratioOrNull(factCovered, factTotal),
      omittedSupportingFactIds,
    };
  }

  private async loadAnswerBaseline(
    runId: string,
    currentFactsFingerprint: string | null,
    metricFamily: string,
    currentContext?: {
      datasetContractVersion: EvalRequiredFactsContractVersion;
      judgeSpecVersion: string | null;
      judgePromptVersion: string | null;
    },
  ): Promise<
    { baseline: AnswerBaselineSnapshot } | { incomparableReason: string } | null
  > {
    const baseline = await this.prisma.aiEvalRun.findUnique({
      where: { id: runId },
      select: {
        summary: true,
        judgeSpecVersion: true,
        datasetSnapshot: true,
        results: { select: { caseId: true, answerVerdict: true } },
      },
    });
    if (!baseline) return null;
    const summary = (baseline.summary ?? {}) as Record<string, any>;
    // 跨族/旧口径对比会拿两套分母相减，统一拒绝并给出可读原因。
    // 缺 metricFamily 的历史运行无法证明与当前口径同源，按旧口径处理。
    const baselineFamily =
      typeof summary.metricFamily === 'string'
        ? summary.metricFamily
        : 'unknown';
    if (baselineFamily !== metricFamily) {
      const reason = `cross-family comparison: ${metricFamily} vs ${baselineFamily}`;
      this.logger.warn(
        `[eval] baseline ${runId}: ${reason}; skip answer comparison`,
      );
      return { incomparableReason: reason };
    }
    // requiredFacts 契约（v5/v6 口径）才引入的参照；旧族 v4 保持原比较行为。
    const factsContractFamily =
      metricFamily === EXTERNAL_METRIC_FAMILY ||
      metricFamily === EXTERNAL_METRIC_FAMILY_V5;
    if (factsContractFamily && currentContext) {
      const baselineContractVersion =
        typeof summary.datasetContractVersion === 'string'
          ? summary.datasetContractVersion
          : datasetContractVersionOfSnapshot(baseline.datasetSnapshot);
      if (currentContext.datasetContractVersion !== baselineContractVersion) {
        const reason =
          `datasetContractVersion mismatch: ` +
          `${currentContext.datasetContractVersion} vs ${baselineContractVersion}; ` +
          'the fact contract changed and results are not comparable';
        this.logger.warn(
          `[eval] baseline ${runId}: ${reason}; skip answer comparison`,
        );
        return { incomparableReason: reason };
      }
      const baselineFactsFingerprint = requiredFactsFingerprintOfSnapshot(
        baseline.datasetSnapshot,
      );
      if (currentFactsFingerprint !== baselineFactsFingerprint) {
        const reason =
          `requiredFacts fingerprint mismatch: ` +
          `${currentFactsFingerprint ?? 'unknown'} vs ` +
          `${baselineFactsFingerprint ?? 'unknown'}; ` +
          'the required facts changed and results are not comparable';
        this.logger.warn(
          `[eval] baseline ${runId}: ${reason}; skip answer comparison`,
        );
        return { incomparableReason: reason };
      }
      const baselineSpec =
        typeof baseline.judgeSpecVersion === 'string'
          ? baseline.judgeSpecVersion
          : typeof summary.judgeSpecVersion === 'string'
            ? summary.judgeSpecVersion
            : null;
      const baselinePrompt =
        typeof summary.judgePromptVersion === 'string'
          ? summary.judgePromptVersion
          : judgePromptVersionForJudgeSpecVersion(baselineSpec);
      const currentPrompt =
        currentContext.judgePromptVersion ??
        judgePromptVersionForJudgeSpecVersion(currentContext.judgeSpecVersion);
      if (
        currentPrompt &&
        baselinePrompt &&
        currentPrompt !== baselinePrompt
      ) {
        const reason =
          `judgePromptVersion mismatch: ${currentPrompt} vs ${baselinePrompt}; ` +
          'the judge prompt changed and results are not comparable';
        this.logger.warn(
          `[eval] baseline ${runId}: ${reason}; skip answer comparison`,
        );
        return { incomparableReason: reason };
      }
      if (
        currentContext.judgeSpecVersion &&
        baselineSpec &&
        currentContext.judgeSpecVersion !== baselineSpec
      ) {
        const reason =
          `judgeSpecVersion mismatch: ${currentContext.judgeSpecVersion} vs ` +
          `${baselineSpec}; the judge input spec changed and results are not comparable`;
        this.logger.warn(
          `[eval] baseline ${runId}: ${reason}; skip answer comparison`,
        );
        return { incomparableReason: reason };
      }
    }
    const verdictByCase = new Map<string, string | null>();
    for (const item of baseline.results) {
      verdictByCase.set(item.caseId, item.answerVerdict);
    }
    return {
      baseline: {
        accuracy:
          typeof summary.accuracy === 'number' ? summary.accuracy : null,
        verdictByCase,
      },
    };
  }

  private buildAnswerComparison(
    results: ExternalEvalResultDto[],
    baseline: AnswerBaselineSnapshot,
  ): Record<string, any> {
    // 只有「判过」的两端才有可比性：judge_error / null 既不是通过也不是失败，
    // 拿来对比会把判官故障记成回归（或修复），污染 newFailures/fixed。
    const isDecided = (verdict: string | null | undefined): boolean =>
      isAnswerVerdictDecided(verdict);
    const isPassing = (verdict: string | null | undefined): boolean =>
      isAnswerVerdictPassing(verdict);

    let newFailures = 0;
    let fixed = 0;
    for (const item of results) {
      const previous = baseline.verdictByCase.get(item.caseId);
      if (!isDecided(previous) || !isDecided(item.answerVerdict)) continue;
      const wasCorrect = isPassing(previous);
      const isCorrect = isPassing(item.answerVerdict);
      if (wasCorrect && !isCorrect) newFailures += 1;
      if (!wasCorrect && isCorrect) fixed += 1;
    }
    const judged = results.filter((item) =>
      isDecided(item.answerVerdict),
    ).length;
    const correct = results.filter((item) =>
      isPassing(item.answerVerdict),
    ).length;
    const accuracy = judged > 0 ? Number((correct / judged).toFixed(4)) : null;
    const delta =
      accuracy !== null && baseline.accuracy !== null
        ? Number((accuracy - baseline.accuracy).toFixed(4))
        : null;
    return {
      baselineAccuracy: baseline.accuracy,
      delta,
      newFailures,
      fixed,
    };
  }

  /**
   * 由 BullMQ processor 调用（也可直接调用，便于测试/手动重放）。
   *
   * 幂等保护：只有 RUNNING 的 run 会执行；重复投递、已取消、已终态的
   * run 直接返回。每条用例判分前后都会重读状态，取消后不再处理剩余用例。
   */
  async executeRun(runId: string): Promise<void> {
    const run = await this.prisma.aiEvalRun.findUnique({
      where: { id: runId },
      include: {
        dataset: { include: { cases: { where: { isDeleted: false } } } },
      },
    });
    if (!run) return;
    // EXTERNAL run 的结果由 harness 通过接口写入，队列重跑会覆盖判定口径。
    if (run.mode === 'EXTERNAL') return;
    if (run.status !== 'RUNNING') return;

    // 执行者指纹由消费 job 的进程写入：创建 run 和执行 run 可能是两个进程，
    // 只有这里记的才是「谁真正跑的」。历史 run 该列为 NULL。
    const executor = buildExecutorFingerprint({
      codeVersion: resolveEvalCodeVersion(),
    });
    await this.prisma.aiEvalRun.update({
      where: { id: runId },
      data: { executor: executor as unknown as Prisma.InputJsonValue },
    });
    this.logger.log(
      `[eval] run ${runId} executor host=${executor.host} pid=${executor.pid} container=${executor.container} env=${executor.envSource}`,
    );

    const mode: EvalMode = run.mode === 'LIVE' ? 'LIVE' : 'STORED';
    // 对比对象在 startRun 时就写进了 run（含显式 null = 不对比）；
    // 执行期不得回退到后来 promote 的基线，否则同一 run 的 delta 不可复现。
    const baselineRunId = run.baselineRunId ?? null;
    const baseline = baselineRunId
      ? await this.loadBaseline(baselineRunId)
      : null;

    let solved = 0;
    let partial = 0;
    let unsolved = 0;
    let budgetExceeded = false;
    // 判官失败与「回答错误」分账：失败条数单独累计，不落进 unsolved 分母。
    let judgeErrors = 0;
    const judgeErrorKinds: Record<string, number> = {};
    // 执行失败（LIVE 链路自身挂了）同理单独累计，类别只有 live_call。
    let executionErrors = 0;
    const executionErrorKinds: Record<string, number> = {};
    let consecutiveJudgeFailures = 0;
    const judgeFailureCircuit = resolveJudgeFailureCircuit();
    // 多判官派发统计：按 evaluator version 累计尝试/成功/失败。
    // 无生效指派时保持为空，摘要不新增任何键。
    const evaluatorStats = new Map<string, EvaluatorAttemptStats>();
    const caseVerdicts: CaseVerdict[] = [];
    const usage = this.createUsageAccumulator(run.judgeModel);
    try {
      for (const item of run.dataset.cases) {
        // 进入下一条用例前先看状态：取消后不再发起新的 AI/judge 调用。
        if (!(await this.ensureRunning(runId, usage))) return;

        // 预算护栏：用「题目 + 历史回答 + 固定 prompt 开销」预估本条成本。
        // LIVE 模式跑之前拿不到实际回答，只能用用例里保存的回答做代理。
        const caseEstimate = estimateEvalCaseTokens(item.question, item.answer);
        // 预算检查只在用例边界执行：不打断跑到一半的用例，避免半条结果。
        // 有真实样本后用移动平均预测，没有则回退本条估算。
        const nextCaseTokens = this.predictNextCaseTokens(
          usage,
          caseEstimate.totalTokens,
        );
        if (
          usage.budget > 0 &&
          usage.estimatedTokens + nextCaseTokens > usage.budget
        ) {
          budgetExceeded = true;
          this.logger.warn(
            `[eval] run ${runId} token budget exceeded: used=${usage.estimatedTokens}, next=${caseEstimate.totalTokens}, budget=${usage.budget}`,
          );
          break;
        }

        const started = Date.now();
        const expectTask = this.resolveExpectation(item);

        // STORED：复用用例里保存的历史回答（原有行为）。
        // LIVE：真实调用 AI 客服链路，拿到实际回答后再判分。
        let answer = item.answer;
        let actualAnswer: string | null = null;
        let pendingConfirm: Record<string, any> | null = null;
        let traceId: string | null = null;
        // 检索证据只对 LIVE 有：STORED 复用的是历史回答，当时的检索现场已不可得。
        // undefined 表示不写该列（SQL NULL），保留历史行「未记录」的语义。
        let retrievalEvidence: Prisma.InputJsonValue | undefined;
        let liveSources: RagCitation[] = [];
        let liveError: string | null = null;

        // 采集器按用例创建：本条实测值要作为下一条预算预测的样本。
        // 建在 try 外面：调用抛错时也要把「调过但不可得」记进账本。
        const chatUsage =
          mode === 'LIVE' ? new LlmUsageCollector('chat') : null;

        if (mode === 'LIVE') {
          try {
            const live = await this.runLiveCase(
              runId,
              item.id,
              item.question,
              chatUsage!,
            );
            answer = live.answer;
            actualAnswer = live.answer;
            pendingConfirm = live.pendingConfirm;
            liveSources = live.sources;
            retrievalEvidence = buildRetrievalEvidence(
              live.sources,
              live.retrievalMeta,
            ) as unknown as Prisma.InputJsonValue;
            // 评测链路 trace 以 source=evaluation 落库，result.trace_id 回链到它；
            // 写入失败（TraceService 兜底返回 null）时如实留 null，不伪造 id。
            traceId = live.traceId ?? null;
          } catch (err: any) {
            // 单条用例的 AI 故障不拖垮整次评测：执行错误单独记账并继续下一条。
            liveError = String(err?.message ?? err).slice(0, 200);
            // testChat 在失败前若已落 trace，会把 traceId 挂在错误上。
            if (typeof err?.traceId === 'string') traceId = err.traceId;
            this.logger.warn(
              `[eval] live case ${item.id} failed in run ${runId}: ${liveError}`,
            );
          }
          addUsageSnapshot(usage.real.chat, chatUsage!.snapshot());
        }

        let verdict: {
          verdict: TaskJudgeResult['verdict'];
          score: number;
          reason: string;
          judgeModel: string | null;
          judgeVendor: string | null;
          vendorIndependent: boolean | null;
          rawOutput?: string | null;
          rawTruncated?: boolean;
          usage?: LlmUsageSnapshot;
        } | null = null;
        let judgeError: {
          kind: JudgeErrorKind;
          message: string;
          rawOutput: string | null;
          rawTruncated: boolean;
        } | null = null;

        // 执行失败的有没拿到回答，判官没东西可判：跳过判官，直接留痕。
        if (!liveError) {
          try {
            verdict = await this.judge.judge({
              question: item.question,
              answer,
              expectTask: expectTask as any,
              pendingConfirm,
            });
            consecutiveJudgeFailures = 0;
            addUsageSnapshot(usage.real.judge, verdict?.usage);
          } catch (err) {
            // 原始输出只挂在异常字段上（不进 message/日志），这里原样取出，
            // 由落库入口统一截断与脱敏。
            const failure =
              err instanceof JudgeFailureError ? (err.rawOutput ?? null) : null;
            judgeError = {
              kind: this.judgeErrorKindOf(err),
              message: String((err as any)?.message ?? err).slice(0, 200),
              rawOutput: failure,
              rawTruncated:
                err instanceof JudgeFailureError
                  ? Boolean(err.rawTruncated)
                  : false,
            };
            this.logger.warn(
              `[eval] judge failed for case ${item.id} in run ${runId} (${judgeError.kind}): ${judgeError.message}`,
            );
          }
        }

        // 规则派发：只有存在生效指派时才额外调用判官并写 EvalScore；
        // 无规则/无指派时这里立即返回，既有单判官路径逐字不变。
        if (!liveError) {
          await this.runAssignmentJudgements({
            runId,
            caseId: item.id,
            answer,
            caseFields: this.dispatchCaseFields(item),
            sources: liveSources,
            stats: evaluatorStats,
          });
        }

        // 已经发生的 AI/judge 调用要计入本 run；LIVE 用实际回答修正估算。
        this.addUsage(
          usage,
          estimateEvalCaseTokens(item.question, actualAnswer ?? answer),
        );
        // 本条实测值作为后续预算预测的样本；没有真实用量就不更新平均值。
        this.recordRealSample(
          usage,
          (chatUsage?.snapshot().totalTokens ?? 0) +
            (verdict?.usage?.totalTokens ?? 0),
        );

        // 判分期间可能已被取消：取消后丢弃这条结果，不再写库。
        if (!(await this.ensureRunning(runId, usage))) return;

        if (liveError) {
          executionErrors += 1;
          executionErrorKinds.live_call =
            (executionErrorKinds.live_call ?? 0) + 1;
          // 执行失败既不进 unsolved，也不写 AiScore：这是系统故障，不是回答错了。
          await this.prisma.aiEvalResult.create({
            data: {
              runId,
              caseId: item.id,
              verdict: null,
              score: null,
              reason: `execution_error: live_call: ${liveError}`.slice(0, 300),
              actualAnswer,
              judgeModel: null,
              judgeVendor: null,
              vendorIndependent: null,
              traceId,
              latencyMs: Date.now() - started,
              retrievalEvidence,
            },
          });
          continue;
        }

        if (judgeError) {
          judgeErrors += 1;
          judgeErrorKinds[judgeError.kind] =
            (judgeErrorKinds[judgeError.kind] ?? 0) + 1;
          consecutiveJudgeFailures += 1;
          // 留痕但不判分：verdict/score 留空，不写 AiScore，
          // 否则判官故障会被当成一次「回答错了」进准确率分母。
          await this.writeResultWithAttempts(
            {
              runId,
              caseId: item.id,
              verdict: null,
              score: null,
              reason: `judge_error: ${judgeError.message}`.slice(0, 300),
              judgeErrorKind: judgeError.kind,
              actualAnswer,
              judgeModel: null,
              judgeVendor: null,
              vendorIndependent: null,
              traceId,
              latencyMs: Date.now() - started,
              retrievalEvidence,
            },
            [
              this.judgeAttemptRow({
                runId,
                caseId: item.id,
                source: 'task',
                attemptIndex: 0,
                // 有输出但解析不出才是 parse_failed；调用/网络失败没有原文。
                outcome:
                  judgeError.kind === 'output_format'
                    ? 'parse_failed'
                    : 'call_error',
                errorKind: judgeError.kind,
                rawOutput: judgeError.rawOutput,
                rawTruncated: judgeError.rawTruncated,
                judgeVersion: run.judgeSpecVersion,
              }),
            ],
          );
          if (consecutiveJudgeFailures >= judgeFailureCircuit) {
            throw new JudgeCircuitOpenError(
              consecutiveJudgeFailures,
              judgeError.message,
            );
          }
          continue;
        }
        if (!verdict) {
          // 两种失败都已 continue；走到这里还没有判定，说明分支写漏了。
          throw new Error(
            `eval case ${item.id} produced neither verdict nor error`,
          );
        }

        if (verdict.verdict === 'solved') solved += 1;
        else if (verdict.verdict === 'partial') partial += 1;
        else unsolved += 1;
        caseVerdicts.push({ caseId: item.id, verdict: verdict.verdict });

        const result = await this.writeResultWithAttempts(
          {
            runId,
            caseId: item.id,
            verdict: verdict.verdict,
            score: verdict.score,
            reason: verdict.reason,
            actualAnswer,
            judgeModel: verdict.judgeModel ?? null,
            judgeVendor: verdict.judgeVendor ?? null,
            vendorIndependent: verdict.vendorIndependent ?? null,
            traceId,
            latencyMs: Date.now() - started,
            retrievalEvidence,
          },
          [
            this.judgeAttemptRow({
              runId,
              caseId: item.id,
              source: 'task',
              attemptIndex: 0,
              outcome: 'success',
              verdict: verdict.verdict,
              score: verdict.score,
              rawOutput: verdict.rawOutput,
              rawTruncated: verdict.rawTruncated,
              judgeVersion: run.judgeSpecVersion,
            }),
          ],
        );

        // 统一评分：评测结果同时落一条 AiScore，供 trace 详情和质量趋势复用。
        await this.prisma.aiScore
          .create({
            data: {
              traceId,
              conversationId: null,
              messageId: null,
              source: 'LLM',
              // 评测分是 0..1 连续分；分诊分是 0/1 判定，两者不能混读。
              valueKind: 'graded',
              value: verdict.score,
              stringValue: verdict.verdict,
              comment: verdict.reason.slice(0, 500),
              metadata: {
                evalRunId: runId,
                evalResultId: result.id,
                caseId: item.id,
                judgeModel: verdict.judgeModel ?? null,
                judgeVendor: verdict.judgeVendor ?? null,
              },
            },
          })
          .catch((err) =>
            this.logger.warn(
              `[eval] score write failed for result ${result.id}: ${err?.message ?? err}`,
            ),
          );
      }

      // 预算超限：停止后续用例并落 FAILED。条件更新保证 CANCELLED 优先。
      if (budgetExceeded) {
        usage.exceeded = true;
        const failed = await this.prisma.aiEvalRun.updateMany({
          where: { id: runId, status: 'RUNNING' },
          data: {
            status: 'FAILED',
            finishedAt: new Date(),
            summary: {
              mode,
              baselineRunId,
              error: 'token budget exceeded',
              failureCategory: 'budget',
              // 预算中断同样是「跑到一半停」，已判分与失败条数要一起留下。
              total: run.dataset.cases.length,
              solved,
              partial,
              unsolved,
              judgeErrors,
              judgeErrorKinds,
              executionError: executionErrors,
              executionErrorKinds,
              ...this.assignmentSummaryFields(evaluatorStats),
              usage: this.buildUsageSummary(usage),
            },
          },
        });
        if (failed.count === 0) await this.ensureRunning(runId, usage);
        return;
      }

      const total = run.dataset.cases.length;
      const passRate = total > 0 ? Number((solved / total).toFixed(3)) : 0;
      // 一致率是派生只读指标：只在多判官路径额外查询，缺指派时不写。
      const judgeModelAgreement =
        evaluatorStats.size > 0
          ? await this.computeRunAgreement(runId)
          : undefined;
      // 连续失败熔断只覆盖「连续 N 条」；用例数少于阈值且全部失败时，
      // 这里仍可能走到完成分支。没有任何有效判定就必须 FAILED。
      const judged = solved + partial + unsolved;
      const judgeUnavailable = total > 0 && judged === 0 && judgeErrors > 0;
      // 条件更新：若最后一条用例期间被取消，不要把 CANCELLED 覆盖回 COMPLETED。
      const completed = await this.prisma.aiEvalRun.updateMany({
        where: { id: runId, status: 'RUNNING' },
        data: {
          status: judgeUnavailable ? 'FAILED' : 'COMPLETED',
          finishedAt: new Date(),
          // 内部 run 也留快照：没有它，两次内部运行的分数无法归因到同一套题。
          datasetSnapshot: {
            hash: snapshotHashOfCaseIds(run.dataset.cases.map((c) => c.id)),
            cases: [...run.dataset.cases.map((c) => c.id)].sort(),
          },
          codeVersion: resolveEvalCodeVersion(),
          // 有执行失败才写类别；COMPLETED 但仍可据此筛出「带系统故障的运行」。
          executionErrorKind: executionErrors > 0 ? 'live_call' : null,
          summary: this.buildSummary({
            mode,
            baselineRunId,
            total,
            solved,
            partial,
            unsolved,
            judgeErrors,
            judgeErrorKinds,
            executionErrors,
            executionErrorKinds,
            passRate,
            caseVerdicts,
            baseline,
            usage,
            judgeUnavailable,
            failureCategory: judgeUnavailable ? 'judge_unavailable' : undefined,
            ...this.assignmentSummaryFields(
              evaluatorStats,
              judgeModelAgreement,
            ),
          }),
        },
      });
      if (completed.count === 0) await this.ensureRunning(runId, usage);
      else if (!judgeUnavailable)
        await this.advancePendingVerificationSafe(
          runId,
          INTERNAL_METRIC_FAMILY,
        );
    } catch (err: any) {
      // 条件更新：取消优先于失败，避免把 CANCELLED 覆盖成 FAILED。
      await this.prisma.aiEvalRun
        .updateMany({
          where: { id: runId, status: 'RUNNING' },
          data: {
            status: 'FAILED',
            finishedAt: new Date(),
            // 失败也要说清「已经判了多少」：只剩一行 error 时，
            // 没人分得出是开跑就挂还是跑到一半崩的。
            summary: {
              ...this.buildSummary({
                mode,
                baselineRunId,
                total: run.dataset.cases.length,
                solved,
                partial,
                unsolved,
                judgeErrors,
                judgeErrorKinds,
                executionErrors,
                executionErrorKinds,
                passRate:
                  run.dataset.cases.length > 0
                    ? Number((solved / run.dataset.cases.length).toFixed(3))
                    : 0,
                caseVerdicts,
                baseline,
                usage,
                failureCategory:
                  err instanceof JudgeCircuitOpenError
                    ? 'judge_unavailable'
                    : 'unhandled',
                ...this.assignmentSummaryFields(evaluatorStats),
              }),
              error: String(err?.message ?? err).slice(0, 300),
            },
          },
        })
        .catch((updateErr) =>
          this.logger.error(
            `Eval run ${runId} FAILED update failed: ${updateErr?.message ?? updateErr}`,
          ),
        );
      throw err;
    } finally {
      // 运行结束（完成/取消/失败）即释放节流状态，避免 Map 随 run 累积。
      this.lastHeartbeatAt.delete(runId);
    }
  }

  /**
   * 过滤/派发使用的用例字段：metadata 摊平到顶层，再补上评测必读字段。
   * 与变量映射的 `case.*` 取值保持同一来源，避免过滤与判官输入看到两套用例。
   */
  private dispatchCaseFields(item: {
    question: string;
    expectedAnswer?: string | null;
    requiredFacts?: unknown;
    expected?: unknown;
    tags?: unknown;
    metadata?: unknown;
    source?: string | null;
  }): Record<string, unknown> {
    const metadata =
      item.metadata &&
      typeof item.metadata === 'object' &&
      !Array.isArray(item.metadata)
        ? (item.metadata as Record<string, unknown>)
        : {};
    const expectedDocIds = Array.isArray(item.expected)
      ? item.expected
      : Array.isArray(metadata.expectedDocIds)
        ? metadata.expectedDocIds
        : [];
    return {
      ...metadata,
      question: item.question,
      expectedAnswer: item.expectedAnswer ?? null,
      requiredFacts: item.requiredFacts ?? null,
      expectedDocIds: expectedDocIds.filter(
        (docId): docId is string =>
          typeof docId === 'string' && docId.trim().length > 0,
      ),
      tags: item.tags ?? null,
      source: item.source ?? null,
    };
  }

  /**
   * 对一条用例执行规则派发出来的判官指派。
   *
   * 每个指派独立执行与留痕：某个指派失败只累计失败计数，不抛出、
   * 不阻塞其他指派，也不改变本次运行的终态。
   */
  private async runAssignmentJudgements(input: {
    runId: string;
    caseId: string;
    answer: string;
    caseFields: Record<string, unknown>;
    /** LIVE 回答实际引用的来源；STORED 没有检索现场。 */
    sources?: RagCitation[];
    stats: Map<string, EvaluatorAttemptStats>;
  }): Promise<void> {
    let dispatches;
    try {
      dispatches = await this.dispatch.resolve({
        runId: input.runId,
        caseId: input.caseId,
        runSource: 'INTERNAL',
        caseMetadata: input.caseFields,
      });
    } catch (err: any) {
      // 规则解析失败不影响主判官结论：记录后按无指派处理。
      this.logger.warn(
        `[eval] rule dispatch failed for case ${input.caseId}: ${err?.message ?? err}`,
      );
      return;
    }

    for (const rule of dispatches) {
      if (rule.status !== 'dispatched') continue;
      for (const assignment of rule.assignments) {
        const evaluatorVersionId = assignment.evaluatorVersionId;
        const stat = input.stats.get(evaluatorVersionId) ?? {
          attempts: 0,
          success: 0,
          failed: 0,
          failedKinds: {},
        };
        stat.attempts += 1;
        input.stats.set(evaluatorVersionId, stat);

        const rawMapping = assignment.evaluatorVersion.variableMapping;
        const resultFields: Record<string, unknown> = { answer: input.answer };
        // v8：契约必答事实缺失时零模型调用标 missing_reference，不混入判官失败。
        if (
          isV8JudgeInputMapping(rawMapping) &&
          !hasNonEmptyRequiredFacts(input.caseFields.requiredFacts)
        ) {
          stat.failed += 1;
          stat.failedKinds.missing_reference =
            (stat.failedKinds.missing_reference ?? 0) + 1;
          this.logger.warn(
            `[eval] requiredFacts missing for case ${input.caseId} ` +
              `assignment ${assignment.assignmentId}; marked missing_reference`,
          );
          continue;
        }
        if (isEvidenceJudgeInputMapping(rawMapping)) {
          const expectedDocIds = Array.isArray(input.caseFields.expectedDocIds)
            ? (input.caseFields.expectedDocIds as unknown[]).filter(
                (docId): docId is string =>
                  typeof docId === 'string' && docId.trim().length > 0,
              )
            : [];
          const sources = input.sources ?? [];
          const citedChunkIds = sources
            .map((source) => source.chunkId)
            .filter(
              (chunkId): chunkId is string =>
                typeof chunkId === 'string' && chunkId.trim().length > 0,
            );
          const citedDocIds = sources
            .map((source) => source.docId)
            .filter(
              (docId): docId is string =>
                typeof docId === 'string' && docId.trim().length > 0,
            );
          const resolution = this.rag
            ? await resolveJudgeEvidence(this.rag, {
                expectedDocIds,
                citedChunkIds,
                citedDocIds,
              })
            : {
                golden: [],
                cited: [],
                goldenRequested: expectedDocIds.length > 0,
                missingCitedSources:
                  citedChunkIds.length +
                  (expectedDocIds.length === 0 ? citedDocIds.length : 0),
              };
          if (resolution.goldenRequested && resolution.golden.length === 0) {
            stat.failed += 1;
            stat.failedKinds.evidence_unavailable =
              (stat.failedKinds.evidence_unavailable ?? 0) + 1;
            this.logger.warn(
              `[eval] golden evidence unavailable for case ${input.caseId} ` +
                `assignment ${assignment.assignmentId}`,
            );
            continue;
          }
          resultFields.referenceSources = resolution.golden;
          resultFields.citedSources = resolution.cited;
          resultFields.missingCitedSources = resolution.missingCitedSources;
        }

        let judgeInput: string;
        try {
          judgeInput = buildJudgeInputFromMapping(
            // 未显式声明映射的版本沿用内置 v5：与现有判官输入逐字节一致。
            rawMapping ?? BUILTIN_JUDGE_INPUT_MAPPING,
            {
              case: input.caseFields,
              result: resultFields,
            },
          ).input;
        } catch (err: any) {
          stat.failed += 1;
          this.logger.warn(
            `[eval] judge input mapping failed for case ${input.caseId} ` +
              `assignment ${assignment.assignmentId}: ${err?.message ?? err}`,
          );
          continue;
        }

        const outcome = await this.assignments.run({
          runId: input.runId,
          caseId: input.caseId,
          ruleId: rule.ruleId,
          assignmentId: assignment.assignmentId,
          evaluatorVersion: {
            id: assignment.evaluatorVersion.id,
            promptTemplate: assignment.evaluatorVersion.promptTemplate,
            model: assignment.evaluatorVersion.model,
            vendor: assignment.evaluatorVersion.vendor,
            modelParams: assignment.evaluatorVersion.modelParams,
            outputDefinition: assignment.evaluatorVersion.outputDefinition,
          },
          input: judgeInput,
        });
        if (outcome.status === 'scored') stat.success += 1;
        else {
          stat.failed += 1;
          stat.failedKinds[outcome.kind] =
            (stat.failedKinds[outcome.kind] ?? 0) + 1;
        }
      }
    }
  }

  /** 按 evaluator 汇总尝试/成功/失败；无指派时返回空数组。 */
  private buildEvaluatorStats(
    stats: Map<string, EvaluatorAttemptStats>,
  ): EvaluatorStatSummary[] {
    return [...stats.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([evaluatorVersionId, stat]) => ({
        evaluatorVersionId,
        attempts: stat.attempts,
        success: stat.success,
        failed: stat.failed,
        ...(Object.keys(stat.failedKinds).length > 0
          ? { failedKinds: { ...stat.failedKinds } }
          : {}),
        status: stat.success > 0 ? 'available' : 'unavailable',
      }));
  }

  /** 由本次运行的 EvalScore 计算模型间一致率；查询失败按不可计算处理。 */
  private async computeRunAgreement(
    runId: string,
  ): Promise<JudgeModelAgreement> {
    try {
      const rows = await this.scores.listForAgreement(runId);
      return computeModelAgreement(
        rows.map((row) => ({
          ...row,
          outputDefinition: row.evaluatorVersion?.outputDefinition,
        })),
      );
    } catch (err: any) {
      this.logger.warn(
        `[eval] model agreement computation failed for run ${runId}: ${err?.message ?? err}`,
      );
      return notComputableAgreement();
    }
  }

  /**
   * 决定摘要里是否出现多判官字段：无生效指派时返回空对象，
   * 保证既有单判官运行的 summary 逐字不变。
   */
  private assignmentSummaryFields(
    stats: Map<string, EvaluatorAttemptStats>,
    agreement?: JudgeModelAgreement,
  ): Record<string, any> {
    const evaluatorStats = this.buildEvaluatorStats(stats);
    if (evaluatorStats.length === 0) return {};
    return {
      evaluatorStats,
      judgeModelAgreement: agreement ?? notComputableAgreement(),
    };
  }

  /**
   * 构造一条判官尝试留痕行。所有落库路径都必须经过这里：
   * 截断与脱敏只在入口做一次，避免某个写入点漏掉。
   */
  private judgeAttemptRow(input: {
    runId: string;
    caseId: string;
    source: 'task' | 'faithfulness';
    attemptIndex: number;
    outcome: 'success' | 'parse_failed' | 'call_error';
    verdict?: string | null;
    score?: number | null;
    errorKind?: string | null;
    rawOutput?: string | null;
    rawTruncated?: boolean;
    judgeVersion?: string | null;
    judgeInputHash?: string | null;
    missingFactIds?: string[] | null;
    gapFactIds?: string[] | null;
    omittedSupportingFactIds?: string[] | null;
  }) {
    const raw = redactJudgeRawCapture(
      input.rawOutput ?? '',
      Boolean(input.rawTruncated),
    );
    return {
      runId: input.runId,
      caseId: input.caseId,
      source: input.source,
      attemptIndex: input.attemptIndex,
      outcome: input.outcome,
      verdict: input.verdict ?? null,
      score: input.score ?? null,
      errorKind: input.errorKind ?? null,
      rawOutput: raw.rawOutput,
      rawTruncated: raw.rawTruncated,
      judgeVersion: input.judgeVersion ?? null,
      judgeInputHash: input.judgeInputHash ?? null,
      missingFactIds: input.missingFactIds ?? null,
      gapFactIds: input.gapFactIds ?? null,
      omittedSupportingFactIds: input.omittedSupportingFactIds ?? null,
    };
  }

  /**
   * 在交互式事务里执行 `write`，允许该事务顺带写判官尝试。
   *
   * 留痕是辅助能力：尝试写入失败时重跑一次不带尝试的同一事务，
   * 判分结果与运行状态保持不变。业务性错误（HttpException，如状态
   * 已被并发收尾）不重试——那与留痕无关，重试只会重复报同一个错。
   */
  private async writeWithAttempts<T>(
    label: string,
    attempts: Array<Record<string, unknown>>,
    write: (tx: any, includeAttempts: boolean) => Promise<T>,
  ): Promise<T> {
    const hasAttempts = attempts.length > 0;
    const run = (includeAttempts: boolean) =>
      this.prisma.$transaction((tx) =>
        write(tx, includeAttempts),
      ) as Promise<T>;
    try {
      return await run(true);
    } catch (err) {
      if (!hasAttempts || err instanceof HttpException) throw err;
      this.logger.warn(
        `[eval] judge attempt persistence failed for ${label}; retrying without attempts: ${
          (err as Error)?.message ?? err
        }`,
      );
      return run(false);
    }
  }

  /** 结果行与判官尝试行同事务写入；尝试写入失败降级为只写结果。 */
  private async writeResultWithAttempts(
    data: Record<string, unknown>,
    attempts: Array<Record<string, unknown>>,
  ) {
    return this.writeWithAttempts(
      `case ${String(data.caseId)}`,
      attempts,
      async (tx, includeAttempts) => {
        const result = await tx.aiEvalResult.create({ data });
        if (includeAttempts && attempts.length > 0) {
          await tx.aiEvalJudgeAttempt.createMany({ data: attempts });
        }
        return result;
      },
    );
  }

  /**
   * 判官失败的归类，三层兜底：
   * 1. `JudgeFailureError`（判官自己归的类，如 output_format）；
   * 2. 503 结构化 body 的 `kind`（所有 key 都失败时的网关错误）；
   * 3. 文本归类 `classifyJudgeError`（第三方/历史裸错误）。
   * 与 rag 的判定端点共用第 3 层，避免两套分类规则漂移。
   */
  private judgeErrorKindOf(err: unknown): JudgeErrorKind {
    if (err instanceof JudgeFailureError) return err.kind;
    if (err instanceof HttpException) {
      const body = err.getResponse();
      if (body && typeof body === 'object' && 'kind' in body) {
        const kind = (body as { kind?: unknown }).kind;
        if (
          typeof kind === 'string' &&
          (JUDGE_ERROR_KINDS as readonly string[]).includes(kind)
        ) {
          return kind as JudgeErrorKind;
        }
      }
    }
    return classifyJudgeError(err);
  }

  /**
   * 读一次状态并返回是否还能继续，顺带推进心跳。
   * - RUNNING：继续；
   * - CANCELLED：补齐 finishedAt/summary 后停止；
   * - 其他终态或行已不存在：静默停止（不覆盖已有终态）。
   *
   * 心跳每 ≥30s 写一次（条件 updateMany：只有仍 RUNNING 才命中）。
   * 命中 count>0 就等于同时确认了存活，省掉一次读；未命中才回读状态，
   * 用来区分 CANCELLED 与其他终态。心跳只在进程内节流，判活只认 DB 的
   * heartbeatAt —— worker 被杀时进程内时间戳一起消失，DB 侧才看得出僵死。
   */
  private async ensureRunning(
    runId: string,
    usage?: EvalRunUsage,
  ): Promise<boolean> {
    const now = Date.now();
    const last = this.lastHeartbeatAt.get(runId) ?? 0;
    if (now - last >= EVAL_HEARTBEAT_INTERVAL_MS) {
      this.lastHeartbeatAt.set(runId, now);
      const beat = await this.prisma.aiEvalRun.updateMany({
        where: { id: runId, status: 'RUNNING' },
        data: { heartbeatAt: new Date(now) },
      });
      if (beat.count > 0) return true;
    }

    const current = await this.prisma.aiEvalRun.findUnique({
      where: { id: runId },
      select: { status: true },
    });
    if (!current) return false;
    if (current.status === 'RUNNING') return true;
    if (current.status === 'CANCELLED') await this.markCancelled(runId, usage);
    return false;
  }

  private async markCancelled(
    runId: string,
    usage?: EvalRunUsage,
  ): Promise<void> {
    // 取消发生在 executeRun 内时会把已消耗的估算一并落库；
    // 外部 cancelRun 没有内存累计值，只写 cancelled 标记。
    const summary: Record<string, any> = { cancelled: true };
    if (usage) summary.usage = this.buildUsageSummary(usage);
    // 只补 CANCELLED 行；避免极端竞态下把刚写好的 COMPLETED/FAILED 覆盖掉。
    await this.prisma.aiEvalRun.updateMany({
      where: { id: runId, status: 'CANCELLED' },
      data: {
        status: 'CANCELLED',
        finishedAt: new Date(),
        summary,
      },
    });
  }

  private createUsageAccumulator(judgeModel?: string | null): EvalRunUsage {
    return {
      estimatedTokens: 0,
      promptTokens: 0,
      completionTokens: 0,
      budget: this.resolveTokenBudget(),
      exceeded: false,
      real: {
        chat: emptyUsageSnapshot('chat'),
        judge: emptyUsageSnapshot('judge'),
      },
      judgeModel: judgeModel ?? null,
      budgetBasis: 'estimated-v1',
      realEwma: null,
      realSamples: 0,
    };
  }

  /** 默认 200k；AI_EVAL_RUN_TOKEN_BUDGET <= 0 表示关闭预算护栏。 */
  private resolveTokenBudget(): number {
    const configured = getAiConfig('eval.tokenBudget');
    if (typeof configured === 'number') return configured;
    const raw = Number(process.env.AI_EVAL_RUN_TOKEN_BUDGET);
    if (!Number.isFinite(raw)) return DEFAULT_EVAL_RUN_TOKEN_BUDGET;
    return raw <= 0 ? 0 : Math.floor(raw);
  }

  /**
   * 下一条用例的预算用量：有真实样本时取「移动平均 × 安全系数」与估算的
   * 较大值，没有样本时退回估算（首条必然走这一支）。
   */
  private predictNextCaseTokens(usage: EvalRunUsage, estimate: number): number {
    if (usage.realEwma === null) return estimate;
    return Math.max(
      estimate,
      Math.ceil(usage.realEwma * EVAL_BUDGET_EWMA_SAFETY),
    );
  }

  /** 把一条用例的真实总量并入移动平均；0 或不可得不参与。 */
  private recordRealSample(usage: EvalRunUsage, tokens: number): void {
    if (!Number.isFinite(tokens) || tokens <= 0) return;
    usage.realEwma =
      usage.realEwma === null
        ? tokens
        : Math.round(
            EVAL_BUDGET_EWMA_ALPHA * tokens +
              (1 - EVAL_BUDGET_EWMA_ALPHA) * usage.realEwma,
          );
    usage.realSamples += 1;
    usage.budgetBasis = 'real-ewma-v1';
  }

  private addUsage(usage: EvalRunUsage, estimate: EvalUsageEstimate): void {
    usage.estimatedTokens += estimate.totalTokens;
    usage.promptTokens += estimate.promptTokens;
    usage.completionTokens += estimate.completionTokens;
  }

  /**
   * 只写 run.summary.usage，不写 ai_usage_daily：评测没有真实用户，
   * 记进用户用量会污染运营报表。
   *
   * 成本按价目表（model-pricing）计算：真实用量按角色各自的模型取价，
   * 一次真实用量都没有时退回估算账本 + 全局价（历史口径）。
   * 缺模型价格或币种缺汇率时 costConfigured=false，绝不写 0 冒充已配置。
   */
  private buildUsageSummary(usage: EvalRunUsage): Record<string, any> {
    const { chat, judge } = usage.real;
    const measuredCalls = chat.measuredCalls + judge.measuredCalls;
    const unavailableCalls = chat.unavailableCalls + judge.unavailableCalls;
    // 三档来源：全部拿到真实用量 = real；既有真实又有不可得 = mixed；
    // 一次都没拿到（含本地 Ollama）= estimated，绝不把缺数据写成 0 token。
    const source =
      measuredCalls > 0
        ? unavailableCalls > 0
          ? 'mixed'
          : 'real'
        : 'estimated';
    const cost = this.estimateUsageCost(usage);
    return {
      estimatedTokens: usage.estimatedTokens,
      budget: usage.budget,
      // 停跑依据随账本走：真实样本出现前是估算，之后是真实移动平均。
      budgetBasis: usage.budgetBasis ?? 'estimated-v1',
      exceeded: usage.exceeded,
      source,
      unavailableCalls,
      byRole: {
        chat: { ...chat },
        judge: { ...judge },
      },
      estimatedCostUsd: cost.configured ? Number(cost.cost.toFixed(6)) : 0,
      costConfigured: cost.configured,
    };
  }

  /** 按真实账本取价；没有真实用量时用估算账本 + 全局价（model=null）。 */
  private estimateUsageCost(usage: EvalRunUsage): {
    cost: number;
    configured: boolean;
  } {
    const { chat, judge } = usage.real;
    const usages: CostedUsage[] = [];
    if (chat.promptTokens > 0 || chat.completionTokens > 0) {
      usages.push({
        model: this.resolveChatModel(),
        promptTokens: chat.promptTokens,
        completionTokens: chat.completionTokens,
      });
    }
    if (judge.promptTokens > 0 || judge.completionTokens > 0) {
      usages.push({
        model: usage.judgeModel ?? null,
        promptTokens: judge.promptTokens,
        completionTokens: judge.completionTokens,
      });
    }
    if (usages.length === 0) {
      // 估算账本不区分角色，只能走全局回退价；没有全局价即未配置。
      usages.push({
        model: null,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
      });
    }
    const estimate = estimateRunCost(loadPriceTable(process.env), usages);
    return { cost: estimate.cost, configured: estimate.configured };
  }

  /**
   * 聊天模型名与 ai-customer 的解析保持一致（OLLAMA_MODEL 优先；
   * 有 DEEPSEEK_API_KEY 默认 online）。只用于选择价目条目，不参与调用。
   */
  private resolveChatModel(): string {
    const modelEntry = getAiConfigEntry('llm.model');
    if (modelEntry?.source === 'db') return String(modelEntry.value);
    const explicitType = process.env.AI_LLM_TYPE;
    const type =
      explicitType === 'local' || explicitType === 'online'
        ? explicitType
        : process.env.DEEPSEEK_API_KEY
          ? 'online'
          : 'local';
    const configured = process.env.OLLAMA_MODEL?.trim();
    if (configured) return configured;
    return type === 'online' ? 'deepseek-chat' : 'qwen3.5:0.8b';
  }

  /**
   * 期望任务优先取 expect；旧用例的 expect 可能只是空对象，
   * 此时回退到新增的 expected 字段。
   */
  private resolveExpectation(item: {
    expect?: unknown;
    expected?: unknown;
  }): Record<string, any> {
    const primary = item.expect;
    if (this.hasKeys(primary)) return primary as Record<string, any>;
    const fallback = item.expected;
    // 允许调用方只给一句期望答案：等价于 mustMention。
    if (typeof fallback === 'string' && fallback.trim()) {
      return { mustMention: [fallback.trim()] };
    }
    if (this.hasKeys(fallback)) return fallback as Record<string, any>;
    return (primary as Record<string, any>) ?? {};
  }

  private hasKeys(value: unknown): boolean {
    return (
      !!value &&
      typeof value === 'object' &&
      Object.keys(value as Record<string, unknown>).length > 0
    );
  }

  /**
   * 实时评测适配器：走真实 AI 客服 graph（testChat），不复用 SSE/落库链路。
   * 每条用例独立 thread，避免上下文互相污染；trace 以 source=evaluation 落库，
   * 返回 traceId 供 ai_eval_results.trace_id 回链。
   */
  private async runLiveCase(
    runId: string,
    caseId: string,
    question: string,
    usageCollector: LlmUsageCollector,
  ): Promise<{
    answer: string;
    pendingConfirm: Record<string, any> | null;
    sources: RagCitation[];
    retrievalMeta: RetrievalMeta | null;
    traceId: string | null;
  }> {
    const userId = resolveLiveEvalUserId();
    if (!userId) {
      throw new Error(
        'LIVE 评测用户未配置：请在 AI 配置中心设置 eval.liveUserId（或环境变量 AI_EVAL_LIVE_USER_ID）',
      );
    }
    const sessionId = `eval-${runId}-${caseId}`;
    const result = await runWithContext({ userId }, () =>
      this.aiCustomer.testChat(question, userId, false, sessionId, {
        usageCollector,
        trace: {
          // ai_trace.conversationId 是 VarChar(64)，sessionId 可能超长，截断后仍按 run/case 唯一。
          conversationId: sessionId.slice(0, 64),
          source: 'evaluation',
          metadata: { evalRunId: runId, evalCaseId: caseId },
        },
      }),
    );
    const answer =
      typeof result?.agentOutput === 'string' ? result.agentOutput : '';
    if (!answer.trim()) {
      const err = new Error('live AI returned an empty answer') as Error & {
        traceId?: string | null;
      };
      err.traceId = result?.traceId ?? null;
      throw err;
    }
    return {
      answer,
      pendingConfirm: result?.pendingConfirm ?? null,
      // 检索证据随回答一起带出：失败归因需要知道「有没有查库、命中几条」。
      sources: result?.sources ?? [],
      retrievalMeta: result?.retrievalMeta ?? null,
      traceId: result?.traceId ?? null,
    };
  }

  private async loadBaseline(runId: string): Promise<BaselineSnapshot | null> {
    const baseline = await this.prisma.aiEvalRun.findUnique({
      where: { id: runId },
      select: {
        summary: true,
        results: { select: { caseId: true, verdict: true } },
      },
    });
    // 基线在读的时候消失/被删，就当作没有对比对象，而不是算出一个假的 0。
    if (!baseline) return null;
    const summary = (baseline.summary ?? {}) as Record<string, any>;
    // EXTERNAL 的 summary 存 accuracy，没有 verdicts；跨族相减只会产出假 delta。
    // 老 run 没有 metricFamily 字段，但 passRate 语义从未变过，仍可对比。
    if (
      typeof summary.metricFamily === 'string' &&
      summary.metricFamily !== INTERNAL_METRIC_FAMILY
    ) {
      this.logger.warn(
        `[eval] baseline ${runId} belongs to metric family ${summary.metricFamily}; ` +
          'skip cross-family pass-rate comparison',
      );
      return null;
    }
    const verdictByCase = new Map<string, string | null>();
    for (const item of baseline.results) {
      verdictByCase.set(item.caseId, item.verdict);
    }
    const solved = baseline.results.filter(
      (item) => item.verdict === 'solved',
    ).length;
    const passRate =
      typeof summary.passRate === 'number'
        ? summary.passRate
        : baseline.results.length > 0
          ? Number((solved / baseline.results.length).toFixed(3))
          : 0;
    return { passRate, verdictByCase };
  }

  private buildSummary(input: {
    mode: EvalMode;
    baselineRunId: string | null;
    total: number;
    solved: number;
    partial: number;
    unsolved: number;
    judgeErrors: number;
    judgeErrorKinds: Record<string, number>;
    executionErrors: number;
    executionErrorKinds: Record<string, number>;
    passRate: number;
    caseVerdicts: CaseVerdict[];
    baseline: BaselineSnapshot | null;
    usage: EvalRunUsage;
    failureCategory?: EvalFailureCategory;
    /** 判官整体不可用：与外部 run 同义，页面据此不把 0% 当结论。 */
    judgeUnavailable?: boolean;
    /** 多判官路径的按 evaluator 计数；缺省表示无生效指派。 */
    evaluatorStats?: EvaluatorStatSummary[];
    /** 模型间一致率（派生只读）；缺省表示无生效指派。 */
    judgeModelAgreement?: JudgeModelAgreement;
  }): Record<string, any> {
    // 三个分母各管各的（口径见 122 需求总纲 §5）：
    // - passRate        = solved / total        （语义不变，历史可比）
    // - validPassRate   = solved / judged       （judged = solved + partial + unsolved，真正判过的）
    // - judgeErrorRate / executionErrorRate = 失败数 / total
    const judged = input.solved + input.partial + input.unsolved;
    const processed = judged + input.judgeErrors + input.executionErrors;
    const total = input.total;
    const summary: Record<string, any> = {
      total,
      processed,
      judged,
      solved: input.solved,
      partial: input.partial,
      unsolved: input.unsolved,
      // 判官失败数：不进 unsolved，也不进 passRate 分子/分母（回答准确性只看判过的）。
      judgeErrors: input.judgeErrors,
      judgeErrorKinds: input.judgeErrorKinds,
      // 执行失败数（LIVE 链路挂了）同样不进 unsolved，只能靠这里看出来。
      executionError: input.executionErrors,
      executionErrorKinds: input.executionErrorKinds,
      passRate: input.passRate,
      validPassRate:
        judged > 0 ? Number((input.solved / judged).toFixed(3)) : 0,
      judgeErrorRate:
        total > 0 ? Number((input.judgeErrors / total).toFixed(3)) : 0,
      executionErrorRate:
        total > 0 ? Number((input.executionErrors / total).toFixed(3)) : 0,
      // run 级失败类别；COMPLETED 的运行没有失败类别，显式 null 而不是缺字段。
      failureCategory: input.failureCategory ?? null,
      // 逐条失败仍有有效判分时为 false；全部判官尝试失败时为 true。
      judgeUnavailable: input.judgeUnavailable === true,
      // 族与版本随数字走，消费方不用猜这组 key 是 verdict3 还是 answer_accuracy。
      metricFamily: INTERNAL_METRIC_FAMILY,
      metricSpecVersion: INTERNAL_METRIC_SPEC_VERSION,
      mode: input.mode,
      baselineRunId: input.baselineRunId,
      usage: this.buildUsageSummary(input.usage),
    };
    // 只有存在生效指派时才新增 summary 键：无规则路径逐字不变。
    if (input.evaluatorStats && input.evaluatorStats.length > 0) {
      summary.evaluatorStats = input.evaluatorStats;
      summary.judgeModelAgreement =
        input.judgeModelAgreement ?? notComputableAgreement();
    }
    if (!input.baselineRunId || !input.baseline) return summary;

    let newFailures = 0;
    let fixed = 0;
    for (const item of input.caseVerdicts) {
      const baselineVerdict = input.baseline.verdictByCase.get(item.caseId);
      if (!baselineVerdict) continue;
      const baselinePassed = baselineVerdict === 'solved';
      const currentPassed = item.verdict === 'solved';
      if (baselinePassed && !currentPassed) newFailures += 1;
      if (!baselinePassed && currentPassed) fixed += 1;
    }

    summary.baselinePassRate = input.baseline.passRate;
    summary.delta = Number(
      (input.passRate - input.baseline.passRate).toFixed(3),
    );
    summary.newFailures = newFailures;
    summary.fixed = fixed;
    return summary;
  }
}
