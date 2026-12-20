import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { EVAL_DATASET_STATUSES } from '@api/common/ai/eval-dataset-governance';
import { EVAL_CASE_LIMITS, IsEvalExpectation } from './eval-input.validators';
import { EvalPageQueryDto } from './eval-run.dto';

/** 数据集详情：includeDeleted=true 时附带软删用例，供恢复入口使用。 */
export class EvalDatasetQueryDto extends EvalPageQueryDto {
  @IsOptional()
  @IsIn(['true', 'false'])
  includeDeleted?: 'true' | 'false';
}

export class CreateEvalDatasetDto {
  @IsString()
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  /** 输入字段声明；缺省按内置默认 schema 解释旧用例。 */
  @IsOptional()
  @IsObject()
  inputSchema?: Record<string, any>;

  /** 期望输出字段声明（answer / citedDocIds 等）。 */
  @IsOptional()
  @IsObject()
  expectedOutputSchema?: Record<string, any>;

  /** 可选治理元数据（purpose/status/owner/frozen/system/canonicalFor）。 */
  @IsOptional()
  @IsObject()
  metadata?: Record<string, any>;
}

/** schema 变更只影响后续写入；不改写历史运行。 */
export class UpdateEvalDatasetDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsObject()
  inputSchema?: Record<string, any>;

  @IsOptional()
  @IsObject()
  expectedOutputSchema?: Record<string, any>;
}

export class EvalCaseDto {
  /** 稳定业务标识；缺省时后端生成 manual:<uuid>，编辑不改变。 */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  externalKey?: string;

  @IsString()
  @MaxLength(EVAL_CASE_LIMITS.question)
  question!: string;

  @IsString()
  @MaxLength(EVAL_CASE_LIMITS.answer)
  answer!: string;

  @IsOptional()
  @IsEvalExpectation()
  expect?: Record<string, any>;

  /** 期望答案/要点；与 expect 二选一，至少有一个非空。 */
  @IsOptional()
  @IsEvalExpectation()
  expected?: string | Record<string, any>;

  /** 一等期望答案字段：判官按它比对回答；与 expect 并存时优先。 */
  @IsOptional()
  @IsString()
  @MaxLength(EVAL_CASE_LIMITS.expectedAnswer)
  expectedAnswer?: string;

  /** 结构化必答事实（CASE_REQUIRED_FACTS_V1）；由服务层做字段级结构化校验。 */
  @IsOptional()
  requiredFacts?: unknown;

  @IsOptional()
  metadata?: Record<string, any>;

  /** 来源反馈；从质量待办生成时写入。 */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  sourceFeedbackId?: string;

  /** 来源：feedback / manual / import */
  @IsOptional()
  @IsString()
  @MaxLength(16)
  source?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(EVAL_CASE_LIMITS.tags)
  @IsString({ each: true })
  @MaxLength(EVAL_CASE_LIMITS.tagLength, { each: true })
  tags?: string[];
}

export class UpdateEvalCaseDto {
  /** 变更原因，写入同事务审计。 */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  /** 期望的用例当前版本号；不匹配返回 409，不产生新版本。 */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedCaseVersion?: number;

  @IsOptional()
  @IsString()
  @MaxLength(EVAL_CASE_LIMITS.question)
  question?: string;

  @IsOptional()
  @IsString()
  @MaxLength(EVAL_CASE_LIMITS.answer)
  answer?: string;

  @IsOptional()
  @IsEvalExpectation()
  expect?: Record<string, any>;

  @IsOptional()
  @IsEvalExpectation()
  expected?: string | Record<string, any>;

  @IsOptional()
  @IsString()
  @MaxLength(EVAL_CASE_LIMITS.expectedAnswer)
  expectedAnswer?: string;

  /** 结构化必答事实（CASE_REQUIRED_FACTS_V1）；传 null 可清空。 */
  @IsOptional()
  requiredFacts?: unknown;

  @IsOptional()
  metadata?: Record<string, any>;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(EVAL_CASE_LIMITS.tags)
  @IsString({ each: true })
  @MaxLength(EVAL_CASE_LIMITS.tagLength, { each: true })
  tags?: string[];
}

/** 用例软删/恢复：可选变更原因，写入同事务审计。 */
export class EvalCaseMutationQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class AddEvalCasesDto {
  @IsArray()
  @ArrayMaxSize(EVAL_CASE_LIMITS.caseBatch)
  @ValidateNested({ each: true })
  @Type(() => EvalCaseDto)
  cases!: EvalCaseDto[];
}

export class StartEvalRunDto {
  /** STORED（历史回答，默认） | LIVE（实时调用 AI 客服） */
  @IsOptional()
  @IsIn(['STORED', 'LIVE'])
  mode?: 'STORED' | 'LIVE';

  /**
   * 对比基线：同一评测集内的已完成运行。
   * 不传 = 回退到当前已登记基线；显式传 null = 本次不对比（不回退）。
   */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  baselineRunId?: string | null;
}

/** PATCH /datasets/:id/metadata：治理元数据。 */
export class UpdateEvalDatasetMetadataDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  purpose?: string;

  @IsOptional()
  @IsIn(EVAL_DATASET_STATUSES)
  status?: 'active' | 'frozen' | 'archived';

  @IsOptional()
  @IsString()
  @MaxLength(128)
  owner?: string;

  @IsOptional()
  @IsBoolean()
  frozen?: boolean;

  @IsOptional()
  @IsBoolean()
  system?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  canonicalFor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/** POST /datasets/:id/clone：克隆为新的可写数据集。 */
export class CloneEvalDatasetDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  purpose?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  owner?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, any>;
}

/** GET /datasets/:id/draft-diff 字段级变化条目。 */
export interface DatasetDraftDiffEntry {
  caseId: string;
  externalKey: string | null;
  question: string;
  changedFields?: string[];
  fromVersion?: number;
  toVersion?: number;
}
