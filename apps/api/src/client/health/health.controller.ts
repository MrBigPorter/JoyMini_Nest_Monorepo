import { Controller, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { getCheckpointerRuntimeStatus } from '@api/client/ai-customer/ai-runtime-status';

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  @Get()
  async health() {
    const db = await this.prisma.ping();
    const commitSha =
      this.configService.get<string>('APP_VERSION') || 'unknown';
    // AI 状态持久化降级必须对运维可见：postgres / memory / memory-degraded。
    const aiCheckpointer = getCheckpointerRuntimeStatus();
    const envStatus = {
      nodeEnv: this.configService.get<string>('NODE_ENV'),
      dbReachable: !!db,
      aiCheckpointerMode: aiCheckpointer.mode,
      aiCheckpointerDegraded: aiCheckpointer.degraded,
    };
    return {
      status: db ? 'ok' : 'degraded',
      commitSha,
      envStatus,
      checks: { db, aiCheckpointer },
      timestamp: new Date().toISOString(),
    };
  }
}
