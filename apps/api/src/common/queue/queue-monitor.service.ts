import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import { EMBEDDING_QUEUE } from '@api/common/ai/queues/embedding/embedding-queue.constants';
import { AI_PROCESSING_QUEUE } from '@api/common/queue/ai-queue.module';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { RAG_EMBEDDING_QUEUE } from '@api/admin/rag/rag-embedding-queue.constants';

export interface QueueStats {
  name: string;
  /**
   * 本轮统计是否真的读到了队列。
   *
   * Redis 断开时 BullMQ 的计数调用会抛错，此时 available=false，
   * 各计数只是占位 0，页面必须显示「未知」而不是 0。
   */
  available: boolean;
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  delayed: number;
  paused: number;
  total: number;
  isPaused: boolean;
  rateLimit?: {
    max: number;
    duration: number;
  };
}

export interface JobStats {
  type: string;
  count: number;
  lastCompleted?: Date;
  lastFailed?: Date;
  avgProcessingTime?: number;
}

export interface QueueMonitoringResponse {
  queues: QueueStats[];
  jobStats: Record<string, JobStats[]>;
  timestamp: Date;
  totalJobs: number;
  system: {
    redisConnected: boolean;
    uptime: number;
    memoryUsage: NodeJS.MemoryUsage;
  };
}

@Injectable()
export class QueueMonitorService {
  private readonly logger = new Logger(QueueMonitorService.name);
  private readonly queueNames = [
    'blog-ai',
    'avatar',
    'group_settlement',
    EMBEDDING_QUEUE,
    AI_PROCESSING_QUEUE,
    RAG_EMBEDDING_QUEUE,
  ];

  constructor(
    @InjectQueue('blog-ai') private blogAiQueue: Queue,
    @InjectQueue('avatar') private avatarQueue: Queue,
    @InjectQueue('group_settlement') private settlementQueue: Queue,
    @InjectQueue(EMBEDDING_QUEUE) private embeddingQueue: Queue,
    @InjectQueue(AI_PROCESSING_QUEUE) private aiProcessingQueue: Queue,
    @InjectQueue(RAG_EMBEDDING_QUEUE) private ragEmbeddingQueue: Queue,
    private configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  async getQueueStats(): Promise<QueueMonitoringResponse> {
    const queuePromises = this.queueNames.map(async (queueName) => {
      return this.getQueueStatsByName(queueName);
    });

    const queues = await Promise.all(queuePromises);
    const jobStats = await this.getJobStats();
    const totalJobs = queues.reduce((sum, queue) => sum + queue.total, 0);

    return {
      queues,
      jobStats,
      timestamp: new Date(),
      totalJobs,
      system: await this.getSystemStats(),
    };
  }

  private async getQueueStatsByName(queueName: string): Promise<QueueStats> {
    let queue: Queue;
    switch (queueName) {
      case 'blog-ai':
        queue = this.blogAiQueue;
        break;
      case 'avatar':
        queue = this.avatarQueue;
        break;
      case 'group_settlement':
        queue = this.settlementQueue;
        break;
      case EMBEDDING_QUEUE:
        queue = this.embeddingQueue;
        break;
      case AI_PROCESSING_QUEUE:
        queue = this.aiProcessingQueue;
        break;
      case RAG_EMBEDDING_QUEUE:
        queue = this.ragEmbeddingQueue;
        break;
      default:
        throw new Error(`Unknown queue: ${queueName}`);
    }

    try {
      const [waiting, active, completed, failed, delayed] = await Promise.all([
        queue.getWaitingCount(),
        queue.getActiveCount(),
        queue.getCompletedCount(),
        queue.getFailedCount(),
        queue.getDelayedCount(),
      ]);

      // Note: getPausedCount doesn't exist in BullMQ, we'll use isPaused instead
      const isPaused = await queue.isPaused();
      const paused = isPaused ? waiting + active + delayed : 0; // Estimate paused jobs
      const total = waiting + active + completed + failed + delayed;

      // Get rate limit config for blog-ai queue
      let rateLimit;
      if (queueName === 'blog-ai') {
        rateLimit = {
          max: 15, // Google免费配额 15 RPM
          duration: 60000, // 1分钟
        };
      }

      return {
        name: queueName,
        available: true,
        waiting,
        active,
        completed,
        failed,
        delayed,
        paused,
        total,
        isPaused,
        rateLimit,
      };
    } catch (error) {
      this.logger.error(`Failed to get stats for queue ${queueName}:`, error);
      // 依赖不可用时绝不能伪装成「队列为空」：0 会让运营以为系统正常。
      return {
        name: queueName,
        available: false,
        waiting: 0,
        active: 0,
        completed: 0,
        failed: 0,
        delayed: 0,
        paused: 0,
        total: 0,
        isPaused: false,
      };
    }
  }

  private async getJobStats(): Promise<Record<string, JobStats[]>> {
    const result: Record<string, JobStats[]> = {};

    // Get job stats for blog-ai queue
    const blogAiJobs = await this.getBlogAiJobStats();
    result['blog-ai'] = blogAiJobs;

    // Get job stats for avatar queue
    const avatarJobs = await this.getAvatarJobStats();
    result['avatar'] = avatarJobs;

    // Get job stats for settlement queue
    const settlementJobs = await this.getSettlementJobStats();
    result['group_settlement'] = settlementJobs;

    // Get job stats for embedding queue
    const embeddingJobs = await this.getEmbeddingJobStats();
    result[EMBEDDING_QUEUE] = embeddingJobs;

    // Get job stats for AI processing queue（死信查询走 getAiFailedJobs）
    result[AI_PROCESSING_QUEUE] = await this.getAiProcessingJobStats();
    result[RAG_EMBEDDING_QUEUE] = await this.getRagEmbeddingJobStats();

    return result;
  }

  private async getRagEmbeddingJobStats(): Promise<JobStats[]> {
    try {
      const jobs = await this.ragEmbeddingQueue.getJobs([
        'completed',
        'failed',
      ]);
      const completed = jobs.filter((j) => j.finishedOn && !j.failedReason);
      const failed = jobs.filter((j) => j.failedReason);

      return [
        {
          type: 'embed-document',
          count: jobs.length,
          lastCompleted:
            completed.length > 0
              ? new Date(Math.max(...completed.map((j) => j.finishedOn || 0)))
              : undefined,
          lastFailed:
            failed.length > 0
              ? new Date(Math.max(...failed.map((j) => j.finishedOn || 0)))
              : undefined,
        },
      ];
    } catch (error) {
      this.logger.error('Failed to get rag-embedding job stats:', error);
      return [];
    }
  }

  private async getAiProcessingJobStats(): Promise<JobStats[]> {
    try {
      const jobs = await this.aiProcessingQueue.getJobs([
        'completed',
        'failed',
      ]);
      const completed = jobs.filter((j) => j.finishedOn && !j.failedReason);
      const failed = jobs.filter((j) => j.failedReason);

      return [
        {
          type: 'process-message',
          count: jobs.length,
          lastCompleted:
            completed.length > 0
              ? new Date(Math.max(...completed.map((j) => j.finishedOn || 0)))
              : undefined,
          lastFailed:
            failed.length > 0
              ? new Date(Math.max(...failed.map((j) => j.finishedOn || 0)))
              : undefined,
        },
      ];
    } catch (error) {
      this.logger.error('Failed to get ai-processing job stats:', error);
      return [];
    }
  }

  private async getBlogAiJobStats(): Promise<JobStats[]> {
    try {
      const jobTypes = ['translate-article', 'moderate-comment', 'auto-reply'];
      const stats: JobStats[] = [];

      for (const jobType of jobTypes) {
        const jobs = await this.blogAiQueue.getJobs(['completed', 'failed']);
        const filteredJobs = jobs.filter((job) => job.name === jobType);

        if (filteredJobs.length > 0) {
          const completedJobs = filteredJobs.filter((job) => job.finishedOn);
          const failedJobs = filteredJobs.filter((job) => job.failedReason);

          const lastCompleted =
            completedJobs.length > 0
              ? new Date(
                  Math.max(...completedJobs.map((j) => j.finishedOn || 0)),
                )
              : undefined;

          const lastFailed =
            failedJobs.length > 0
              ? new Date(Math.max(...failedJobs.map((j) => j.finishedOn || 0)))
              : undefined;

          // Calculate average processing time
          let avgProcessingTime;
          if (completedJobs.length > 0) {
            const totalTime = completedJobs.reduce((sum, job) => {
              if (job.processedOn && job.finishedOn) {
                return sum + (job.finishedOn - job.processedOn);
              }
              return sum;
            }, 0);
            avgProcessingTime = totalTime / completedJobs.length;
          }

          stats.push({
            type: jobType,
            count: filteredJobs.length,
            lastCompleted,
            lastFailed,
            avgProcessingTime,
          });
        } else {
          stats.push({
            type: jobType,
            count: 0,
          });
        }
      }

      return stats;
    } catch (error) {
      this.logger.error('Failed to get blog-ai job stats:', error);
      return [];
    }
  }

  private async getAvatarJobStats(): Promise<JobStats[]> {
    try {
      const jobs = await this.avatarQueue.getJobs(['completed', 'failed']);

      return [
        {
          type: 'generate-avatar',
          count: jobs.length,
          lastCompleted:
            jobs.length > 0
              ? new Date(
                  Math.max(
                    ...jobs
                      .filter((j) => j.finishedOn)
                      .map((j) => j.finishedOn || 0),
                  ),
                )
              : undefined,
          lastFailed:
            jobs.length > 0
              ? new Date(
                  Math.max(
                    ...jobs
                      .filter((j) => j.failedReason)
                      .map((j) => j.finishedOn || 0),
                  ),
                )
              : undefined,
        },
      ];
    } catch (error) {
      this.logger.error('Failed to get avatar job stats:', error);
      return [];
    }
  }

  private async getSettlementJobStats(): Promise<JobStats[]> {
    try {
      const jobs = await this.settlementQueue.getJobs(['completed', 'failed']);

      return [
        {
          type: 'activate_orders',
          count: jobs.length,
          lastCompleted:
            jobs.length > 0
              ? new Date(
                  Math.max(
                    ...jobs
                      .filter((j) => j.finishedOn)
                      .map((j) => j.finishedOn || 0),
                  ),
                )
              : undefined,
          lastFailed:
            jobs.length > 0
              ? new Date(
                  Math.max(
                    ...jobs
                      .filter((j) => j.failedReason)
                      .map((j) => j.finishedOn || 0),
                  ),
                )
              : undefined,
        },
      ];
    } catch (error) {
      this.logger.error('Failed to get settlement job stats:', error);
      return [];
    }
  }

  private async getEmbeddingJobStats(): Promise<JobStats[]> {
    try {
      const jobs = await this.embeddingQueue.getJobs(['completed', 'failed']);

      return [
        {
          type: 'embed-sentence',
          count: jobs.length,
          lastCompleted:
            jobs.length > 0
              ? new Date(
                  Math.max(
                    ...jobs
                      .filter((j) => j.finishedOn)
                      .map((j) => j.finishedOn || 0),
                  ),
                )
              : undefined,
          lastFailed:
            jobs.length > 0
              ? new Date(
                  Math.max(
                    ...jobs
                      .filter((j) => j.failedReason)
                      .map((j) => j.finishedOn || 0),
                  ),
                )
              : undefined,
        },
      ];
    } catch (error) {
      this.logger.error('Failed to get embedding job stats:', error);
      return [];
    }
  }

  private async getSystemStats() {
    return {
      redisConnected: await this.checkRedisConnection(),
      uptime: process.uptime(),
      memoryUsage: process.memoryUsage(),
    };
  }

  private async checkRedisConnection(): Promise<boolean> {
    try {
      // Try to ping Redis through one of the queues
      const client = await this.blogAiQueue.client;
      // Use a simple Redis command to check connection
      await client.get('test-connection');
      return true;
    } catch (error) {
      this.logger.error('Redis connection check failed:', error);
      return false;
    }
  }

  async pauseQueue(queueName: string): Promise<boolean> {
    try {
      const queue = this.getQueueByName(queueName);
      await queue.pause();
      this.logger.log(`Queue ${queueName} paused`);
      return true;
    } catch (error) {
      this.logger.error(`Failed to pause queue ${queueName}:`, error);
      return false;
    }
  }

  async resumeQueue(queueName: string): Promise<boolean> {
    try {
      const queue = this.getQueueByName(queueName);
      await queue.resume();
      this.logger.log(`Queue ${queueName} resumed`);
      return true;
    } catch (error) {
      this.logger.error(`Failed to resume queue ${queueName}:`, error);
      return false;
    }
  }

  /**
   * 清理队列旧任务。
   *
   * 默认只清理已完成任务（completed）——失败任务是死信排查依据，
   * 必须显式传 includeFailed=true 才清理。queue/Redis 异常时向上抛出，
   * 由 controller 转成 { success:false }，避免把失败伪装成清理了 0 条。
   */
  async cleanQueue(
    queueName: string,
    grace: number = 1000 * 60 * 60 * 24,
    includeFailed = false,
  ): Promise<{ cleanedCount: number; failedCleanedCount: number }> {
    const queue = this.getQueueByName(queueName);

    // Clean completed jobs older than grace period
    const completedJobs = await queue.clean(grace, 1000, 'completed');
    const cleanedCount = Array.isArray(completedJobs)
      ? completedJobs.length
      : 0;

    let failedCleanedCount = 0;
    if (includeFailed) {
      const failedJobs = await queue.clean(grace, 1000, 'failed');
      failedCleanedCount = Array.isArray(failedJobs) ? failedJobs.length : 0;
    }

    this.logger.log(
      `Cleaned ${cleanedCount} completed and ${failedCleanedCount} failed jobs from queue ${queueName}` +
        (includeFailed ? '' : ' (failed cleanup skipped)'),
    );
    return { cleanedCount, failedCleanedCount };
  }

  private getQueueByName(queueName: string): Queue {
    switch (queueName) {
      case 'blog-ai':
        return this.blogAiQueue;
      case 'avatar':
        return this.avatarQueue;
      case 'group_settlement':
        return this.settlementQueue;
      case EMBEDDING_QUEUE:
        return this.embeddingQueue;
      case AI_PROCESSING_QUEUE:
        return this.aiProcessingQueue;
      case RAG_EMBEDDING_QUEUE:
        return this.ragEmbeddingQueue;
      default:
        throw new Error(`Unknown queue: ${queueName}`);
    }
  }

  // ── AI 死信：查询 / 单条重放 / 保留窗口清理 ──

  async getAiFailedJobs(limit = 50) {
    const take = Math.min(Math.max(limit, 1), 200);
    const jobs = await this.aiProcessingQueue.getFailed(0, take - 1);
    return jobs.map((job) => ({
      messageId: job.id,
      conversationId: (job.data as { conversationId?: string })?.conversationId,
      attemptsMade: job.attemptsMade,
      failedReason: job.failedReason,
      failedAt: job.finishedOn ? new Date(job.finishedOn) : null,
    }));
  }

  /**
   * 按 messageId 重放失败任务。
   *
   * 必须用 Job.retry()：failed job 仍占用 jobId，queue.add() 同 id 不会新增。
   * 重放前查 ChatMessage.triggerMessageId，已经有 AI 回复的任务直接拒绝，
   * 避免工具副作用被执行第二次。
   */
  async replayAiJob(messageId: string): Promise<{
    ok: boolean;
    reason?: string;
  }> {
    const replied = await this.prisma.chatMessage.findFirst({
      where: { triggerMessageId: messageId, source: 'ai' },
      select: { id: true },
    });
    if (replied) {
      return { ok: false, reason: 'already_replied' };
    }

    const job = await this.aiProcessingQueue.getJob(messageId);
    if (!job) return { ok: false, reason: 'job_not_found' };

    const state = await job.getState();
    if (state === 'failed') {
      await job.retry('failed', { resetAttemptsMade: true });
      this.logger.log(`[QueueMonitor] AI job replayed: messageId=${messageId}`);
      return { ok: true };
    }
    if (state === 'completed') {
      return { ok: false, reason: 'already_completed' };
    }
    return { ok: false, reason: `already_${state}` };
  }

  /**
   * 每天清理超过保留窗口的 AI 失败任务。
   * 默认 7 天，可用 AI_QUEUE_FAILED_RETENTION_DAYS 覆盖。
   */
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async cleanExpiredAiFailures(): Promise<void> {
    const days = Number(
      this.configService.get<string>('AI_QUEUE_FAILED_RETENTION_DAYS') ?? 7,
    );
    const retentionDays = Number.isFinite(days) && days > 0 ? days : 7;
    const graceMs = retentionDays * 24 * 60 * 60 * 1000;
    try {
      const removed = await this.aiProcessingQueue.clean(
        graceMs,
        1_000,
        'failed',
      );
      this.logger.log(
        `[QueueMonitor] cleaned ${removed.length} AI failed jobs older than ${retentionDays}d`,
      );
    } catch (error) {
      this.logger.error('Failed to clean ai-processing failed jobs:', error);
    }
  }
}
