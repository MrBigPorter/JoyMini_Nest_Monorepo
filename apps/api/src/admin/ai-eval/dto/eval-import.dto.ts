import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { EVAL_CASE_LIMITS } from './eval-input.validators';

/**
 * 幂等导入的一行。`externalKey` 是稳定业务标识：
 * 同一数据集内重复导入按它去重，内容变化则生成新的用例版本。
 */
export class ImportEvalCaseDto {
  @IsString()
  @MaxLength(128)
  externalKey!: string;

  @IsString()
  @MaxLength(EVAL_CASE_LIMITS.question)
  question!: string;

  @IsOptional()
  @IsString()
  @MaxLength(EVAL_CASE_LIMITS.answer)
  answer?: string;

  @IsOptional()
  @IsObject()
  expect?: Record<string, any>;

  /** 期望答案/引用文档 ID 等任意 JSON；金标里是 expectedDocIds 数组。 */
  @IsOptional()
  expected?: unknown;

  @IsOptional()
  @IsString()
  @MaxLength(EVAL_CASE_LIMITS.expectedAnswer)
  expectedAnswer?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, any>;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(EVAL_CASE_LIMITS.tags)
  @IsString({ each: true })
  @MaxLength(EVAL_CASE_LIMITS.tagLength, { each: true })
  tags?: string[];
}

export class ImportEvalCasesDto {
  @IsArray()
  @ArrayMaxSize(EVAL_CASE_LIMITS.caseBatch)
  @ValidateNested({ each: true })
  @Type(() => ImportEvalCaseDto)
  cases!: ImportEvalCaseDto[];
}
