import { Injectable, Logger } from '@nestjs/common';
import { ConversationType } from '@prisma/client';
import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';
import { setGauge } from '@api/common/metrics/metrics';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AiCheckpointMaintenanceService } from './ai-checkpoint-maintenance.service';
import {
  DEFAULT_RETENTION_DAYS,
  IDLE_BATCH_SIZE,
  IDLE_MAX_BATCHES,
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  ORPHAN_BATCH_SIZE,
  ORPHAN_MAX_BATCHES,
  ORPHAN_THREAD_COUNT_SQL,
  orphanThreadBatchSql,
} from './checkpoint-retention.constants';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RetentionSummary {
  deleted: number;
  failed: number;
}

export interface OrphanSummary extends RetentionSummary {
  backlog: number;
}

/**
 * 检查点保留清理。
 *
 * - 过期会话：只处理 AI / 客服会话、未转人工、未失效且长期无消息的 thread。
 * - 孤儿 thread：会话已不存在的 thread，分批清理。
 * - 所有删除都经 `AiCheckpointMaintenanceService`，开关关闭或 checkpointer
 *   降级时自动 no-op。
 */
@Injectable()
export class AiCheckpointRetentionService {
  private readonly logger = new Logger(AiCheckpointRetentionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly maintenance: AiCheckpointMaintenanceService,
  ) {}

  /** 保留期：合法范围内取配置，非法时回落默认值并告警。 */
  resolveRetentionDays(): number {
    const raw = getAiConfig('checkpoints.retentionDays');
    if (
      typeof raw === 'number' &&
      Number.isFinite(raw) &&
      raw >= MIN_RETENTION_DAYS &&
      raw <= MAX_RETENTION_DAYS
    ) {
      return Math.floor(raw);
    }
    this.logger.warn(
      `checkpoints.retentionDays 非法（${String(
        raw,
      )}），回落 ${DEFAULT_RETENTION_DAYS} 天`,
    );
    return DEFAULT_RETENTION_DAYS;
  }

  /**
   * 清理超过保留期且不活跃的会话 thread。
   *
   * 先 CAS 把 `Conversation.threadId` 置空，成功后才删检查点：
   * 这样删除期间刚刚活跃的会话不会被误删。
   */
  async purgeIdle(now: Date = new Date()): Promise<RetentionSummary> {
    const summary: RetentionSummary = { deleted: 0, failed: 0 };
    if (!this.maintenance.isReady()) return summary;

    const cutoff = new Date(
      now.getTime() - this.resolveRetentionDays() * DAY_MS,
    );

    for (let batch = 0; batch < IDLE_MAX_BATCHES; batch += 1) {
      const rows = await this.prisma.conversation.findMany({
        where: {
          type: { in: [ConversationType.AI, ConversationType.SUPPORT] },
          threadId: { not: null },
          // 转人工待分配或人工处理中都跳过。
          handlerId: null,
          status: { not: 0 },
          OR: [
            { lastMsgTime: { lt: cutoff } },
            { lastMsgTime: null, createdAt: { lt: cutoff } },
          ],
        },
        select: { id: true, threadId: true },
        orderBy: [{ lastMsgTime: 'asc' }, { id: 'asc' }],
        take: IDLE_BATCH_SIZE,
      });
      if (rows.length === 0) break;

      for (const row of rows) {
        if (!row.threadId) continue;
        const unlinked = await this.prisma.conversation.updateMany({
          where: { id: row.id, threadId: row.threadId },
          data: { threadId: null },
        });
        if (unlinked.count !== 1) {
          // 刚被并发激活：本轮跳过，不删检查点。
          continue;
        }
        const ok = await this.maintenance.deleteThread(row.threadId, 'idle');
        if (ok) summary.deleted += 1;
        else summary.failed += 1;
      }

      if (rows.length < IDLE_BATCH_SIZE) break;
    }

    if (summary.deleted > 0 || summary.failed > 0) {
      this.logger.log(
        `[checkpoint-retention] idle: deleted=${summary.deleted}, failed=${summary.failed}, cutoff=${cutoff.toISOString()}`,
      );
    }
    return summary;
  }

  /**
   * 清理会话已不存在的孤儿 thread，并把当前积压写入 gauge。
   */
  async purgeOrphans(): Promise<OrphanSummary> {
    const summary: OrphanSummary = { deleted: 0, failed: 0, backlog: 0 };
    if (!this.maintenance.isReady()) return summary;

    for (let batch = 0; batch < ORPHAN_MAX_BATCHES; batch += 1) {
      const rows = await this.prisma.$queryRaw<Array<{ threadId: string }>>(
        orphanThreadBatchSql(ORPHAN_BATCH_SIZE),
      );
      if (rows.length === 0) break;

      for (const row of rows) {
        const ok = await this.maintenance.deleteThread(row.threadId, 'orphan');
        if (ok) summary.deleted += 1;
        else summary.failed += 1;
      }

      if (rows.length < ORPHAN_BATCH_SIZE) break;
    }

    summary.backlog = await this.countOrphanThreads();
    setGauge('ai_checkpoint_retention_orphan_backlog', {}, summary.backlog);

    if (summary.deleted > 0 || summary.failed > 0) {
      this.logger.log(
        `[checkpoint-retention] orphan: deleted=${summary.deleted}, failed=${summary.failed}, backlog=${summary.backlog}`,
      );
    }
    return summary;
  }

  private async countOrphanThreads(): Promise<number> {
    const rows = await this.prisma.$queryRaw<Array<{ count: number }>>(
      ORPHAN_THREAD_COUNT_SQL,
    );
    return rows[0]?.count ?? 0;
  }
}
