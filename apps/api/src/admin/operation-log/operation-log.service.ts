import { Injectable } from '@nestjs/common';
import { PrismaService } from '@api/common/prisma/prisma.service';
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

@Injectable()
export class OperationLogService {
  constructor(private readonly prisma: PrismaService) {}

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

    // Filter by keyword (search in adminName, details, module)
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
