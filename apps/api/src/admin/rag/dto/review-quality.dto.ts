import { IsOptional, IsString, MaxLength } from 'class-validator';

export class ReviewQualityDto {
  /** 可选复核备注；空串按无备注处理，超长 400。 */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
