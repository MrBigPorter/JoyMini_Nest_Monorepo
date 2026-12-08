import { Type } from 'class-transformer';
import {
  IsIn,
  IsISO8601,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

/** 记忆质量统计的时间范围：`days` 与 `from/to` 二选一。 */
export class MemoryStatsQueryDto {
  @ApiPropertyOptional({
    description: '最近 N 天（默认 7，1–90）；与 from/to 二选一',
    minimum: 1,
    maximum: 90,
    default: 7,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  days?: number;

  @ApiPropertyOptional({ description: '起始时间（ISO 8601），需与 to 成对出现' })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ description: '结束时间（ISO 8601），需与 from 成对出现' })
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional({ description: '按天分桶，仅支持 day', enum: ['day'] })
  @IsOptional()
  @IsIn(['day'])
  groupBy?: 'day';

  @ApiPropertyOptional({
    description: 'Top keys 数量（默认 10，1–50）',
    minimum: 1,
    maximum: 50,
    default: 10,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  topKeys?: number;
}
