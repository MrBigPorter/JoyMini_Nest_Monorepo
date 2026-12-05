import { IsOptional, IsString, IsBoolean, IsIn } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { PaginateDto } from '@api/common/dto/paginate.dto';
import { Transform } from 'class-transformer';

export class QueryRagDocDto extends PaginateDto {
  @IsString()
  @IsOptional()
  @ApiPropertyOptional({
    description: '按域名过滤',
    enum: [
      'order',
      'wallet',
      'coupon',
      'product',
      'user',
      'kyc',
      'lucky-draw',
      'common',
    ],
  })
  domain?: string;

  @IsString()
  @IsOptional()
  @ApiPropertyOptional({ description: '搜索标题 + 内容' })
  search?: string;

  @IsString()
  @IsOptional()
  @ApiPropertyOptional({
    description: '按优先级过滤',
    enum: ['P0', 'P1', 'P2'],
  })
  priority?: string;

  @IsBoolean()
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @ApiPropertyOptional({ description: '是否启用', default: true })
  isActive?: boolean;

  /**
   * 删除状态筛选：
   *   - active（默认）：只看未删除文档
   *   - deleted：只看回收站里的文档
   *   - all：全部
   * 与 isActive 相互独立：isActive 表示启停，deletedAt 表示是否被删除。
   */
  @IsIn(['active', 'deleted', 'all'])
  @IsOptional()
  @ApiPropertyOptional({
    description: '按删除状态过滤',
    enum: ['active', 'deleted', 'all'],
    default: 'active',
  })
  status?: 'active' | 'deleted' | 'all';
}
