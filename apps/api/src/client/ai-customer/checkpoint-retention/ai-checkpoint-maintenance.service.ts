import { Injectable, Logger } from '@nestjs/common';
import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';
import { incCounter } from '@api/common/metrics/metrics';

/** 清理来源，用于指标区分每日任务、注销与退群。 */
export type CheckpointCleanupScope = 'idle' | 'orphan' | 'account' | 'leave';

export type CheckpointDeleteFn = (threadId: string) => Promise<void>;

export interface CleanupResult {
  deleted: number;
  failed: number;
}

/**
 * 检查点清理的运行时入口。
 *
 * `AiCustomerService` 初始化 checkpointer 后把 `deleteThread` 注册进来；
 * 内存 / 降级模式下注册不可用，所有清理入口自动 no-op。
 *
 * 清理失败只记日志与指标，不向调用方抛出——注销与退群是主流程，
 * 不能因为后台维护失败而回滚。
 */
@Injectable()
export class AiCheckpointMaintenanceService {
  private readonly logger = new Logger(AiCheckpointMaintenanceService.name);
  private deleteFn: CheckpointDeleteFn | null = null;

  /**
   * 注册删除能力。传 `null` 表示当前不可用（内存或降级 checkpointer）。
   */
  registerCheckpointer(deleteThread: CheckpointDeleteFn | null): void {
    this.deleteFn = deleteThread;
  }

  /** 功能开关；默认关闭，只有显式 true 才启用。 */
  isEnabled(): boolean {
    return getAiConfig('switches.checkpointRetentionEnabled') === true;
  }

  /** 开关打开且 checkpointer 可用时才真正清理。 */
  isReady(): boolean {
    return this.isEnabled() && this.deleteFn !== null;
  }

  /**
   * 删除单个 thread；返回是否实际删除成功。
   * 未就绪时直接返回 false，不访问检查点表。
   */
  async deleteThread(
    threadId: string,
    scope: CheckpointCleanupScope,
  ): Promise<boolean> {
    if (!this.isReady() || !this.deleteFn) return false;
    try {
      await this.deleteFn(threadId);
      incCounter('ai_checkpoint_retention_deleted_total', { scope });
      return true;
    } catch (error) {
      incCounter('ai_checkpoint_retention_failed_total', { scope });
      this.logger.warn(
        `checkpoint delete failed (${scope}) thread=${threadId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }

  /** 批量清理（注销 / 退群用）；失败不影响调用方。 */
  async cleanupThreads(
    threadIds: Array<string | null | undefined>,
    scope: CheckpointCleanupScope,
  ): Promise<CleanupResult> {
    const unique = [...new Set(threadIds.filter((id): id is string => !!id))];
    const result: CleanupResult = { deleted: 0, failed: 0 };
    if (!this.isReady()) return result;

    for (const threadId of unique) {
      const ok = await this.deleteThread(threadId, scope);
      if (ok) result.deleted += 1;
      else result.failed += 1;
    }
    return result;
  }
}
