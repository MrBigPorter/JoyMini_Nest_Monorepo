import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import {
  FEEDBACK_ERROR_TYPES,
  FEEDBACK_FAILURE_KINDS,
  FEEDBACK_RESOLUTIONS,
  FEEDBACK_TRAFFICS,
  FeedbackErrorType,
  FeedbackFailureKind,
  FeedbackResolution,
  FeedbackSignal,
  FeedbackSource,
  FeedbackTraffic,
} from '@api/common/ai/ai-feedback.service';

export class QueryAiFeedbackDto {
  @IsOptional()
  @IsIn(['explicit', 'implicit'])
  source?: FeedbackSource;

  @IsOptional()
  @IsIn(['transferred', 'repeated_question', 'abandoned'])
  signal?: FeedbackSignal;

  @IsOptional()
  @IsIn(FEEDBACK_ERROR_TYPES as unknown as string[])
  errorType?: FeedbackErrorType;

  @IsOptional()
  @IsIn(['PENDING', 'REVIEWED', 'IGNORED'])
  reviewStatus?: 'PENDING' | 'REVIEWED' | 'IGNORED';

  @IsOptional()
  @IsIn(FEEDBACK_FAILURE_KINDS as unknown as string[])
  failureKind?: FeedbackFailureKind;

  @IsOptional()
  @IsIn(FEEDBACK_RESOLUTIONS as unknown as string[])
  resolution?: FeedbackResolution;

  @IsOptional()
  @IsIn(['TODO', 'SIGNAL'])
  queue?: 'TODO' | 'SIGNAL';

  /** 流量口径；缺省 = business（业务口径，排除验收流量）。 */
  @IsOptional()
  @IsIn(FEEDBACK_TRAFFICS as unknown as string[])
  traffic?: FeedbackTraffic;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}
