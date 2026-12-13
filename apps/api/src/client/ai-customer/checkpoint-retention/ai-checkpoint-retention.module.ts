import { Global, Module } from '@nestjs/common';
import { AiCheckpointMaintenanceService } from './ai-checkpoint-maintenance.service';
import { AiCheckpointRetentionService } from './ai-checkpoint-retention.service';
import { AiCheckpointRetentionTask } from './ai-checkpoint-retention.task';

/**
 * 检查点保留清理模块。
 *
 * 全局导出维护服务，让 AiCustomerService 注册删除能力、
 * AuthService / ChatService 在删除会话后 best-effort 清理。
 */
@Global()
@Module({
  providers: [
    AiCheckpointMaintenanceService,
    AiCheckpointRetentionService,
    AiCheckpointRetentionTask,
  ],
  exports: [AiCheckpointMaintenanceService, AiCheckpointRetentionService],
})
export class AiCheckpointRetentionModule {}
