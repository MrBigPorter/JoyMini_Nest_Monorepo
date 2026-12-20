import { HealthController } from './health.controller';
import {
  resetAiRuntimeStatusForTest,
  setCheckpointerRuntimeStatus,
} from '@api/client/ai-customer/ai-runtime-status';

function makeController(pingResult = true) {
  const prisma = { ping: jest.fn(async () => pingResult) } as any;
  const config = {
    get: (key: string) => (key === 'NODE_ENV' ? 'test' : undefined),
  } as any;
  return { controller: new HealthController(prisma, config), prisma };
}

function makeRes() {
  return { status: jest.fn().mockReturnThis() } as any;
}

describe('HealthController · AI checkpointer 状态可见', () => {
  afterEach(() => resetAiRuntimeStatusForTest());

  it.each([
    ['postgres', false],
    ['memory', true],
    ['memory-degraded', true],
  ] as const)(
    '%s 模式在健康检查中可见（degraded=%s）',
    async (mode, degraded) => {
      setCheckpointerRuntimeStatus({ mode, degraded });
      const { controller } = makeController();

      const body = await controller.health();

      expect(body.checks.aiCheckpointer).toMatchObject({ mode, degraded });
      expect(body.envStatus.aiCheckpointerMode).toBe(mode);
      expect(body.envStatus.aiCheckpointerDegraded).toBe(degraded);
    },
  );
});

describe('HealthController · liveness / readiness 分级（P1-9）', () => {
  it('live() 恒返回 ok，不依赖 DB', async () => {
    const { controller, prisma } = makeController(false);

    const body = await controller.live();

    expect(body.status).toBe('ok');
    expect(prisma.ping).not.toHaveBeenCalled();
  });

  it('ready() 在 DB 可达时返回 ok，不设 503', async () => {
    const { controller } = makeController(true);
    const res = makeRes();

    const body = await controller.ready(res);

    expect(body.status).toBe('ok');
    expect(body.checks.db).toBe(true);
    expect(res.status).not.toHaveBeenCalledWith(503);
  });

  it('ready() 在 DB 不可达时返回 503', async () => {
    const { controller } = makeController(false);
    const res = makeRes();

    const body = await controller.ready(res);

    expect(body.status).toBe('degraded');
    expect(body.checks.db).toBe(false);
    expect(res.status).toHaveBeenCalledWith(503);
  });
});
