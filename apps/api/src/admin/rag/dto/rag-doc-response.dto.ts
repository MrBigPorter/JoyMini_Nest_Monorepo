import { Exclude, Expose, Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import { PaginatedResponseDto } from '@api/common/dto/paginated-response.dto';

@Exclude()
export class RagDocResponseDto {
  @ApiProperty()
  @Expose()
  id!: string;

  @ApiProperty()
  @Expose()
  title!: string;

  @ApiProperty()
  @Expose()
  domain!: string;

  @ApiProperty()
  @Expose()
  docId!: string;

  @ApiProperty({ type: [String] })
  @Expose()
  keywords!: string[];

  @ApiProperty()
  @Expose()
  locale!: string;

  @ApiProperty()
  @Expose()
  contentType!: string;

  @ApiProperty()
  @Expose()
  priority!: string;

  @ApiProperty()
  @Expose()
  content!: string;

  @ApiProperty({
    description: 'pdf-parse 输出（诚实基准线），用于双源对撞对比',
  })
  @Expose()
  rawContent!: string | null;

  @ApiProperty({ description: '原始文件 R2 URL（用于 PDF 预览）' })
  @Expose()
  fileUrl!: string | null;

  @ApiProperty({
    description: '双源对比结果（JSON），包含 diffRanges、wer、score 等',
  })
  @Expose()
  auditResult!: any;

  @ApiProperty()
  @Expose()
  isActive!: boolean;

  @ApiProperty()
  @Expose()
  version!: number;

  @ApiProperty({
    description:
      '处理状态: uploaded → parsed → chunked → embedded → indexed；入队失败为 failed',
  })
  @Expose()
  processStatus!: string;

  @ApiProperty({
    description: '最近一次处理失败原因（截断 500 字符）；成功路径清空',
  })
  @Expose()
  processError!: string | null;

  @ApiProperty({ description: '最近一次处理失败时间；成功路径清空' })
  @Expose()
  processFailedAt!: Date | null;

  @ApiProperty({
    description: '失败阶段: enqueue / parse / embedding / activate',
  })
  @Expose()
  processFailedStage!: string | null;

  @ApiProperty({ description: '已失败尝试次数；成功路径归零' })
  @Expose()
  processAttempts!: number;

  @ApiProperty({ description: '质量评分 0-100（null=未检查）' })
  @Expose()
  qualityScore!: number | null;

  @ApiProperty({ description: '质量标记（逗号分隔）' })
  @Expose()
  qualityFlags!: string | null;

  @ApiProperty({ description: '解析质量四项检查明细；null=未采集' })
  @Expose()
  parseChecks!: any;

  @ApiProperty({ description: '当前对外服务的版本' })
  @Expose()
  activeVersion!: number;

  @ApiProperty({ description: '源文件格式: md / pdf；null=历史数据未采集' })
  @Expose()
  sourceFormat!: string | null;

  @ApiProperty({ description: '源文件 MIME 类型；null=历史数据未采集' })
  @Expose()
  mimeType!: string | null;

  @ApiProperty({ description: '源文件字节数；null=历史数据未采集' })
  @Expose()
  fileSize!: number | null;

  @ApiProperty({ description: 'PDF 页数；非 PDF 为 null' })
  @Expose()
  pageCount!: number | null;

  @ApiProperty({ description: '实际使用的解析器标识' })
  @Expose()
  parser!: string | null;

  @ApiProperty()
  @Expose()
  createdAt!: Date;

  @ApiProperty()
  @Expose()
  updatedAt!: Date;
}

export class RagDocListResponseDto extends PaginatedResponseDto<RagDocResponseDto> {
  @ApiProperty({ type: [RagDocResponseDto] })
  declare list: RagDocResponseDto[];
}
