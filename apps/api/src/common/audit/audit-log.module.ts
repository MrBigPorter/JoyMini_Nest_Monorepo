import { Global, Module } from '@nestjs/common';
import { PrismaModule } from '@api/common/prisma/prisma.module';
import { AuditLogService } from './audit-log.service';

/**
 * 全局模块：治理审计服务在多个 admin 模块中使用，
 * 注册一次即可注入，避免每个模块重复 imports。
 */
@Global()
@Module({
  imports: [PrismaModule],
  providers: [AuditLogService],
  exports: [AuditLogService],
})
export class AuditLogModule {}
