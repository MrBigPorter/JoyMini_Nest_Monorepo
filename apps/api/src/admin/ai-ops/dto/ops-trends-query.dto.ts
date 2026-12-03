import { Type } from 'class-transformer';
import { IsInt, IsOptional } from 'class-validator';

export class OpsTrendsQueryDto {
  /** 趋势窗口天数；service 内 clamp 到 1..90，缺省 30。 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  days?: number;
}
