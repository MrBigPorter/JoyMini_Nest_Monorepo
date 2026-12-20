import { AiCustomerService } from './ai-customer.service';
import {
  renderMetrics,
  resetMetricsForTest,
} from '@api/common/metrics/metrics';
import {
  createProviderFallbackCollector,
  recordProviderFallback,
  recordProviderServed,
} from '@api/client/ai-customer/graph/provider-fallback-context';
import { PromptResolverService } from './knowledge/prompt-resolver.service';

jest.mock('uuid', () => ({ v4: jest.fn(() => 'test-token') }));
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));

/**
 * 链路覆盖的前置条件：一次 AI 回复必须尝试写一条 trace，
 * 且写入结果要能在 /metrics 看到，否则「没有链路」永远无法被发现。
 */
function makeService(recordTrace: jest.Mock) {
  const unused = () => ({}) as any;
  const prisma = {
    chatMessage: { findFirst: jest.fn(async () => ({ id: 'ai-msg-1' })) },
  };
  const service = new AiCustomerService(
    unused(),
    unused(),
    unused(),
    prisma as any,
    unused(),
    unused(),
    unused(),
    unused(),
    unused(),
    unused(),
    unused(),
    unused(),
    unused(),
    unused(),
    unused(),
    unused(),
    unused(),
    unused(),
    unused(),
    unused(),
    unused(),
    { recordTrace } as any,
  );
  return { service, prisma };
}

describe('AiCustomerService · trace coverage', () => {
  beforeEach(() => resetMetricsForTest());

  it('成功回复写一条 trace，并带上意图/RAG/LLM 三段 span', async () => {
    const recordTrace = jest.fn(async (_input: any) => ({ id: 'trace-1' }));
    const { service, prisma } = makeService(recordTrace);

    await (service as any).recordReplyTrace({
      message: '我要提现 500 到银行卡',
      userId: 'u1',
      conversationId: 'c1',
      triggerMessageId: 'm1',
      startedAt: Date.now() - 30,
      status: 'SUCCESS',
      finalState: {
        values: {
          intent: 'wallet',
          previousIntent: 'wallet',
          flowState: { activeFlow: 'BALANCE_QUERY', step: 'COMPLETED' },
        },
      },
      newMessages: [{ content: '好的' }],
      ragSources: [],
      streamUsage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 },
    });

    expect(prisma.chatMessage.findFirst).toHaveBeenCalled();
    expect(recordTrace).toHaveBeenCalledTimes(1);
    const input = recordTrace.mock.calls[0]![0] as any;
    expect(input).toMatchObject({
      conversationId: 'c1',
      triggerMessageId: 'm1',
      aiMessageId: 'ai-msg-1',
      status: 'SUCCESS',
      intent: 'wallet',
    });
    expect(input.spans.map((span: any) => span.type)).toEqual([
      'intent',
      'rag',
      'llm',
    ]);
    expect(renderMetrics()).toContain(
      'ai_trace_recorded_total{path="reply",result="ok"} 1',
    );
  });

  it('工具 span 带返回 payload，LLM span 带输入上下文与输出', async () => {
    const recordTrace = jest.fn(async (_input: any) => ({ id: 'trace-1' }));
    const { service } = makeService(recordTrace);

    await (service as any).recordReplyTrace({
      message: '查订单',
      userId: 'u1',
      conversationId: 'c1',
      startedAt: Date.now() - 20,
      status: 'SUCCESS',
      finalState: { values: { intent: 'order' } },
      newMessages: [{ content: '已查到订单 ORD-1' }],
      ragSources: [],
      streamUsage: {
        promptTokens: 12,
        completionTokens: 3,
        totalTokens: 15,
        toolSpans: [
          {
            name: 'queryOrder',
            status: 'OK',
            durationMs: 5,
            argsSummary: '{"orderNo":"ORD-1"}',
            outputSummary: '{"ok":true,"data":{"orderNo":"ORD-1"}}',
            node: 'orderAgent',
            startedAt: Date.now() - 15,
          },
        ],
        llmSpans: [
          {
            name: 'ChatOpenAI',
            status: 'OK',
            model: 'deepseek-chat',
            node: 'orderAgent',
            messages: [
              { role: 'system', content: '你是客服' },
              { role: 'user', content: '查订单' },
            ],
            content: '',
            toolCalls: [{ name: 'queryOrder', argsSummary: '{"orderNo":"ORD-1"}' }],
            promptTokens: 12,
            completionTokens: 3,
            totalTokens: 15,
            startedAt: Date.now() - 18,
            durationMs: 18,
          },
        ],
      },
    });

    const input = recordTrace.mock.calls[0]![0] as any;
    const toolSpan = input.spans.find((span: any) => span.type === 'tool');
    expect(toolSpan.input).toEqual({ argsSummary: '{"orderNo":"ORD-1"}' });
    expect(toolSpan.output).toEqual({
      payload: '{"ok":true,"data":{"orderNo":"ORD-1"}}',
    });
    expect(toolSpan.metadata).toEqual({ node: 'orderAgent' });
    const llmSpans = input.spans.filter((span: any) => span.type === 'llm');
    expect(llmSpans).toHaveLength(2);
    expect(llmSpans[0]).toMatchObject({
      name: 'ChatOpenAI',
      status: 'OK',
      input: { model: 'deepseek-chat', node: 'orderAgent' },
      output: {
        content: '',
        totalTokens: 15,
        toolCalls: [{ name: 'queryOrder', argsSummary: '{"orderNo":"ORD-1"}' }],
      },
      metadata: { model: 'deepseek-chat', node: 'orderAgent' },
    });
    expect(llmSpans[0].input.messages).toEqual([
      { role: 'system', content: '你是客服' },
      { role: 'user', content: '查订单' },
    ]);
    expect(llmSpans[1]).toMatchObject({ name: 'llm-response', status: 'OK' });
  });

  it('trace 写入失败不影响对话，并记录 error 指标', async () => {
    const recordTrace = jest.fn(async (_input: any) => {
      throw new Error('db down');
    });
    const { service } = makeService(recordTrace);

    await expect(
      (service as any).recordReplyTrace({
        message: '你好',
        userId: 'u1',
        conversationId: 'c1',
        startedAt: Date.now(),
        status: 'SUCCESS',
        finalState: { values: {} },
        newMessages: [{ content: '你好' }],
        ragSources: [],
      }),
    ).resolves.toBeUndefined();

    expect(renderMetrics()).toContain(
      'ai_trace_recorded_total{path="reply",result="error"} 1',
    );
  });

  it('收尾前失败补写 ERROR trace', async () => {
    const recordTrace = jest.fn(async (_input: any) => ({ id: 'trace-2' }));
    const { service } = makeService(recordTrace);

    await (service as any).recordErrorTrace({
      message: '我要退款',
      userId: 'u1',
      conversationId: 'c1',
      triggerMessageId: 'm2',
      startedAt: Date.now() - 10,
      error: new Error('llm timeout'),
    });

    const input = recordTrace.mock.calls[0]![0] as any;
    expect(input.status).toBe('ERROR');
    expect(input.spans[0]).toMatchObject({
      type: 'llm',
      status: 'ERROR',
      // 质检建议归因用：llm timeout 应被记录为 provider 超时故障。
      metadata: { failureKind: 'timeout' },
    });
    expect(renderMetrics()).toContain(
      'ai_trace_recorded_total{path="error",result="ok"} 1',
    );
  });

  it('工具调用成功与失败各写一条 type=tool span', async () => {
    const recordTrace = jest.fn(async (_input: any) => ({ id: 'trace-3' }));
    const { service } = makeService(recordTrace);
    const now = Date.now();

    await (service as any).recordReplyTrace({
      message: '帮我领券',
      userId: 'u1',
      conversationId: 'c1',
      triggerMessageId: 'm1',
      startedAt: now - 100,
      status: 'SUCCESS',
      finalState: { values: { intent: 'coupon' } },
      newMessages: [{ content: '已领取' }],
      ragSources: [],
      streamUsage: {
        promptTokens: 1,
        completionTokens: 2,
        totalTokens: 3,
        toolSpans: [
          {
            name: 'claimCoupon',
            status: 'OK',
            durationMs: 12,
            argsSummary: '{"couponId":"c1"}',
            startedAt: now - 50,
          },
          {
            name: 'getUserCoupons',
            status: 'ERROR',
            durationMs: 7,
            argsSummary: '{"page":1}',
            startedAt: now - 40,
          },
        ],
      },
    });

    const input = recordTrace.mock.calls[0]![0] as any;
    const toolSpans = input.spans.filter((span: any) => span.type === 'tool');
    expect(toolSpans).toHaveLength(2);
    expect(toolSpans[0]).toMatchObject({
      type: 'tool',
      name: 'claimCoupon',
      status: 'OK',
      durationMs: 12,
      input: { argsSummary: '{"couponId":"c1"}' },
    });
    expect(toolSpans[1]).toMatchObject({
      type: 'tool',
      name: 'getUserCoupons',
      status: 'ERROR',
    });
  });
});

describe('AiCustomerService · 依据分型落库', () => {
  beforeEach(() => resetMetricsForTest());

  const reply = (content: string) => [{ type: 'ai', content }];
  const toolSpan = (status: 'OK' | 'ERROR') => ({
    name: 'getWalletBalance',
    status,
    durationMs: 5,
    argsSummary: null,
    startedAt: Date.now(),
  });

  async function record(options: {
    content: string;
    ragSourceCount?: number;
    toolSpans?: any[];
    retrievalMeta?: any;
    groundingGate?: any;
  }) {
    const recordTrace = jest.fn(async (_input: any) => ({ id: 'trace-1' }));
    const { service } = makeService(recordTrace);
    await (service as any).recordReplyTrace({
      message: '问题',
      userId: 'u1',
      conversationId: 'c1',
      triggerMessageId: 'm1',
      startedAt: Date.now() - 10,
      status: 'SUCCESS',
      finalState: {
        values: {
          intent: 'order',
          messages: reply(options.content),
          retrievalMeta: options.retrievalMeta,
          groundingGate: options.groundingGate,
        },
      },
      newMessages: reply(options.content),
      ragSources: Array.from(
        { length: options.ragSourceCount ?? 0 },
        (_, n) => ({ docId: `doc-${n}`, content: 'x' }),
      ),
      streamUsage: {
        promptTokens: 1,
        completionTokens: 1,
        totalTokens: 2,
        toolSpans: options.toolSpans,
      },
    });
    return (recordTrace.mock.calls[0]![0] as any).metadata;
  }

  it('检索到知识库 → kb', async () => {
    const metadata = await record({ content: '3-5 天', ragSourceCount: 2 });
    expect(metadata).toMatchObject({ grounding: 'kb', toolCallCount: 0 });
  });

  it('工具成功调用 → tool', async () => {
    const metadata = await record({
      content: '余额 100 元',
      toolSpans: [toolSpan('OK')],
    });
    expect(metadata).toMatchObject({ grounding: 'tool', toolCallCount: 1 });
  });

  it('工具全失败 → 不算依据，落 none', async () => {
    const metadata = await record({
      content: '稍等',
      toolSpans: [toolSpan('ERROR')],
    });
    expect(metadata).toMatchObject({ grounding: 'none', toolCallCount: 0 });
  });

  it('既没检索也没工具 → none', async () => {
    const metadata = await record({ content: '退款需要 3-5 个工作日。' });
    expect(metadata).toMatchObject({ grounding: 'none', toolCallCount: 0 });
  });

  it('兜底话术 → fallback（即使调过工具）', async () => {
    const metadata = await record({
      content:
        '抱歉，我这边暂时处理不了你的问题，已经帮你转接人工客服，请稍等。',
      toolSpans: [toolSpan('OK')],
    });
    expect(metadata.grounding).toBe('fallback');
  });

  it('检索跳过原因写进 metadata.retrieval', async () => {
    const metadata = await record({
      content: '你好',
      retrievalMeta: { attempted: false, skipReason: 'pending_confirm' },
    });
    expect(metadata.retrieval).toEqual({
      attempted: false,
      skipReason: 'pending_confirm',
      timedOut: false,
    });
  });

  it('预取超时写进 metadata.retrieval.timedOut', async () => {
    const metadata = await record({
      content: '好的，我马上为您处理。',
      retrievalMeta: { attempted: true, skipReason: null, timedOut: true },
    });
    expect(metadata.retrieval).toEqual({
      attempted: true,
      skipReason: null,
      timedOut: true,
    });
  });

  it('门禁决定落 metadata：mode 与 wouldBlock 稳定输出', async () => {
    const degraded = await record({
      content: '退款需要 3-5 个工作日。',
      groundingGate: {
        mode: 'shadow',
        decision: 'degrade',
        grounding: 'none',
        intent: 'order',
        clarificationOnly: false,
        factualAssertion: true,
      },
    });
    expect(degraded.groundingGate).toMatchObject({
      mode: 'shadow',
      decision: 'degrade',
      wouldBlock: true,
    });

    const allowed = await record({
      content: '好的',
      groundingGate: {
        mode: 'shadow',
        decision: 'allow',
        grounding: 'none',
        intent: 'order',
        clarificationOnly: true,
        factualAssertion: false,
      },
    });
    expect(allowed.groundingGate).toMatchObject({
      mode: 'shadow',
      decision: 'allow',
      wouldBlock: false,
    });
  });
});

/**
 * 提示词归因落库 —— trace 的 prompt_name / prompt_version 是「回答→提示词」
 * 的唯一连接点。列只存主绑定，全部绑定留在 metadata 供多 agent 下钻。
 */
/**
 * provider runtime 落库 —— 本轮由哪家 provider 服务、是否降级过。
 * 评测按 provider 分组对比，回退静默就等于这组数据不存在。
 */
describe('AiCustomerService · provider runtime 落库', () => {
  beforeEach(() => resetMetricsForTest());

  async function record(providerRuntime?: any) {
    const recordTrace = jest.fn(async (_input: any) => ({ id: 'trace-1' }));
    const { service } = makeService(recordTrace);
    await (service as any).recordReplyTrace({
      message: '我的余额是多少',
      userId: 'u1',
      conversationId: 'c1',
      triggerMessageId: 'm1',
      startedAt: Date.now() - 10,
      status: 'SUCCESS',
      finalState: { values: { intent: 'wallet' } },
      newMessages: [{ content: '余额 100 元' }],
      ragSources: [],
      providerRuntime,
    });
    return (recordTrace.mock.calls[0]![0] as any).metadata;
  }

  it('未发生降级时记录主 provider 为实际服务方', async () => {
    const metadata = await record({
      primary: 'online:deepseek-chat',
      servedBy: 'online:deepseek-chat',
    });
    expect(metadata.providerRuntime).toEqual({
      primary: 'online:deepseek-chat',
      servedBy: 'online:deepseek-chat',
    });
  });

  it('降级轮次记录备用 provider 与原因', async () => {
    const metadata = await record({
      primary: 'online:deepseek-chat',
      servedBy: 'local:qwen3.5:0.8b',
      fallbackReason: 'server_error',
    });
    expect(metadata.providerRuntime).toMatchObject({
      servedBy: 'local:qwen3.5:0.8b',
      fallbackReason: 'server_error',
    });
  });

  it('未传 providerRuntime 时 metadata 不出现该字段', async () => {
    const metadata = await record();
    expect(metadata.providerRuntime).toBeUndefined();
  });

  it('collector 汇总：主 provider 中途恢复后 servedBy 回到主', async () => {
    const { service } = makeService(jest.fn(async () => ({ id: 'trace-1' })));
    (service as any).llmConfig = {
      type: 'online',
      model: 'deepseek-chat',
    };
    const collector = createProviderFallbackCollector();

    const runtime = await collector.run(async () => {
      recordProviderFallback({
        from: 'online:deepseek-chat',
        to: 'local:qwen3.5:0.8b',
        reason: 'server_error',
      });
      // 本轮后续调用主 provider 已恢复
      recordProviderServed('online:deepseek-chat');
      return (service as any).buildProviderRuntime(collector);
    });

    expect(runtime).toEqual({
      primary: 'online:deepseek-chat',
      servedBy: 'online:deepseek-chat',
      fallbackReason: 'server_error',
    });
  });
});

describe('AiCustomerService · 提示词归因落库', () => {
  beforeEach(() => resetMetricsForTest());

  async function record(values: Record<string, unknown>) {
    const recordTrace = jest.fn(async (_input: any) => ({ id: 'trace-1' }));
    const { service } = makeService(recordTrace);
    await (service as any).recordReplyTrace({
      message: '我的余额是多少',
      userId: 'u1',
      conversationId: 'c1',
      triggerMessageId: 'm1',
      startedAt: Date.now() - 10,
      status: 'SUCCESS',
      finalState: { values: { intent: 'wallet', ...values } },
      newMessages: [{ content: '余额 100 元' }],
      ragSources: [],
    });
    return recordTrace.mock.calls[0]![0] as any;
  }

  it('DB 覆盖：主绑定写列，全部绑定写 metadata', async () => {
    const input = await record({
      promptBinding: {
        name: 'wallet',
        version: 3,
        source: 'db',
        agent: 'walletAgent',
      },
      promptBindings: [
        { name: 'wallet', version: 3, source: 'db', agent: 'walletAgent' },
        { name: 'coupon', version: null, source: 'code', agent: 'couponAgent' },
      ],
    });

    expect(input.promptName).toBe('wallet');
    expect(input.promptVersion).toBe(3);
    expect(input.metadata).toMatchObject({ promptSource: 'db' });
    expect(input.metadata.promptBindings).toHaveLength(2);
    expect(input.metadata.promptBindings[1]).toMatchObject({
      name: 'coupon',
      source: 'code',
    });
  });

  it('代码内置：列存 tag，version 为 null，source=code', async () => {
    const input = await record({
      promptBinding: {
        name: 'general-chat',
        version: null,
        source: 'code',
        agent: 'general-chat',
      },
      promptBindings: [
        {
          name: 'general-chat',
          version: null,
          source: 'code',
          agent: 'general-chat',
        },
      ],
    });

    expect(input.promptName).toBe('general-chat');
    expect(input.promptVersion).toBeNull();
    expect(input.metadata).toMatchObject({ promptSource: 'code' });
  });

  it('本轮没有绑定：列与 metadata 都不残留', async () => {
    const input = await record({});

    expect(input.promptName).toBeNull();
    expect(input.promptVersion).toBeNull();
    expect(input.metadata).toMatchObject({ promptSource: null });
    expect(input.metadata.promptBindings).toBeUndefined();
  });

  it('触顶轮次 metadata 标 maxIterationsReached=true，未触顶不出现', async () => {
    const capped = await record({ maxIterationsReached: true });
    expect(capped.metadata.maxIterationsReached).toBe(true);

    const normal = await record({ maxIterationsReached: false });
    expect(normal.metadata.maxIterationsReached).toBeUndefined();
  });

  it('两个服务实例经解析器取得同一 DB 版本，trace 记录相同的名称与版本', async () => {
    // 两个 PromptResolverService 实例读同一个 DB 状态，等价于两个应用实例。
    const prisma: any = {
      knowledgePrompt: {
        findMany: jest.fn(async () => [
          { name: 'order', versions: [{ version: 5, config: { role: 'DB role' } }] },
        ]),
      },
    };
    const tsDefaults = {
      role: 'TS role',
      domainName: 'order',
      workflow: 'TS workflow',
      examples: 'TS examples',
      scopeRestriction: { domain: 'order', handles: [], outside: [] },
      hardRules: [],
      flowContext: false,
    };
    const resolverA = new PromptResolverService(prisma);
    const resolverB = new PromptResolverService(prisma);

    const [resolvedA, resolvedB] = await Promise.all([
      resolverA.mergeConfig('order', tsDefaults),
      resolverB.mergeConfig('order', tsDefaults),
    ]);
    const bindingOf = (resolved: typeof resolvedA) => ({
      name: resolved.promptName!,
      version: resolved.version,
      source: 'db' as const,
      agent: 'orderAgent',
    });

    const recordA = jest.fn(async (_input: any) => ({ id: 'trace-a' }));
    const recordB = jest.fn(async (_input: any) => ({ id: 'trace-b' }));
    const serviceA = makeService(recordA).service;
    const serviceB = makeService(recordB).service;

    for (const [service, binding] of [
      [serviceA, bindingOf(resolvedA)],
      [serviceB, bindingOf(resolvedB)],
    ] as const) {
      await (service as any).recordReplyTrace({
        message: '我的订单到哪了',
        userId: 'u1',
        conversationId: 'c1',
        triggerMessageId: 'm1',
        startedAt: Date.now(),
        status: 'SUCCESS',
        finalState: { values: { intent: 'order', promptBinding: binding } },
        newMessages: [{ content: '已发货' }],
        ragSources: [],
      });
    }

    const inputA = recordA.mock.calls[0]![0] as any;
    const inputB = recordB.mock.calls[0]![0] as any;
    expect(inputA.promptName).toBe('order');
    expect(inputA.promptVersion).toBe(5);
    expect(inputB.promptName).toBe(inputA.promptName);
    expect(inputB.promptVersion).toBe(inputA.promptVersion);
  });
});

/**
 * checkpointer 写失败 → trace 必须标 statePersisted=false。
 * 成功与失败两条收尾路径都要能看见，否则「状态没存上」会被当成成功。
 */
describe('AiCustomerService · 状态持久化标记', () => {
  beforeEach(() => resetMetricsForTest());

  it('回复 trace 带 statePersisted=false', async () => {
    const recordTrace = jest.fn(async (_input: any) => ({ id: 'trace-1' }));
    const { service } = makeService(recordTrace);

    await (service as any).recordReplyTrace({
      message: '你好',
      userId: 'u1',
      conversationId: 'c1',
      triggerMessageId: 'm1',
      startedAt: Date.now(),
      status: 'SUCCESS',
      finalState: { values: { intent: 'general' } },
      newMessages: [{ content: '你好' }],
      ragSources: [],
      statePersisted: false,
    });

    expect((recordTrace.mock.calls[0]![0] as any).metadata.statePersisted).toBe(
      false,
    );
  });

  it('错误 trace 同样带 statePersisted=false；正常轮次不出现', async () => {
    const recordTrace = jest.fn(async (_input: any) => ({ id: 'trace-2' }));
    const { service } = makeService(recordTrace);

    await (service as any).recordErrorTrace({
      message: '查余额',
      userId: 'u1',
      conversationId: 'c1',
      startedAt: Date.now(),
      error: new Error('checkpointer write failed'),
      statePersisted: false,
    });
    expect((recordTrace.mock.calls[0]![0] as any).metadata.statePersisted).toBe(
      false,
    );

    await (service as any).recordErrorTrace({
      message: '查余额',
      userId: 'u1',
      conversationId: 'c1',
      startedAt: Date.now(),
      error: new Error('llm timeout'),
    });
    expect(
      (recordTrace.mock.calls[1]![0] as any).metadata.statePersisted,
    ).toBeUndefined();
  });
});

describe('AiCustomerService · answerPlan 轮次元数据', () => {
  beforeEach(() => resetMetricsForTest());

  it('完整记录 answerPlan 且不改变回答正文', async () => {
    const recordTrace = jest.fn(async (_input: any) => ({ id: 'trace-9' }));
    const { service } = makeService(recordTrace);
    const answerPlan = {
      planId: 'plan-1',
      knowledgeVersionId: 'kv-1',
      factIds: ['f-1', 'f-2'],
      gateStatus: 'repaired',
      missingFactIds: ['f-2'],
      repairAttempts: 1,
      degradedReason: null,
      checkerVersion: 'coverage-check-v1',
    };
    const reply = '退款审核通过后 1-3 个工作日原路退回，银行转账退款手续费为 0。';

    await (service as any).recordReplyTrace({
      message: '退款多久到账？',
      userId: 'u1',
      conversationId: 'c1',
      triggerMessageId: 'm1',
      startedAt: Date.now() - 10,
      status: 'SUCCESS',
      finalState: { values: { intent: 'rag', answerPlan } },
      newMessages: [{ content: reply }],
      ragSources: [],
    });

    const input = recordTrace.mock.calls[0]![0] as any;
    expect(input.metadata.answerPlan).toEqual(answerPlan);
    expect(input.output).toBe(reply);
  });

  it('未被覆盖闸门处理的轮次不写 answerPlan 字段', async () => {
    const recordTrace = jest.fn(async (_input: any) => ({ id: 'trace-10' }));
    const { service } = makeService(recordTrace);

    await (service as any).recordReplyTrace({
      message: '你好',
      userId: 'u1',
      conversationId: 'c1',
      triggerMessageId: 'm1',
      startedAt: Date.now(),
      status: 'SUCCESS',
      finalState: { values: { intent: 'general' } },
      newMessages: [{ content: '你好' }],
      ragSources: [],
    });

    const input = recordTrace.mock.calls[0]![0] as any;
    expect(input.metadata.answerPlan).toBeUndefined();
  });
});
