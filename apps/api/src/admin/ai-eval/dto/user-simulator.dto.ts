import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import {
  USER_SIMULATOR_HISTORY_LIMIT,
  USER_SIMULATOR_MESSAGE_MAX_CHARS,
} from '../user-simulator-spec';

export const USER_SIMULATOR_ACTIONS = [
  'claim_coupon',
  'redeem_code',
  'draw',
  'create_address',
  'update_address',
  'delete_address',
  'withdraw',
] as const;

export type UserSimulatorAction = (typeof USER_SIMULATOR_ACTIONS)[number];

export class UserSimulatorHistoryMessageDto {
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @IsString()
  @MaxLength(USER_SIMULATOR_MESSAGE_MAX_CHARS * 2)
  content!: string;
}

export class UserSimulatorNextDto {
  @IsIn(USER_SIMULATOR_ACTIONS)
  action!: UserSimulatorAction;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  goal!: string;

  @IsObject()
  facts!: Record<string, unknown>;

  @IsArray()
  @ArrayMaxSize(USER_SIMULATOR_HISTORY_LIMIT)
  @ValidateNested({ each: true })
  @Type(() => UserSimulatorHistoryMessageDto)
  history!: UserSimulatorHistoryMessageDto[];
}
