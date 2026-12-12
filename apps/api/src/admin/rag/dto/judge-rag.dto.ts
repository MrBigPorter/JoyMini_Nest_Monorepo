import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class JudgeSourceDto {
  @ApiPropertyOptional({ description: '来源标题', example: 'Refund Policy' })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional({
    description: '知识库 docId',
    example: 'refund-policy',
  })
  @IsOptional()
  @IsString()
  docId?: string;

  @ApiProperty({ description: '来源片段内容' })
  @IsString()
  content!: string;
}

/** LLM-as-Judge：判断回答是否被 sources 支持 */
export class JudgeRagDto {
  @ApiProperty({ description: '用户问题' })
  @IsString()
  @IsNotEmpty()
  question!: string;

  @ApiProperty({ description: '待评估的 AI 回答' })
  @IsString()
  @IsNotEmpty()
  answer!: string;

  @ApiPropertyOptional({
    description:
      '检索来源。传了就按传入的 sources 判（兼容旧调用方）；不传则按 expectedDocIds/citedDocIds 由服务端取 chunk。',
    type: [JudgeSourceDto],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => JudgeSourceDto)
  sources?: JudgeSourceDto[];

  @ApiPropertyOptional({
    description: 'golden 文档 docId；未传 sources 时由服务端按 docId 取 chunk',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  expectedDocIds?: string[];

  @ApiPropertyOptional({
    description: '回答实际引用的文档 docId；未传 sources 时作为补充来源',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  citedDocIds?: string[];

  @ApiPropertyOptional({
    description:
      '回答实际引用的 chunkId（v4）。chunk 模式精确取该条；`doc:<documentId>` 回退整篇。与 citedDocIds 同时传时 v4 优先用本字段。',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(20)
  citedChunkIds?: string[];

  @ApiPropertyOptional({
    description:
      '预期答案（correctness 参照物，v5）。传了就只按 QUESTION/ANSWER/EXPECTED_ANSWER 判，不再取文档正文；不传且无 sources/docId 时返回 missing_reference。',
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  expectedAnswer?: string;

  @ApiPropertyOptional({
    description:
      '重复判定次数（奇数，允许 1/3/5）。不传时读 EVAL_JUDGE_REPEATS，默认 3；N=1 等价单次判定。',
    enum: [1, 3, 5],
    default: 3,
  })
  @IsOptional()
  @IsInt()
  @IsIn([1, 3, 5])
  repeats?: number;
}
