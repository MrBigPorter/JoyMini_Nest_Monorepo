// controller 在 DI 元数据里引用 AiCustomerService；它牵连 meilisearch（ESM）等重依赖。
// 本测试只用 mock 的 chatStream，不需要加载真实 service。
jest.mock('./ai-customer.service', () => ({
  AiCustomerService: class AiCustomerService {},
}));

import { AiCustomerController } from './ai-customer.controller';

/**
 * 断连取消（P1-4）：客户端断开 SSE 后，controller 必须 abort 传给
 * aiCustomerService.chatStream 的 AbortSignal，否则 LangGraph 会继续推理、
 * 继续扣 token、继续把半截 AI 回复写进会话。
 *
 * 两个 SSE 入口都要覆盖：
 *   1. 两阶段 GET /chat/stream/:streamId（生产路径）
 *   2. 旧版 POST /chat-stream（deprecated，但仍在）
 */

interface SseRes {
  setHeader: jest.Mock;
  flushHeaders: jest.Mock;
  write: jest.Mock;
  end: jest.Mock;
  status: jest.Mock;
  json: jest.Mock;
  on: jest.Mock;
  emit: (event: string) => void;
}

function makeRes(): SseRes {
  const listeners: Record<string, Array<() => void>> = {};
  return {
    setHeader: jest.fn(),
    flushHeaders: jest.fn(),
    write: jest.fn(),
    end: jest.fn(),
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
    on: jest.fn((event: string, cb: () => void) => {
      (listeners[event] ||= []).push(cb);
    }),
    emit(event: string) {
      (listeners[event] ?? []).forEach((cb) => cb());
    },
  };
}

function makeController() {
  const chatStream = jest.fn();
  const rateLimiter = {
    tryAcquireStream: jest.fn(async () => ({ ok: true })),
    releaseStream: jest.fn(),
    tryAcquire: jest.fn(async () => ({ ok: true })),
    release: jest.fn(),
  } as any;
  const reservationStore = {
    consume: jest.fn(),
  } as any;
  const controller = new AiCustomerController(
    { chatStream } as any,
    rateLimiter,
    reservationStore,
  );
  return { controller, chatStream, rateLimiter, reservationStore };
}

/** 让 chatStream 停在未完成状态，方便测试在流中途触发 close */
function captureCallbacks() {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let captured: any;
  const chatStreamMock = jest.fn(
    async (_message: string, _userId: string, _sessionId: string, cbs: any) => {
      captured = cbs;
      await pending;
    },
  );
  return {
    chatStreamMock,
    getCallbacks: () => captured,
    release: () => release(),
  };
}

describe('AiCustomerController · 断连中止推理（P1-4）', () => {
  it('两阶段 SSE：客户端断开时 abort 传给 chatStream 的 signal', async () => {
    const res = makeRes();
    const pending = captureCallbacks();
    const { controller, reservationStore } = makeController();
    (controller as any).aiCustomerService.chatStream = pending.chatStreamMock;
    reservationStore.consume.mockResolvedValue({
      streamId: 's-1',
      userId: 'u-1',
      message: 'hello',
      sessionId: 'sess-1',
      conversationId: 'conv-1',
      ip: '127.0.0.1',
      device: { deviceId: 'dev-1' },
    });

    const run = controller.chatStream('s-1', 'u-1', { id: 'trace-1' }, res);

    // 等 chatStream 被调用、拿到回调对象
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    const callbacks = pending.getCallbacks();
    expect(callbacks.signal).toBeDefined();
    expect(callbacks.signal.aborted).toBe(false);

    // 模拟客户端关闭连接
    res.emit('close');

    expect(callbacks.signal.aborted).toBe(true);

    pending.release();
    await run;
  });

  it('旧版 POST /chat-stream：客户端断开时同样 abort signal', async () => {
    const res = makeRes();
    const pending = captureCallbacks();
    const { controller } = makeController();
    (controller as any).aiCustomerService.chatStream = pending.chatStreamMock;

    const run = controller.chatStreamLegacy(
      { message: 'hello', sessionId: 'sess-1' } as any,
      'u-1',
      '127.0.0.1',
      { deviceId: 'dev-1' },
      { id: 'trace-1' },
      res,
    );

    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    const callbacks = pending.getCallbacks();
    expect(callbacks.signal).toBeDefined();
    expect(callbacks.signal.aborted).toBe(false);

    res.emit('close');

    expect(callbacks.signal.aborted).toBe(true);

    pending.release();
    await run;
  });
});
