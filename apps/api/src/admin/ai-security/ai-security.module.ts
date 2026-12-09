import { Module } from '@nestjs/common';
import { AiConfigModule } from '@api/admin/ai-config/ai-config.module';
import { AiSecurityController } from './ai-security.controller';
import { AiSecurityService } from './ai-security.service';

@Module({
  imports: [AiConfigModule],
  controllers: [AiSecurityController],
  providers: [AiSecurityService],
})
export class AiSecurityAdminModule {}
