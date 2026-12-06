import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsDefined,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * 配置写入。
 *
 * `expectedVersion` 必填（未覆盖为 0），服务端用 CAS 实现「读到哪版就改哪版」；
 * 并发修改会让后到者 409，而不是静默覆盖。
 */
export class UpdateAiConfigDto {
  @ApiProperty({
    description: '新值；类型由 /admin/ai-config/schema 声明',
  })
  @IsDefined()
  value!: unknown;

  @ApiProperty({ description: '修改前读到的版本号；未覆盖为 0' })
  @IsInt()
  @Min(0)
  expectedVersion!: number;

  @ApiPropertyOptional({ description: '修改原因（进入审计）' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({ description: '危险项写入时必须为 true' })
  @IsOptional()
  @IsBoolean()
  confirm?: boolean;
}
