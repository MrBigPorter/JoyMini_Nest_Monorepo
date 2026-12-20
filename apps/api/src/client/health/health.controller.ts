import { Controller, Get, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { getCheckpointerRuntimeStatus } from '@api/client/ai-customer/ai-runtime-status';

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * liveness：进程存活探针。只要进程还能响应就 200，不探测任何外部依赖。
   * 编排层用它区分「进程挂了」与「依赖不可用」。
   */
  @Get('live')
  live() {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * readiness：就绪探针。DB 不可达时返回 503，编排层 / LB 据此摘流量。
   * 只检查影响提供服务的硬依赖（DB）；AI checkpointer 降级等软降级
   * 仍通过 /health 诊断，不阻断就绪。
   */
  @Get('ready')
  async ready(@Res({ passthrough: true }) res: any) {
    const db = await this.prisma.ping();
    if (!db) {
      res.status(503);
    }
    return {
      status: db ? 'ok' : 'degraded',
      checks: { db },
      timestamp: new Date().toISOString(),
    };
  }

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
