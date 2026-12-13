import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';

/** 回滚到历史版本：expectedVersion 用于 CAS，防止覆盖别人的并发修改。 */
export class RollbackDocumentVersionDto {
  @IsInt()
  @Min(1)
  // knowledge_documents.version 是 SmallInt；超出范围直接 400，避免落到
  // Prisma 的 INT2 转换错误变成 500。
  @Max(32767)
  @ApiProperty({
    description: '运营看到的文档当前版本号；不匹配返回 409',
    example: 3,
  })
  expectedVersion!: number;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  @ApiPropertyOptional({ description: '回滚原因（写入审计）' })
  reason?: string;
}

/** 版本列表分页参数。 */
export class ListDocumentVersionsDto {
  @IsOptional()
  @Transform(({ value }) => (value === undefined ? undefined : Number(value)))
  @IsInt()
  @Min(1)
  @Max(32767)
  @ApiPropertyOptional({ description: '从该版本号之后继续取（不含）' })
  cursor?: number;

  @IsOptional()
  @Transform(({ value }) => (value === undefined ? undefined : Number(value)))
  @IsInt()
  @Min(1)
  @Max(100)
  @ApiPropertyOptional({ description: '每页条数', default: 20 })
  pageSize?: number;
}
