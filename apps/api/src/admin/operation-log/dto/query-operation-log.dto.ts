import { IsOptional, IsString, IsInt, IsArray, Min } from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class QueryOperationLogDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  page?: number = 1;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  pageSize?: number = 10;

  @IsOptional()
  @IsString()
  adminId?: string;

  /**
   * 模块白名单，命中任一即返回。
   * 支持重复参数 `?module=a&module=b` 或逗号分隔 `?module=a,b`。
   */
  @IsOptional()
  @Transform(({ value }) => {
    if (value === undefined || value === null || value === '') return undefined;
    const raw: unknown[] = Array.isArray(value)
      ? value
      : String(value).split(',');
    const modules = raw
      .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
      .filter((entry) => entry.length > 0);
    return modules.length > 0 ? modules : undefined;
  })
  @IsArray()
  @IsString({ each: true })
  module?: string[];

  /** 操作类型，对应 AdminOperationLog.action，e.g. "LOGIN" / "CREATE" */
  @IsOptional()
  @IsString()
  action?: string;

  /** 目标对象过滤：匹配 details 中的 target（如文档 id、会话 id）。 */
  @IsOptional()
  @IsString()
  target?: string;

  @IsOptional()
  @IsString()
  requestId?: string;

  /** 关键词搜索（匹配 adminName / details / module） */
  @IsOptional()
  @IsString()
  keyword?: string;

  @IsOptional()
  @IsString()
  startDate?: string;

  @IsOptional()
  @IsString()
  endDate?: string;
}
