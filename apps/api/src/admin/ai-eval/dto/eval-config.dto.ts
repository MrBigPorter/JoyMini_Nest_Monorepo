import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const EVAL_SCORE_TYPES = ['BOOLEAN', 'NUMERIC', 'CATEGORICAL'] as const;
export const EVAL_RULE_TARGETS = [
  'EXTERNAL_RUN',
  'INTERNAL_RUN',
  'DATASET_ITEM',
] as const;

export class CreateEvalEvaluatorDto {
  /** 变更原因，写入同事务审计。 */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsString()
  @MaxLength(100)
  key!: string;

  @IsString()
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsString()
  @MaxLength(20000)
  promptTemplate!: string;

  @IsString()
  @MaxLength(100)
  model!: string;

  @IsString()
  @MaxLength(50)
  vendor!: string;

  @IsOptional()
  @IsObject()
  modelParams?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  outputDefinition?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  variableMapping?: Record<string, unknown>;
}

export class CreateEvaluatorVersionDto {
  /** 变更原因，写入同事务审计。 */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  /**
   * 期望的当前激活版本号。携带时做乐观并发校验：
   * 激活指针已变化则返回 409，不产生新版本。
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;

  /** 内容指纹相同也强制新建（用于有意重复的复制）。 */
  @IsOptional()
  @IsBoolean()
  force?: boolean;

  @IsString()
  @MaxLength(20000)
  promptTemplate!: string;

  @IsString()
  @MaxLength(100)
  model!: string;

  @IsString()
  @MaxLength(50)
  vendor!: string;

  @IsOptional()
  @IsObject()
  modelParams?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  outputDefinition?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  variableMapping?: Record<string, unknown>;
}

export class CreateEvalRuleVersionDto {
  /** 变更原因，写入同事务审计。 */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  /** 期望的当前规则版本号；不匹配返回 409，不追加新版本。 */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;

  @IsString()
  @MaxLength(100)
  ruleKey!: string;

  @IsString()
  @MaxLength(200)
  name!: string;

  @IsIn(EVAL_RULE_TARGETS)
  targetObject!: (typeof EVAL_RULE_TARGETS)[number];

  @IsOptional()
  @IsObject()
  filter?: Record<string, unknown>;

  @IsNumber()
  @Min(0)
  @Max(1)
  sampling!: number;

  @IsInt()
  @Min(0)
  @Max(600000)
  delayMs!: number;
}

export class AssignRuleEvaluatorDto {
  /** 变更原因，写入同事务审计。 */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  /** 期望的规则当前版本号；不匹配返回 409，不修改指派。 */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;

  @IsString()
  @MaxLength(32)
  evaluatorVersionId!: string;
}

/** 激活/停用判官的请求体：可选期望版本用于乐观并发。 */
export class EvaluatorActiveMutationDto {
  /** 变更原因，写入同事务审计。 */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}

/** 版本删除/恢复等无请求体的写操作：可选变更原因。 */
export class MutationReasonQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/** 停用指派（DELETE）的查询参数：可选期望规则版本与原因。 */
export class DisableAssignmentQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}

export class WriteEvalScoreDto {
  @IsString()
  @MaxLength(32)
  runId!: string;

  @IsString()
  @MaxLength(32)
  caseId!: string;

  @IsString()
  @MaxLength(32)
  evaluatorVersionId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  ruleId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  assignmentId?: string;

  @IsIn(EVAL_SCORE_TYPES)
  scoreType!: (typeof EVAL_SCORE_TYPES)[number];

  @IsOptional()
  @IsNumber()
  value?: number;

  @IsOptional()
  @IsBoolean()
  booleanValue?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  reason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20000)
  rawOutput?: string;
}

export class EvalScoreQueryDto {
  @IsString()
  @MaxLength(32)
  runId!: string;
}

export class CreateVariableMappingDto {
  @IsString()
  @MaxLength(100)
  key!: string;

  @IsString()
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsObject()
  mapping!: Record<string, unknown>;
}

export class CreateVariableMappingVersionDto {
  @IsObject()
  mapping!: Record<string, unknown>;
}

/** POST /datasets/:datasetId/versions/publish：发布必须填写原因。 */
export class PublishDatasetVersionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

/** POST /datasets/:datasetId/versions/:versionId/activate：回滚原因可选。 */
export class ActivateDatasetVersionDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
