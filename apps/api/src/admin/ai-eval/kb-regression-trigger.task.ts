import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { RedisLockService } from '@api/common/redis/redis-lock.service';
import { OperationLogService } from '../operation-log/operation-log.service';
import {
  GithubActionsClient,
  GithubWorkflowRun,
} from './github-actions.client';
import {
  KB_REGRESSION_TRIGGER_INFLIGHT_STATUSES,
  KB_REGRESSION_TRIGGER_TERMINAL_STATUSES,
  isTerminalTriggerStatus,
} from './kb-regression-trigger.constants';

/** 派发后 5 分钟仍拿不到 GitHub run：认定关联失败。 */
const ORPHAN_TIMEOUT_MS = 5 * 60 * 1000;
/** 任何在途触发超过 2 小时一律终结，避免永久占锁。 */
const INFLIGHT_TIMEOUT_MS = 2 * 60 * 60 * 1000;
/** 终态记录保留 180 天。 */
const RETENTION_MS = 180 * 24 * 60 * 60 * 1000;

interface InflightRow {
  id: string;
  status: string;
  githubRunId: string | null;
  githubRunUrl: string | null;
  requestedBy: string;
  createdAt: Date;
  dispatchedAt: Date | null;
}

/**
 * 在途触发的状态同步与超时回收。
 *
 * 多实例由 Redis 锁互斥；单次失败只记日志，不向调度器抛异常。
 */
@Injectable()
export class KbRegressionTriggerTask {
  private readonly logger = new Logger(KbRegressionTriggerTask.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly github: GithubActionsClient,
    private readonly lockService: RedisLockService,
    private readonly operationLog: OperationLogService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async sync(): Promise<void> {
    try {
      await this.lockService.runWithLock(
        'cron:kb_regression_trigger_sync',
        60 * 1000,
        () => this.syncInflight(),
        false,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`[eval] kb regression trigger sync failed: ${message}`);
    }
  }

  /** 每日清理 180 天前的终态记录；在途行永不删除。 */
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async cleanup(): Promise<void> {
    try {
      await this.lockService.runWithLock(
        'cron:kb_regression_trigger_cleanup',
        10 * 60 * 1000,
        () => this.purgeExpired(),
        false,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `[eval] kb regression trigger cleanup failed: ${message}`,
      );
    }
  }

  /** 可注入 now 便于测试；返回删除条数。 */
  async purgeExpired(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - RETENTION_MS);
    const result = await this.prisma.evalTriggerRequest.deleteMany({
      where: {
        status: { in: [...KB_REGRESSION_TRIGGER_TERMINAL_STATUSES] },
        finishedAt: { lt: cutoff },
      },
    });
    return result.count;
  }

  /** 可注入 now 便于测试；返回处理的条数。 */
  async syncInflight(now = new Date()): Promise<number> {
    const rows = (await this.prisma.evalTriggerRequest.findMany({
      where: { status: { in: [...KB_REGRESSION_TRIGGER_INFLIGHT_STATUSES] } },
    })) as InflightRow[];

    let handled = 0;
    for (const row of rows) {
      try {
        const changed = await this.syncRow(row, now);
        if (changed) handled += 1;
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unknown error';
        this.logger.warn(
          `[eval] kb regression trigger ${row.id} sync failed: ${message}`,
        );
      }
    }
    return handled;
  }

  private async syncRow(row: InflightRow, now: Date): Promise<boolean> {
    const ageMs = now.getTime() - row.createdAt.getTime();

    if (ageMs >= INFLIGHT_TIMEOUT_MS) {
      await this.finalize(row, 'FAILED', '触发超过 2 小时仍未结束，已标记失败');
      return true;
    }

    if (!row.githubRunId) {
      if (ageMs >= ORPHAN_TIMEOUT_MS) {
        await this.finalize(row, 'FAILED', '未找到对应的 GitHub 运行');
        return true;
      }
      // PENDING 表示派发请求还在处理中，此时查 GitHub 可能抢到别的运行。
      if (row.status === 'PENDING') return false;
      // 派发成功但当时没关联上 run（GitHub 有延迟）：窗口期内每分钟重试。
      const recovered = await this.findUnclaimedRun(row);
      if (!recovered) return false;
      return this.applyRun(row, recovered);
    }

    return this.applyRun(row, await this.github.getRun(row.githubRunId));
  }

  /** 按派发时间找回尚未被其他触发认领的运行。 */
  private async findUnclaimedRun(
    row: InflightRow,
  ): Promise<GithubWorkflowRun | null> {
    const since = (row.dispatchedAt ?? row.createdAt).toISOString();
    const run = await this.github.findRunAfter(since);
    if (!run) return null;
    const claimed = await this.prisma.evalTriggerRequest.findFirst({
      where: { githubRunId: String(run.id), id: { not: row.id } },
      select: { id: true },
    });
    return claimed ? null : run;
  }

  /** 把 GitHub 运行状态映射到触发行；返回是否产生写入。 */
  private async applyRun(
    row: InflightRow,
    run: GithubWorkflowRun,
  ): Promise<boolean> {
    if (run.status === 'completed') {
      if (run.conclusion === 'success') {
        await this.finalize(row, 'SUCCEEDED', null, run);
      } else {
        await this.finalize(
          row,
          'FAILED',
          `GitHub 运行结论：${run.conclusion ?? 'unknown'}`,
          run,
        );
      }
      return true;
    }

    if (row.status !== 'RUNNING' || row.githubRunId !== String(run.id)) {
      await this.prisma.evalTriggerRequest.update({
        where: { id: row.id },
        data: {
          status: 'RUNNING',
          githubRunId: String(run.id),
          githubRunUrl: run.html_url,
        },
      });
      return true;
    }
    return false;
  }

  private async finalize(
    row: InflightRow,
    status: 'SUCCEEDED' | 'FAILED',
    error: string | null,
    run?: GithubWorkflowRun,
  ): Promise<void> {
    if (!isTerminalTriggerStatus(status)) {
      throw new Error(`Unexpected terminal status: ${status}`);
    }

    await this.prisma.evalTriggerRequest.update({
      where: { id: row.id },
      data: {
        status,
        activeKey: null,
        finishedAt: new Date(),
        error,
        ...(run
          ? { githubRunId: String(run.id), githubRunUrl: run.html_url }
          : {}),
      },
    });

    try {
      await this.operationLog.log({
        adminId: row.requestedBy,
        adminName: row.requestedBy,
        module: 'ai-eval',
        action: 'kb_regression_trigger_finished',
        details: JSON.stringify({
          triggerId: row.id,
          status,
          conclusion: run?.conclusion ?? null,
          githubRunUrl: run?.html_url ?? row.githubRunUrl,
          error,
        }),
      });
    } catch (logError) {
      const message =
        logError instanceof Error ? logError.message : 'Unknown error';
      this.logger.warn(
        `[eval] kb regression trigger ${row.id} audit log failed: ${message}`,
      );
    }
  }
}
