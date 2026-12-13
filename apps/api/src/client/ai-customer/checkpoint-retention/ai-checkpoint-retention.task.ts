import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { RedisLockService } from '@api/common/redis/redis-lock.service';
import { AiCheckpointRetentionService } from './ai-checkpoint-retention.service';
import {
  CHECKPOINT_RETENTION_CRON,
  CHECKPOINT_RETENTION_LOCK_KEY,
  CHECKPOINT_RETENTION_LOCK_TTL_MS,
} from './checkpoint-retention.constants';

/**
 * 每日检查点清理。
 *
 * 多实例由 Redis 锁互斥；抢不到锁静默跳过。清理是后台维护，
 * 任何失败只记日志，不向调度器抛出。
 */
@Injectable()
export class AiCheckpointRetentionTask {
  private readonly logger = new Logger(AiCheckpointRetentionTask.name);

  constructor(
    private readonly lockService: RedisLockService,
    private readonly retention: AiCheckpointRetentionService,
  ) {}

  @Cron(CHECKPOINT_RETENTION_CRON, { timeZone: 'UTC' })
  async purge(): Promise<void> {
    try {
      const result = await this.lockService.runWithLock(
        CHECKPOINT_RETENTION_LOCK_KEY,
        CHECKPOINT_RETENTION_LOCK_TTL_MS,
        async () => ({
          idle: await this.retention.purgeIdle(),
          orphan: await this.retention.purgeOrphans(),
        }),
        false,
      );
      // undefined = 没抢到锁，本轮由其他实例负责。
      if (!result) return;

      if (result.idle.deleted + result.orphan.deleted > 0) {
        this.logger.log(
          `[checkpoint-retention] idle deleted=${result.idle.deleted} failed=${result.idle.failed}, ` +
            `orphan deleted=${result.orphan.deleted} failed=${result.orphan.failed} backlog=${result.orphan.backlog}`,
        );
      }
    } catch (error) {
      this.logger.error(
        `[checkpoint-retention] task failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
