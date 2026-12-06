import { Module } from '@nestjs/common';
import { AiConfigController } from './ai-config.controller';
import { AiConfigService } from './ai-config.service';
import { AiConfigCacheService } from './ai-config.cache.service';

/**
 * 配置中心。
 *
 * CacheService 必须导出：其他模块的消费方通过 DI 读取时用它；
 * 纯函数模块（injection-detector 等）走 `ai-config.runtime` 单例。
 */
@Module({
  controllers: [AiConfigController],
  providers: [AiConfigService, AiConfigCacheService],
  exports: [AiConfigService, AiConfigCacheService],
})
export class AiConfigModule {}
