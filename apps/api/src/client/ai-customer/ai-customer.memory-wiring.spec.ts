// ============================================================
// chatStream 与长期记忆的接线：每轮读一次、注入图入参、异步抽取不阻塞
// 对应 spec: ai-customer/agent-memory
//   - 记忆注入必须覆盖所有回答路径
//   - 记忆不得写入会话消息通道
//   - 记忆写入失败不得阻断回复
// ============================================================

jest.mock('uuid', () => ({ v4: jest.fn(() => 'test-token') }));
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));

import { AiCustomerService } from './ai-customer.service';

function callbacks() {
  return {
    onToken: jest.fn(),
    onStep: jest.fn(),
    onDone: jest.fn(),
    onError: jest.fn(),
    onTransfer: jest.fn(),
  };
}

function makeHarness(memoryPrompt = '## User Memory\n- [fact] city: 上海') {
  const memory = {
    getMemoryPrompt: jest.fn().mockResolvedValue(memoryPrompt),
    recordFromUserMessage: jest.fn().mockResolvedValue(1),
  };
  const usage = {
    assertWithinQuota: jest.fn().mockResolvedValue(undefined),
    assertWithinSessionQuota: jest.fn().mockResolvedValue(undefined),
    recordUsage: jest.fn().mockResolvedValue(undefined),
    recordSessionUsage: jest.fn().mockResolvedValue(undefined),
  };
  const prisma = {
    conversation: {
      findUnique: jest.fn().mockResolvedValue({
        type: 'SUPPORT',
        status: 1, // ConversationStatus.NORMAL
        handlerId: null,
        threadId: 'thread-1',
        aiMetadata: null,
      }),
    },
  };
  const unused = () => ({}) as any;

  const service = new AiCustomerService(
    unused(), // ConfigService
    unused(), // ToolRegistryService
    unused(), // AiService
    prisma as any, // PrismaService
    unused(), // RagRetrievalService
    unused(), // PromptResolverService
    unused(), // MeilisearchService
    memory as any, // AiMemoryService
    unused(), // EventsGateway
    unused(), // AiActionConfirmService
    usage as any, // AiUsageService
    unused(), // ClientWalletService
    unused(), // ClientCouponService
    unused(), // LuckyDrawService
    unused(), // AddressService
    unused(), // OtpService
    unused(), // RedisService
    unused(), // EventEmitter2
    unused(), // AiFeedbackService
    unused(), // FlowStateVersioningService
    unused(), // AiConversationDebugService
  );
  (service as any).compiledGraph = {};

  jest
    .spyOn(service as any, 'prepareThread')
    .mockResolvedValue({ threadId: 'thread-1', lastMsgSeqId: 0 });
  jest.spyOn(service as any, 'resolveMemberIds').mockResolvedValue([]);
  jest
    .spyOn(service as any, 'snapshotBeforeStream')
    .mockResolvedValue({ prevCount: 0 });
  jest
    .spyOn(service as any, 'broadcastThinking')
    .mockImplementation(() => undefined);
  jest.spyOn(service as any, 'resolveRollingSummary').mockResolvedValue(null);

  const runEventStream = jest
    .spyOn(service as any, 'runEventStream')
    .mockResolvedValue({
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
    });
  const finalize = jest
    .spyOn(service as any, 'finalizeAfterStream')
    .mockResolvedValue({
      status: 'success',
      finalState: {},
      newMessages: [],
      ragSources: [],
      transferReason: undefined,
    });
  jest.spyOn(service as any, 'recordReplyTrace').mockResolvedValue(undefined);

  return { service, memory, usage, runEventStream, finalize };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('chatStream 记忆接线', () => {
  it('每轮调用一次 getMemoryPrompt(userId, message)，结果作为图入参注入', async () => {
    const { service, memory, runEventStream } = makeHarness();
    const cb = callbacks();

    await service.chatStream('我在上海', 'u1', 's1', cb);

    expect(memory.getMemoryPrompt).toHaveBeenCalledTimes(1);
    expect(memory.getMemoryPrompt).toHaveBeenCalledWith('u1', '我在上海');
    // 第 10 个参数是 userMemory；用户消息保持原文，不被记忆污染。
    const args = runEventStream.mock.calls[0];
    expect(args[9]).toContain('city: 上海');
    expect(args[1]).toBe('我在上海');
    expect(cb.onError).not.toHaveBeenCalled();
    // 先读记忆，再跑图。
    expect(memory.getMemoryPrompt.mock.invocationCallOrder[0]).toBeLessThan(
      runEventStream.mock.invocationCallOrder[0],
    );
  });

  it('异步抽取以原消息与来源 id 触发，失败不影响本轮回复', async () => {
    const { service, memory, finalize } = makeHarness();
    memory.recordFromUserMessage.mockRejectedValue(new Error('extract down'));
    const cb = callbacks();

    await service.chatStream('我在上海', 'u1', 's1', cb, 'c1', 'web', {}, 'm1');
    await flush();

    expect(memory.recordFromUserMessage).toHaveBeenCalledWith({
      userId: 'u1',
      conversationId: 'c1',
      messageId: 'm1',
      text: '我在上海',
    });
    expect(finalize).toHaveBeenCalled();
    expect(cb.onError).not.toHaveBeenCalled();
  });

  it('没有可用记忆（空串）时照常跑图', async () => {
    const { service, memory, runEventStream } = makeHarness('');
    const cb = callbacks();

    await service.chatStream('你好', 'u1', 's1', cb);

    expect(memory.getMemoryPrompt).toHaveBeenCalledWith('u1', '你好');
    expect(runEventStream).toHaveBeenCalledTimes(1);
    expect(runEventStream.mock.calls[0][9]).toBe('');
    expect(cb.onError).not.toHaveBeenCalled();
  });

  it('记忆内容不会拼进用户消息或抽取输入', async () => {
    const { service, memory, runEventStream } = makeHarness(
      '- [preference] language: zh',
    );
    const cb = callbacks();

    await service.chatStream('我的订单到哪了', 'u1', 's1', cb);
    await flush();

    const original = '我的订单到哪了';
    expect(runEventStream.mock.calls[0][1]).toBe(original);
    expect(memory.recordFromUserMessage.mock.calls[0][0].text).toBe(original);
    expect(memory.recordFromUserMessage.mock.calls[0][0].text).not.toContain(
      'language',
    );
  });
});
