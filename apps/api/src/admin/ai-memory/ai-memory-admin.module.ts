import { Module } from '@nestjs/common';
import { AiMemoryAdminController } from './ai-memory-admin.controller';
import { AiMemoryAdminService } from './ai-memory-admin.service';

@Module({
  controllers: [AiMemoryAdminController],
  providers: [AiMemoryAdminService],
  exports: [AiMemoryAdminService],
})
export class AiMemoryAdminModule {}
