import {
  IsBoolean,
  IsIn,
  IsInt,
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
  @IsString()
  @MaxLength(32)
  evaluatorVersionId!: string;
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
