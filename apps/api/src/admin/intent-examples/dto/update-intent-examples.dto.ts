import {
  IsArray,
  IsString,
  IsOptional,
  IsIn,
  IsInt,
  Min,
  ArrayMinSize,
  ArrayMaxSize,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateIntentExamplesDto {
  @IsArray()
  @IsString({ each: true })
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  sentences!: string[];

  @IsOptional()
  @IsString()
  @IsIn(['append', 'replace'])
  mode?: 'append' | 'replace';

  /** 可选 CAS：页面当前看到的配置版本号，不匹配返回 409。 */
  @IsOptional()
  @IsInt()
  @Min(1)
  @ApiPropertyOptional({ description: '期望的配置版本号（并发控制）' })
  expectedVersion?: number;
}
