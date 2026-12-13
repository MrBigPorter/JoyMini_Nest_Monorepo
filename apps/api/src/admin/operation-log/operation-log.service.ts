import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { RedisService } from '@api/common/redis/redis.service';
import { QueryOperationLogDto } from './dto/query-operation-log.dto';
import { Prisma } from '@prisma/client';
import { TimeHelper } from '@lucky/shared';
import { parseAuditDetails } from '@api/common/audit/audit-log.util';

export const OPERATION_LOG_SOURCE = 'operation-log';

type OperationLogRow = Prisma.AdminOperationLogGetPayload<{
  include: {
    admin: { select: { id: true; username: true; realName: true } };
  };
}>;

/** 查询结果的归一化视图，与 flow 绑定审计（source='flow-binding'）保持同构。 */
export interface NormalizedOperationLog extends OperationLogRow {
  source: typeof OPERATION_LOG_SOURCE;
  actor: { id: string | null; name: string };
  target: string | null;
  from: string | number | null;
  to: string | number | null;
  reason: string | null;
}

const GENERIC_ACTION_FILTERS = new Set([
  'login',
  'logout',
  'create',
  'update',
  'delete',
  'audit',
  'export',
]);

export interface WriteLogParams {
  adminId: string;
  adminName: string;
  module: string;
  action: string;
  details?: string;
  requestIp?: string;
}

export interface AuditFacetValue {
  value: string;
  count: number;
}

/** module+action 组合计数，供管理端做 action 联动筛选。 */
export interface AuditFacetPair {
  module: string;
  action: string;
  count: number;
}

export interface AuditFacets {
  from: string;
  to: string;
  days: number;
  modules: AuditFacetValue[];
  actions: AuditFacetValue[];
  pairs: AuditFacetPair[];
}

const FACET_DEFAULT_DAYS = 7;
const FACET_MAX_DAYS = 90;
const FACET_CACHE_TTL_SECONDS = 60;
const FACET_CACHE_KEY_PREFIX = 'ai:audit:facets';

@Injectable()
export class OperationLogService {
  private readonly logger = new Logger(OperationLogService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /**
   * 写入一条操作日志（供其他 Service 调用）
   */
  async log(params: WriteLogParams): Promise<void> {
    await this.prisma.adminOperationLog.create({
      data: {
        adminId: params.adminId,
        adminName: params.adminName,
        module: params.module,
        action: params.action,
        details: params.details,
        requestIp: params.requestIp,
      },
    });
  }

  async getList(query: QueryOperationLogDto) {
    const {
      page = 1,
      pageSize = 10,
      adminId,
      module,
      action,
      target,
      requestId,
      keyword,
      startDate,
      endDate,
    } = query;

    const where: Prisma.AdminOperationLogWhereInput = {};

    // Filter by adminIdx
    if (adminId) {
      where.adminId = adminId;
    }

    // Filter by module whitelist (any match)
    const modules = (module ?? [])
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    if (modules.length > 0) {
      where.module = { in: modules };
    }

    // Filter by action (operationType)
    if (action && action !== 'ALL') {
      const normalizedAction = action.trim();
      const loweredAction = normalizedAction.toLowerCase();

      where.action = GENERIC_ACTION_FILTERS.has(loweredAction)
        ? { contains: loweredAction, mode: 'insensitive' }
        : { equals: normalizedAction, mode: 'insensitive' };
    }

    // Filter by keyword/target (search in adminName, details, module)
    if (target) {
      where.details = { contains: target.trim(), mode: 'insensitive' };
    }
    if (requestId) {
      where.requestId = requestId.trim();
    }
    if (keyword) {
      const trimmedKeyword = keyword.trim();
      where.OR = [
        { adminName: { contains: trimmedKeyword, mode: 'insensitive' } },
        { details: { contains: trimmedKeyword, mode: 'insensitive' } },
        { module: { contains: trimmedKeyword, mode: 'insensitive' } },
        { action: { contains: trimmedKeyword, mode: 'insensitive' } },
      ];
    }

    // Filter by date range
    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) {
        where.createdAt.gte = TimeHelper.getStartOfDay(startDate);
      }
      if (endDate) {
        where.createdAt.lte = TimeHelper.getEndOfDay(endDate);
      }
    }

    const [rows, total] = await Promise.all([
      this.prisma.adminOperationLog.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        // id 兜底，避免同一毫秒多条记录翻页重复/遗漏。
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: {
          admin: {
            select: {
              id: true,
              username: true,
              realName: true,
            },
          },
        },
      }),
      this.prisma.adminOperationLog.count({ where }),
    ]);

    return {
      list: rows.map((row) => this.normalizeRow(row)),
      total,
      page,
      pageSize,
    };
  }

  /**
   * 审计分面：时间窗内（默认 7 天）出现过的 module/action 及计数。
   * 结果缓存 60s；Redis 不可用时直接查库，接口仍返回 200。
   */
  async getFacets(input: { days?: number } = {}): Promise<AuditFacets> {
    const days = Math.min(
      Math.max(input.days ?? FACET_DEFAULT_DAYS, 1),
      FACET_MAX_DAYS,
    );
    const cacheKey = `${FACET_CACHE_KEY_PREFIX}:${days}`;

    try {
      const cached = await this.redis.get(cacheKey);
      if (cached) return JSON.parse(cached) as AuditFacets;
    } catch (error) {
      this.logger.warn(
        `[OperationLog] facets cache read failed, fallback to db: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const where: Prisma.AdminOperationLogWhereInput = {
      createdAt: { gte: since },
    };
    const [moduleRows, actionRows, pairRows] = await Promise.all([
      this.prisma.adminOperationLog.groupBy({
        by: ['module'],
        where,
        _count: { _all: true },
      }),
      this.prisma.adminOperationLog.groupBy({
        by: ['action'],
        where,
        _count: { _all: true },
      }),
      this.prisma.adminOperationLog.groupBy({
        by: ['module', 'action'],
        where,
        _count: { _all: true },
      }),
    ]);

    const toFacet = (
      rows: Array<{ _count: { _all: number } } & Record<string, unknown>>,
      field: 'module' | 'action',
    ): AuditFacetValue[] =>
      rows
        .map((row) => ({
          value: String(row[field]),
          count: row._count._all,
        }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));

    const result: AuditFacets = {
      from: since.toISOString(),
      to: new Date().toISOString(),
      days,
      modules: toFacet(moduleRows as any, 'module'),
      actions: toFacet(actionRows as any, 'action'),
      pairs: (pairRows as any[])
        .map((row) => ({
          module: String(row.module),
          action: String(row.action),
          count: row._count._all as number,
        }))
        .sort(
          (a, b) =>
            b.count - a.count ||
            a.module.localeCompare(b.module) ||
            a.action.localeCompare(b.action),
        ),
    };

    try {
      await this.redis.set(
        cacheKey,
        JSON.stringify(result),
        FACET_CACHE_TTL_SECONDS,
      );
    } catch (error) {
      this.logger.warn(
        `[OperationLog] facets cache write failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    return result;
  }

  /**
   * 按「模块 + 目标」查一条资源的历史，时间倒序。
   *
   * `target` 存在 `details` JSON 里，没有独立列；用带引号的精确子串
   * 匹配 `"target":"<id>"`，避免 `doc-1` 误命中 `doc-10`。
   */
  async getTargetHistory(input: {
    module: string;
    target: string;
    limit?: number;
  }) {
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
    const rows = await this.prisma.adminOperationLog.findMany({
      where: {
        module: input.module,
        details: { contains: `"target":"${input.target}"` },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      include: {
        admin: { select: { id: true, username: true, realName: true } },
      },
    });

    return {
      list: rows.map((row) => this.normalizeRow(row)),
      total: rows.length,
      module: input.module,
      target: input.target,
    };
  }

  /**
   * 把 `details` 里的审计字段提到顶层，便于治理审计视图统一渲染。
   * 解析失败时 target/from/to/reason 为 null，原始 `details` 原样保留。
   */
  private normalizeRow(row: OperationLogRow): NormalizedOperationLog {
    const parsed = parseAuditDetails(row.details);
    const details = parsed?.details ?? null;
    return {
      ...row,
      source: OPERATION_LOG_SOURCE,
      actor: { id: row.adminId, name: row.adminName },
      target: details?.target ?? null,
      from: details?.from ?? null,
      to: details?.to ?? null,
      reason: details?.reason ?? null,
    };
  }
}
