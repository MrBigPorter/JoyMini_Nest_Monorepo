import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';

/** 按快照回滚意图例句域配置。 */
export class RollbackIntentExampleVersionDto {
  @IsInt()
  @Min(1)
  // 与 DB 列同为 Int32；超出范围的输入应当是 400，而不是 Prisma 500。
  @Max(2147483647)
  @ApiProperty({
    description: '运营看到的配置当前版本号；不匹配返回 409',
    example: 2,
  })
  expectedVersion!: number;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  @ApiPropertyOptional({ description: '回滚原因（写入审计）' })
  reason?: string;
}

/** 版本列表分页参数。 */
export class ListIntentExampleVersionsDto {
  @IsOptional()
  @Transform(({ value }) => (value === undefined ? undefined : Number(value)))
  @IsInt()
  @Min(1)
  @Max(2147483647)
  @ApiPropertyOptional({ description: '从该版本号之后继续取（不含）' })
  cursor?: number;

  @IsOptional()
  @Transform(({ value }) => (value === undefined ? undefined : Number(value)))
  @IsInt()
  @Min(1)
  @Max(100)
  @ApiPropertyOptional({ description: '每页条数', default: 20 })
  pageSize?: number;
}
