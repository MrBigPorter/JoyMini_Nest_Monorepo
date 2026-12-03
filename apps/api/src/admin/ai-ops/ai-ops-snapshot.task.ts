import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { RedisLockService } from '@api/common/redis/redis-lock.service';
import {
  AiOpsSnapshotService,
  SnapshotRecentResult,
} from './ai-ops-snapshot.service';

const LOCK_KEY = 'ai-ops:snapshot';
const LOCK_TTL_MS = 30 * 60 * 1000;

export type AiOpsSnapshotTaskResult =
  | { skipped: false; results: SnapshotRecentResult[] }
  | { skipped: true; reason: 'lock_busy' }
  | { skipped: true; reason: 'lock_unavailable'; error: string };

/**
 * 每天 02:30 UTC 重算最近 3 个完整日。
 *
 * 多实例安全：用 Redis 锁串行化；拿不到锁（另一实例正在跑）直接跳过，
 * 不抛错、不查询数据。Redis 不可用同样只记录，等下一个调度周期。
 */
@Injectable()
export class AiOpsSnapshotTask {
  private readonly logger = new Logger(AiOpsSnapshotTask.name);

  constructor(
    private readonly snapshot: AiOpsSnapshotService,
    private readonly locks: RedisLockService,
  ) {}

  @Cron('30 2 * * *', { timeZone: 'UTC' })
  async handleDailySnapshot(): Promise<AiOpsSnapshotTaskResult> {
    try {
      const results = await this.locks.runWithLock(
        LOCK_KEY,
        LOCK_TTL_MS,
        () => this.snapshot.snapshotRecentDays(3),
        false,
      );

      if (!results) {
        this.logger.warn('[ai-ops] snapshot skipped: lock busy');
        return { skipped: true, reason: 'lock_busy' };
      }

      return { skipped: false, results };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`[ai-ops] snapshot skipped: ${message}`);
      return { skipped: true, reason: 'lock_unavailable', error: message };
    }
  }
}
