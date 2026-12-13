import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** 按「模块 + 目标」查一条资源的历史变更。 */
export class QueryAuditHistoryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @ApiProperty({ description: '审计模块，如 ai-eval / ai-security' })
  module!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @ApiProperty({ description: '审计目标 ID（写审计时记录的 target）' })
  target!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  @ApiPropertyOptional({ description: '返回条数上限', default: 50 })
  limit?: number;
}
