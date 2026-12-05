import { HealthController } from './health.controller';
import {
  resetAiRuntimeStatusForTest,
  setCheckpointerRuntimeStatus,
} from '@api/client/ai-customer/ai-runtime-status';

function makeController() {
  const prisma = { ping: jest.fn(async () => true) } as any;
  const config = {
    get: (key: string) => (key === 'NODE_ENV' ? 'test' : undefined),
  } as any;
  return new HealthController(prisma, config);
}

describe('HealthController · AI checkpointer 状态可见', () => {
  afterEach(() => resetAiRuntimeStatusForTest());

  it.each([
    ['postgres', false],
    ['memory', true],
    ['memory-degraded', true],
  ] as const)('%s 模式在健康检查中可见（degraded=%s）', async (mode, degraded) => {
    setCheckpointerRuntimeStatus({ mode, degraded });
    const controller = makeController();

    const body = await controller.health();

    expect(body.checks.aiCheckpointer).toMatchObject({ mode, degraded });
    expect(body.envStatus.aiCheckpointerMode).toBe(mode);
    expect(body.envStatus.aiCheckpointerDegraded).toBe(degraded);
  });
});
