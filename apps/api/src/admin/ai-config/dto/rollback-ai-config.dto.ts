import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

/** 回滚到某个历史版本：以该版本的值创建一个新版本，不删除历史。 */
export class RollbackAiConfigDto {
  @ApiProperty({ description: '要恢复的历史版本号' })
  @IsInt()
  @Min(1)
  version!: number;

  @ApiProperty({ description: '修改前读到的当前版本号' })
  @IsInt()
  @Min(0)
  expectedVersion!: number;

  @ApiPropertyOptional({ description: '回滚原因（进入审计）' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({ description: '危险项写入时必须为 true' })
  @IsOptional()
  @IsBoolean()
  confirm?: boolean;
}

/** 恢复默认：删除 DB 覆盖，回到 env/default，并留一条版本记录。 */
export class ResetAiConfigDto {
  @ApiProperty({ description: '修改前读到的当前版本号' })
  @IsInt()
  @Min(0)
  expectedVersion!: number;

  @ApiPropertyOptional({ description: '恢复默认的原因（进入审计）' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({ description: '危险项写入时必须为 true' })
  @IsOptional()
  @IsBoolean()
  confirm?: boolean;
}
