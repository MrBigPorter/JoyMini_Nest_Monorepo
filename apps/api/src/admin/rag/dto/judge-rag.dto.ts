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

  @ApiPropertyOptional({
    description: '来源 chunkId（v6 角色证据去重与追溯）',
    example: 'chunk-123',
  })
  @IsOptional()
  @IsString()
  chunkId?: string;

  @ApiProperty({ description: '来源片段内容' })
  @IsString()
  content!: string;
}

/** v8 REQUIRED_FACTS 的来源引用。 */
export class JudgeRequiredFactSourceRefDto {
  @ApiPropertyOptional({ description: '知识文档版本 id' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  documentVersionId?: string;

  @ApiPropertyOptional({ description: '知识文档业务 key' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  docKey?: string;

  @ApiPropertyOptional({ description: '来源 chunkId' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  chunkId?: string;

  @ApiPropertyOptional({ description: '来源章节路径' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  sectionPath?: string;
}

/** v8 契约必答事实条目：数据集 factText 形态，或运行时 condition/conclusion 形态。 */
export class JudgeRequiredFactDto {
  @ApiProperty({ description: '事实标识（用例内唯一）' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  factId!: string;

  @ApiPropertyOptional({ description: '事实文本（数据集 requiredFacts 形态）' })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  factText?: string;

  @ApiPropertyOptional({ description: '适用条件/范围（运行时计划形态）' })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  condition?: string;

  @ApiPropertyOptional({ description: '结论/数值（运行时计划形态）' })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  conclusion?: string;

  @ApiPropertyOptional({
    description: '契约 v2 事实等级（must_have 决定完整度，supporting 仅诊断）；v9 必填',
    enum: ['must_have', 'supporting'],
  })
  @IsOptional()
  @IsIn(['must_have', 'supporting'])
  essentiality?: 'must_have' | 'supporting';

  @ApiPropertyOptional({
    description: '来源引用',
    type: [JudgeRequiredFactSourceRefDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => JudgeRequiredFactSourceRefDto)
  sourceRefs?: JudgeRequiredFactSourceRefDto[];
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
      '检索来源。传了就按传入的 sources 判（兼容旧调用方）；v6 有 expectedAnswer 时 sources 作为 cited 证据，不传则按 expectedDocIds/citedDocIds/citedChunkIds 由服务端装配角色证据。',
    type: [JudgeSourceDto],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => JudgeSourceDto)
  sources?: JudgeSourceDto[];

  @ApiPropertyOptional({
    description:
      'golden 参照文档 docId；v6 由服务端整篇解析为 REFERENCE_SOURCES，有值但解析不到时返回 judge_error/evidence_unavailable',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  expectedDocIds?: string[];

  @ApiPropertyOptional({
    description:
      '回答实际引用的文档 docId；v6 作为 CITED_SOURCES 补充证据，缺失只计数不中断',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  citedDocIds?: string[];

  @ApiPropertyOptional({
    description:
      '回答实际引用的 chunkId（v4/v6）。精确取该条；`doc:<documentId>` 回退整篇；与 golden 重复的引用不重复进入 cited 角色。最多 20 条。',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(20)
  citedChunkIds?: string[];

  @ApiPropertyOptional({
    description:
      '预期答案（v5/v6/v7 参照物）。v6/v7 会额外装配 golden/cited 角色证据，但证据不能推翻预期答案；不传且无 sources/docId 时返回 missing_reference。v8/v9 不使用该字段。',
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  expectedAnswer?: string;

  @ApiPropertyOptional({
    description:
      'v8/v9 契约必答事实列表（判分范围唯一来源）。v8 兼容 v1；v9 只接受契约 v2（每条带 essentiality 且至少一条 must_have）。缺失、为空或 v9 遇 legacy_v1 时零模型调用返回 missing_reference。',
    type: [JudgeRequiredFactDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => JudgeRequiredFactDto)
  requiredFacts?: JudgeRequiredFactDto[];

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

  @ApiPropertyOptional({
    description:
      '判官输入规范版本覆盖（v1–v9）。不传时读 EVAL_JUDGE_SPEC；仍无配置时跟随答案事实契约开关（switches.answerFactContractEnabled）：开启默认 v9，关闭默认 v7。v7 配合 correctness-v3（知识库为唯一权威），v8 配合 correctness-v4（契约必答事实），v9 配合 correctness-v5（契约 v2 事实分级）。',
    enum: ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'v9'],
  })
  @IsOptional()
  @IsIn(['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'v9'])
  judgeSpecVersion?: string;
}
