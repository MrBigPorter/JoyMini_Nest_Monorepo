import { Type } from 'class-transformer';
import {
  IsDefined,
  IsInt,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { IsEvalExpectation } from './eval-input.validators';

/**
 * 会话轮次提升为校准样本。
 * `expect` 必须是至少一条可判分的期望要点；空值由服务层返回 400。
 */
export class PromoteAnnotationDto {
  @IsString()
  @MaxLength(32)
  conversationId!: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  turn!: number;

  @IsDefined()
  @IsEvalExpectation()
  expect!: string | Record<string, any>;
}
