import { Module } from '@nestjs/common';
import { RedisLockModule } from '@api/common/redis/redis-lock.module';
import { AiOpsFeaturesModule } from './ai-ops-features.module';
import { AiOpsSnapshotService } from './ai-ops-snapshot.service';
import { AiOpsSnapshotTask } from './ai-ops-snapshot.task';
import { AiOpsTrendsController } from './ai-ops-trends.controller';
import { AiOpsTrendsService } from './ai-ops-trends.service';

/**
 * 运营可观测模块：既有功能开关接口 + 每日指标快照 + 趋势读取。
 * 快照与趋势接口都挂在这里，避免 admin.module 逐个登记 provider。
 */
@Module({
  imports: [RedisLockModule, AiOpsFeaturesModule],
  controllers: [AiOpsTrendsController],
  providers: [AiOpsSnapshotService, AiOpsSnapshotTask, AiOpsTrendsService],
  exports: [AiOpsSnapshotService],
})
export class AiOpsModule {}
