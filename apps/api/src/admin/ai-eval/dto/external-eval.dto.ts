import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  EXTERNAL_ANSWER_VERDICTS,
  type ExternalAnswerVerdict,
} from '@api/common/ai/correctness-verdict';
import { EVAL_CASE_LIMITS } from './eval-input.validators';

/**
 * 外部评测结果兼容词表（入口即归一）：内部 complete 在这里写作 correct。
 * 业务代码不要直接比较字符串，统一用 correctness-verdict 里的判定函数。
 */
export const ANSWER_VERDICTS = EXTERNAL_ANSWER_VERDICTS;
export const GROUNDING_KINDS = [
  'kb',
  'tool',
  'none',
  'fallback',
  'unknown',
] as const;
export const JUDGE_ERROR_KINDS = [
  'auth',
  'rate_limit',
  'timeout',
  'network',
  'output_format',
  'policy',
  /**
   * v6：正确性判官需要的 golden 证据无法解析；算判官失败，不计准确率分母。
   */
  'evidence_unavailable',
  /**
   * 以下两类不是「判官失败」，而是「这条用例不参与答案准确性」：
   * - harness：harness 自己没跑完（断线/超时/配额）
   * - not_applicable：该用例判的是任务完成度或安全断言，不是答案准确性
   * Phase 2 的指标规范会把它们从 judgeErrorRate 的分子里排除。
   */
  'harness',
  'not_applicable',
] as const;

/**
 * 真正算「判官失败」的类型；`harness` / `not_applicable` 不是判官失败，
 * 不计入 judgeErrorRate 的分子与分母（见 tools/eval/e2e/METRICS.md）。
 */
export const JUDGE_FAILURE_KINDS = [
  'auth',
  'rate_limit',
  'timeout',
  'network',
  'output_format',
  'policy',
  'evidence_unavailable',
] as const;

/** 判官尝试的三种结局：拿到判定 / 有输出但解析不出 / 调用本身失败。 */
export const JUDGE_ATTEMPT_OUTCOMES = [
  'success',
  'parse_failed',
  'call_error',
] as const;

export type AnswerVerdict = ExternalAnswerVerdict;
export type GroundingKind = (typeof GROUNDING_KINDS)[number];
export type JudgeErrorKind = (typeof JUDGE_ERROR_KINDS)[number];
export type JudgeAttemptOutcome = (typeof JUDGE_ATTEMPT_OUTCOMES)[number];

/** 运行开始时的单条用例快照；只保留评测需要的字段。 */
export class ExternalEvalCaseSnapshotDto {
  @IsString()
  @MaxLength(64)
  caseId!: string;

  /** 用例分型（kb / tool / smalltalk ...），仅用于报告分组。 */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  kind?: string;

  @IsString()
  @MaxLength(8000)
  question!: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  expectedDocIds?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(8)
  lang?: string;

  /** 结构化必答事实（CASE_REQUIRED_FACTS_V1）；随运行快照保存用于参照指纹。 */
  @IsOptional()
  requiredFacts?: unknown;
}

export class CreateExternalRunDto {
  /**
   * 用例集指纹（sha256 前 16 位或同等稳定值）。
   * 服务端按它物化 / 复用 e2e:<fingerprint> 数据集。
   */
  @IsString()
  @Matches(/^[A-Za-z0-9._-]{4,64}$/, {
    message: 'datasetFingerprint must be 4-64 chars of [A-Za-z0-9._-]',
  })
  datasetFingerprint!: string;

  @IsArray()
  @ArrayMaxSize(EVAL_CASE_LIMITS.resultBatch)
  @ValidateNested({ each: true })
  @Type(() => ExternalEvalCaseSnapshotDto)
  cases!: ExternalEvalCaseSnapshotDto[];

  /** 代码版本（git sha） */
  @IsString()
  @MaxLength(64)
  codeVersion!: string;

  /** 依据门禁模式（enforce / shadow / off ...） */
  @IsString()
  @MaxLength(32)
  gateMode!: string;

  /** 判官输入规范版本 */
  @IsString()
  @MaxLength(32)
  judgeSpecVersion!: string;

  /** 正确性提示词版本（可选；缺省按内置配对表从 judgeSpecVersion 派生） */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  judgePromptVersion?: string;

  /** 指标定义版本 */
  @IsString()
  @MaxLength(32)
  metricSpecVersion!: string;

  /** 本次运行钉住的数据集版本 id（I2 起必填；历史运行不回填） */
  @IsString()
  @MaxLength(32)
  datasetVersionId!: string;

  /** 本次运行钉住的变量映射版本 id（I2 起必填；历史运行不回填） */
  @IsString()
  @MaxLength(32)
  variableMappingVersionId!: string;

  /**
   * 数据集来源与降级状态（I1 双读开关）。
   * harness 读 DB 失败回退 JSONL 时 `datasetDegraded=true`；
   * 服务端拒绝用降级数据启动运行或登记基线。
   */
  @IsOptional()
  @IsIn(['jsonl', 'db'])
  datasetSource?: 'jsonl' | 'db';

  @IsOptional()
  @IsBoolean()
  datasetDegraded?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  datasetDegradedReason?: string;

  /** 运行范围：全量或受影响子集；子集不得 promote */
  @IsOptional()
  @IsIn(['full', 'subset'])
  scope?: 'full' | 'subset';

  /** harness 开跑前读到的语料指纹（与服务端比对稳定性） */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  knowledgeFingerprintBefore?: string;

  /**
   * 可选对比基线：同一数据集内已完成的 run。
   * 不传 = 回退到当前已登记基线；显式传 null = 本次不对比（不回退）。
   */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  baselineRunId?: string | null;
}

/**
 * 单次判官尝试的留痕（可选字段：旧版 harness 不传，收录照常工作）。
 *
 * 原始输出由服务端再次截断与脱敏，客户端传长文本不会撑爆表；
 * 上限 4000 字符是最终落库口径。
 */
export class ExternalJudgeAttemptDto {
  /** 第几次尝试（从 0 起）；缺省按数组下标。 */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10)
  attemptIndex?: number;

  @IsIn(JUDGE_ATTEMPT_OUTCOMES as unknown as string[])
  outcome!: JudgeAttemptOutcome;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  verdict?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  score?: number;

  @IsOptional()
  @IsIn(JUDGE_ERROR_KINDS as unknown as string[])
  errorKind?: JudgeErrorKind;

  /** 原始输出（可为超长文本，服务端截断到 4000）。 */
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  rawOutput?: string;

  @IsOptional()
  @IsBoolean()
  rawTruncated?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  judgeVersion?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  judgeInputHash?: string;

  /** correctness-v4：incomplete 时缺失的契约必答事实 factId。 */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  missingFactIds?: string[];

  /** correctness-v4：reference_gap 时无知识库出处的必答事实 factId。 */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  gapFactIds?: string[];

  /** correctness-v5：未被回答覆盖的 supporting 事实 factId（仅诊断，不影响 verdict）。 */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  omittedSupportingFactIds?: string[];
}

/** 外部运行回传的检索证据：只存归因元数据，不存正文。 */
export class ExternalRetrievalEvidenceChunkDto {
  @IsString()
  @MaxLength(64)
  chunkId!: string;

  @IsString()
  @MaxLength(64)
  documentId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  domain?: string;

  @IsNumber()
  score!: number;
}

export class ExternalRetrievalEvidenceDto {
  @IsBoolean()
  attempted!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  skipReason?: string | null;

  @IsOptional()
  @IsBoolean()
  timedOut?: boolean;

  @IsInt()
  @Min(0)
  @Max(10000)
  hitCount!: number;

  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => ExternalRetrievalEvidenceChunkDto)
  chunks!: ExternalRetrievalEvidenceChunkDto[];
}

export class ExternalEvalResultDto {
  /** 快照中声明的 caseId（不是数据库主键） */
  @IsString()
  @MaxLength(64)
  caseId!: string;

  @IsIn(ANSWER_VERDICTS as unknown as string[])
  answerVerdict!: AnswerVerdict;

  /** 0-1；缺省时 correct=1、incorrect=0、judge_error=0 */
  @IsOptional()
  @IsNumber()
  @Min(0)
  answerScore?: number;

  /** 必填：判官理由或失败原因，报告与抽检都用它 */
  @IsString()
  @MaxLength(4000)
  reason!: string;

  @IsOptional()
  @IsIn(GROUNDING_KINDS as unknown as string[])
  grounding?: GroundingKind;

  /** answerVerdict=judge_error 时必填（service 层校验） */
  @IsOptional()
  @IsIn(JUDGE_ERROR_KINDS as unknown as string[])
  judgeErrorKind?: JudgeErrorKind;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  judgeInputHash?: string;

  /**
   * 判官重复采样的稳定性证据（metric spec v3）。
   * 只有 `judgeSuccessfulAttempts >= 2` 的用例进入 judgeAgreement 分母；
   * 这些字段不落 AiEvalResult 列，只用于计算 run summary。
   */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  judgeAgreement?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  judgeSuccessfulAttempts?: number;

  @IsOptional()
  @IsBoolean()
  judgeDisagreement?: boolean;

  /** 判官尝试明细（重复判定时多条）；旧客户端不传即不落尝试记录。 */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => ExternalJudgeAttemptDto)
  judgeAttempts?: ExternalJudgeAttemptDto[];

  @IsOptional()
  @IsString()
  @MaxLength(32)
  traceId?: string;

  /**
   * 本条用例实际产生的会话 id（harness 走客户端链路时已知）。
   * 用于把评测运行/用例回写到会话，供人工标注与判官校准配对。
   */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  conversationId?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  latencyMs?: number;

  /**
   * 本轮回答的检索证据（来源列表/是否检索），供知识质量有效性采集。
   * 旧客户端不传即不落库；没有证据的用例不进入有效性分母。
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => ExternalRetrievalEvidenceDto)
  retrievalEvidence?: ExternalRetrievalEvidenceDto;
}

export class IngestExternalResultsDto {
  @IsArray()
  @ArrayMaxSize(EVAL_CASE_LIMITS.resultBatch)
  @ValidateNested({ each: true })
  @Type(() => ExternalEvalResultDto)
  cases!: ExternalEvalResultDto[];

  /** 收尾状态；默认 COMPLETED。FAILED 时只落 error，不写结果。 */
  @IsOptional()
  @IsIn(['COMPLETED', 'FAILED'])
  status?: 'COMPLETED' | 'FAILED';

  @IsOptional()
  @IsString()
  @MaxLength(300)
  error?: string;

  /** harness 开跑前 / 收尾前的语料指纹；用于与服务端两次读数比对稳定性 */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  knowledgeFingerprintBefore?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  knowledgeFingerprintAfter?: string;
}
