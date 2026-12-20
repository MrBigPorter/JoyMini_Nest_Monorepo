import { HumanMessage } from '@langchain/core/messages';
import {
  INTENT_EXECUTION_MIN_SCORE,
  INTENT_LLM_FALLBACK_SCORE,
} from '@api/client/ai-customer/graph/config/intent-thresholds';
import type { AgentState } from '../state';
import { setAiConfigRuntime } from '@api/admin/ai-config/ai-config.runtime';

/**
 * N-7 回归测试 —— 转人工必须在所有 fallback 之前
 *
 * 修复前的 bug：detectTransferRequest 判在 `labels.length === 0` 和 MIN_SCORE
 * 两条 fallback 之后。而"我要转人工"这种短句意图分数天然很低，
 * 于是先被当成闲聊 return，永远转不出去。
 *
 * 所以这里刻意把 labels 传成空数组（= 分数门槛必挂的场景）：
 *   - 修复前：走 handleGeneralChat，返回里没有 transferToHuman ❌
 *   - 修复后：走转人工分支，transferToHuman=true ✅
 * 没有这条用例，谁再把检测挪回 fallback 后面都不会有人发现。
 */

const invokeMock = jest.fn(async () => ({
  content: 'I will transfer you now.',
}));

jest.mock('@api/client/ai-customer/graph/llm-factory', () => {
  // 必须包成真正的 Runnable：LangChain 的 pipe 只接受 Runnable，
  // 裸 `{ invoke }` 对象不会被当成模型调用，链路会把模型对象本身当输出。
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { RunnableLambda } = require('@langchain/core/runnables');
  const createModel = jest.fn(() => RunnableLambda.from(invokeMock));
  return { createLLM: createModel, createLlmFromConfig: createModel };
});

jest.mock(
  '@api/client/ai-customer/graph/utils/session-attribute-extractor',
  () => {
    // 抽取器会调用同一个 LLM 实例；单测里 mock 掉它，避免消费
    // `mockResolvedValueOnce` 队列，让意图决策拿到预期的回复。
    // 这里仍走真实的确定性抽取，保留「同轮可见」断言。
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const {
      updateContextState,
    } = require('@api/client/ai-customer/graph/utils/context-state-utils');
    return {
      ATTRIBUTE_EXTRACT_TAG: 'attribute-extraction',
      resolveSessionAttributes: jest.fn(
        async (previous: any, text: string) => ({
          update: updateContextState(previous, text),
          source: 'deterministic',
          reason: 'disabled',
          latencyMs: 0,
        }),
      ),
    };
  },
);

jest.mock('./orchestrator-utils/direct-handlers', () => ({
  handleGeneralChat: jest.fn(async () => ({
    messages: [],
    labels: [],
    pendingConfirm: null,
  })),
  handleRagQuery: jest.fn(),
  generateKnowledgeAnswer: jest.fn(),
  retrieveKnowledge: jest.fn(async () => []),
}));

jest.mock('./orchestrator-utils/multi-intent-decider', () => ({
  decideMultiIntentWithLLM: jest.fn(),
}));

// 只包一层 spy，内部仍执行真实实现：用于断言「哪些输出进入了最终合成」。
jest.mock('./orchestrator-utils/result-utils', () => {
  const actual = jest.requireActual('./orchestrator-utils/result-utils');
  return { ...actual, synthesizeAnswers: jest.fn(actual.synthesizeAnswers) };
});

// 工具侧转人工：agent 的输出里带 [TRANSFER_TO_HUMAN] 标记时，
// pushAgentResult 会把 forceTransfer 置 true（result-utils.ts:80）
jest.mock('@api/client/ai-customer/graph/nodes/agent-factory', () => ({
  runStandardAgent: jest.fn(async () => ({
    result: { content: '已为您转接人工 [TRANSFER_TO_HUMAN]', error: undefined },
    tools: [],
    contextMessagesCount: 0,
  })),
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { createOrchestratorNode } = require('./orchestrator.node');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { handleGeneralChat } = require('./orchestrator-utils/direct-handlers');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { runStandardAgent } = require('./agent-factory');

function makeState(
  userText: string,
  labels: { label: string; score: number }[],
  overrides: Record<string, unknown> = {},
) {
  return {
    messages: [new HumanMessage(userText)],
    labels,
    intent: '',
    previousIntent: '',
    repeatCount: 0,
    userId: 'test-user',
    ...overrides,
  } as unknown as typeof AgentState.State;
}

describe('orchestrator · 转人工排序（N-7 回归）', () => {
  const node = createOrchestratorNode({} as any, {} as any);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('labels 为空时，"我要转人工" 仍然转人工，而不是落进 no_labels 闲聊', async () => {
    const result = await node(makeState('我要转人工', []));

    expect(result.transferToHuman).toBe(true);
    expect(result.transferReason).toBe('explicit_request');
    expect(handleGeneralChat).not.toHaveBeenCalled();
  });

  it('情绪词也能转，并带上真实原因', async () => {
    const result = await node(makeState('你们的客服气死我了', []));

    expect(result.transferToHuman).toBe(true);
    expect(result.transferReason).toBe('negative_sentiment');
  });

  it('普通问候 + 空 labels → 走 no_labels 闲聊，不转人工', async () => {
    const result = await node(makeState('你好', []));

    expect(result.transferToHuman).toBeFalsy();
    expect(handleGeneralChat).toHaveBeenCalledTimes(1);
  });

  it('0.5-0.7 区间：有分数但低于执行门槛 → 明确降级闲聊并记录 warn', async () => {
    // 分数高于 LLM fallback 门槛、低于执行门槛：有信号，但不值得派 Agent。
    // 这条路径过去只是 logger.log 一句，看起来像无痕变闲聊；
    // 现在必须发出结构化 warn，带分数/阈值/去向。
    const inGap = (INTENT_LLM_FALLBACK_SCORE + INTENT_EXECUTION_MIN_SCORE) / 2;

    const writes: string[] = [];
    const spy = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: any) => {
        writes.push(String(chunk));
        return true;
      });

    try {
      await node(
        makeState('hello there', [
          { label: 'order', score: inGap },
          { label: 'coupon', score: inGap - 0.01 },
        ]),
      );
    } finally {
      spy.mockRestore();
    }

    // 没被执行，落到闲聊
    expect(handleGeneralChat).toHaveBeenCalledTimes(1);

    const events = writes
      .filter((line) => line.trim().startsWith('{'))
      .map((line) => JSON.parse(line));
    const intent = events.find((e) => e.stage === 'intent');

    expect(intent).toMatchObject({
      intent: 'general',
      fallback: 'below_min_score',
      level: 'warn',
      score: Number(inGap.toFixed(2)),
      threshold: INTENT_EXECUTION_MIN_SCORE,
      destination: 'general_chat',
    });
    // 日志不能带用户原文
    expect(JSON.stringify(intent)).not.toContain('hello there');
  });

  it('转人工分支要同时发出 intent 和 transfer 两个事件（否则意图分布漏掉转人工）', async () => {
    const writes: string[] = [];
    const spy = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: any) => {
        writes.push(String(chunk));
        return true;
      });

    try {
      await node(makeState('我要转人工', []));
    } finally {
      spy.mockRestore();
    }

    const events = writes
      .filter((line) => line.trim().startsWith('{'))
      .map((line) => JSON.parse(line));

    const intent = events.find((e) => e.stage === 'intent');
    const transfer = events.find((e) => e.stage === 'transfer');

    expect(intent).toMatchObject({
      intent: 'transfer',
      fallback: 'transfer_request',
    });
    expect(transfer).toMatchObject({
      source: 'orchestrator',
      reason: 'explicit_request',
    });
  });

  it('两轮对话：第一轮写入的 flowType/step/data 第二轮仍能读到', async () => {
    const nodeWithFlow = createOrchestratorNode({} as any, {} as any);

    // 模拟真实 factory：把 accumulator 写回给 orchestrator。
    (runStandardAgent as jest.Mock).mockImplementationOnce(
      async (opts: any) => {
        opts.flowDataAccumulator.flowType = 'WITHDRAWAL';
        opts.flowDataAccumulator.flowStatus = 'FILLING';
        opts.flowDataAccumulator.flowData.amount = '500';
        return {
          result: { content: 'How would you like to receive it?' },
          tools: [],
          contextMessagesCount: 1,
          flowDataAccumulator: opts.flowDataAccumulator,
        };
      },
    );

    const first = await nodeWithFlow(
      makeState('我要提现 500', [{ label: 'wallet', score: 0.95 }], {
        intent: 'wallet',
        flowState: { activeFlow: '', step: '', data: {} },
      }),
    );

    expect(first.flowState).toMatchObject({
      activeFlow: 'WITHDRAWAL',
      step: 'FILLING',
      data: { amount: '500' },
    });

    // 第二轮：新 state 只带上一轮的 flowState，不重新提供 amount。
    // 第二轮 agent 没有再调用 updateFlowData，但 accumulator 必须从 state 恢复。
    let seenAccumulator: any;
    (runStandardAgent as jest.Mock).mockImplementationOnce(
      async (opts: any) => {
        seenAccumulator = opts.flowDataAccumulator;
        return {
          result: { content: 'Confirm?' },
          tools: [],
          contextMessagesCount: 1,
          flowDataAccumulator: opts.flowDataAccumulator,
        };
      },
    );

    const second = await nodeWithFlow(
      makeState('继续', [{ label: 'wallet', score: 0.95 }], {
        intent: 'wallet',
        flowState: first.flowState,
      }),
    );

    expect(seenAccumulator).toMatchObject({
      flowType: 'WITHDRAWAL',
      flowStatus: 'FILLING',
      flowData: { amount: '500' },
    });
    expect(second.flowState).toMatchObject({
      activeFlow: 'WITHDRAWAL',
      step: 'FILLING',
      data: { amount: '500' },
    });
  });

  it('纠正后再提旧实体：先澄清，不执行 Agent', async () => {
    const nodeWithContext = createOrchestratorNode({} as any, {} as any);
    (runStandardAgent as jest.Mock).mockClear();

    const result = await nodeWithContext(
      makeState('说说手机', [{ label: 'order', score: 0.95 }], {
        intent: 'order',
        contextState: {
          activeEntity: '包包',
          slots: {},
          corrections: [{ from: '苹果手机', to: '包包', at: Date.now() }],
          unresolved: [],
        },
      }),
    );

    const last = result.messages[result.messages.length - 1];
    expect(String(last.content)).toContain('苹果手机');
    expect(String(last.content)).toContain('包包');
    expect(runStandardAgent).not.toHaveBeenCalled();
  });

  it('agent 返回 [TRANSFER_TO_HUMAN] 时，也要补一条 transfer 事件（agent_request）', async () => {
    // 这是第二条转人工出口：工具/agent 自己判定要转人工。
    // 以前只置了 transferToHuman + transferReason，没发 transfer 事件，
    // 按 reason 统计转人工来源时这条出口完全看不见。
    const writes: string[] = [];
    const spy = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: any) => {
        writes.push(String(chunk));
        return true;
      });

    let result: any;
    try {
      result = await node(
        makeState('帮我查订单', [{ label: 'order', score: 0.95 }], {
          intent: 'order',
        }),
      );
    } finally {
      spy.mockRestore();
    }

    expect(result.transferToHuman).toBe(true);
    expect(result.transferReason).toBe('agent_request');

    const events = writes
      .filter((line) => line.trim().startsWith('{'))
      .map((line) => JSON.parse(line));

    expect(events.find((e) => e.stage === 'transfer')).toMatchObject({
      source: 'agent',
      reason: 'agent_request',
    });
  });
});

/**
 * Cycle 2：转人工出口不能吞掉知识库答案。
 *
 * 端到端失败样本：
 * - r47「遇到骗子卖家怎么投诉」：情绪词在检索前触发转人工，举报路径整轮缺席；
 * - r15/r67：Agent 给出「我做不了，转人工」，知识库随后补上了答案，
 *   但 transferToHuman 没撤销，服务端用离线留言话术覆盖了正确答案。
 */
describe('orchestrator · 转人工前的知识作答（Cycle 2）', () => {
  // ragRetrievalService 必须传入，否则知识库兜底整条不发。
  const ragService = { retrieve: jest.fn() };
  const node = createOrchestratorNode({} as any, {} as any, ragService as any);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {
    handleRagQuery,
    retrieveKnowledge,
  } = require('./orchestrator-utils/direct-handlers');

  beforeEach(() => {
    jest.clearAllMocks();
    retrieveKnowledge.mockResolvedValue([]);
    (runStandardAgent as jest.Mock).mockResolvedValue({
      result: {
        content: '已为您转接人工 [TRANSFER_TO_HUMAN]',
        error: undefined,
      },
      tools: [],
      contextMessagesCount: 0,
    });
  });

  afterEach(() => {
    // 这里是 mockResolvedValue（持久实现），不还原会污染后续 describe
    // 里「没显式设置 handleRagQuery」的用例。
    (handleRagQuery as jest.Mock).mockReset();
  });

  it('情绪词命中的信息题：知识库有答案时不转人工', async () => {
    // 「遇到骗子卖家怎么投诉」带强负面词「骗子/投诉」，旧逻辑在检索前
    // 就转人工，举报路径整轮缺席。信息题 + 知识库命中 → 直接作答。
    handleRagQuery.mockResolvedValue({
      messages: [{ content: '举报路径：店铺页 → Report Seller → 提交' }],
      ragSources: [{ chunkId: 'report-seller#1' }],
    });

    const result = await node(
      makeState('遇到骗子卖家怎么投诉', [{ label: 'rag', score: 0.95 }], {
        intent: 'rag',
      }),
    );

    expect(result.transferToHuman).toBeFalsy();
    expect(result.transferReason).toBeFalsy();
    expect(result.ragSources).toHaveLength(1);
    const last = result.messages[result.messages.length - 1];
    expect(String(last.content)).toContain('Report Seller');
  });

  it('真实情绪问句：知识库没命中仍按原逻辑转人工', async () => {
    // 举报/识别骗子卖家属于话题词（AIQ-008），不再判负面情绪；
    // 这里用第一人称指责表达真实不满，验证「KB 未命中 → 转人工」未受影响。
    handleRagQuery.mockResolvedValue({ messages: [], ragSources: [] });

    const result = await node(
      makeState('你们平台就是骗子，我要投诉', [{ label: 'rag', score: 0.95 }], {
        intent: 'rag',
      }),
    );

    expect(result.transferToHuman).toBe(true);
    expect(result.transferReason).toBe('negative_sentiment');
  });

  it('知识库替换 Agent 的拒绝话术后，撤销该 Agent 的转人工标记', async () => {
    // r15/r67：Agent 说「我做不了，转人工」，但知识库给出了完整答案。
    // 若保留 transferToHuman，服务端会用离线留言话术覆盖刚生成的答案。
    (runStandardAgent as jest.Mock).mockResolvedValue({
      result: {
        content: '这个不在我的服务范围 [TRANSFER_TO_HUMAN]',
        error: undefined,
      },
      tools: [],
      contextMessagesCount: 0,
    });
    handleRagQuery.mockResolvedValue({
      messages: [{ content: 'My Orders → Cancel → 选原因 → 提交' }],
      ragSources: [{ chunkId: 'order-management#1' }],
    });

    const result = await node(
      makeState('怎么取消订单？', [{ label: 'order', score: 0.95 }], {
        intent: 'order',
      }),
    );

    expect(result.transferToHuman).toBeFalsy();
    expect(result.transferReason).toBeFalsy();
    expect(result.ragSources).toHaveLength(1);
  });
});

/**
 * 答案事实契约开关：关闭时 handleRagQuery 的 options 不含 Planner/闸门，
 * 开启时才注入两个服务，保证默认关闭等价旧链路。
 */
describe('orchestrator · 答案事实契约开关', () => {
  const ragService = { retrieve: jest.fn() };
  const answerPlanService = { planForQuestion: jest.fn() };
  const coverageGateService = { enforce: jest.fn() };
  const answerPlanRelevanceFilter = { filterRelevantFacts: jest.fn() };
  const node = createOrchestratorNode(
    {} as any,
    {} as any,
    ragService as any,
    undefined,
    undefined,
    undefined,
    answerPlanService as any,
    coverageGateService as any,
    answerPlanRelevanceFilter as any,
  );
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {
    handleRagQuery,
    retrieveKnowledge,
    generateKnowledgeAnswer,
  } = require('./orchestrator-utils/direct-handlers');
  const ragChunk = {
    chunkId: 'c1',
    chunkIndex: 0,
    content: 'Coupons can be claimed daily.',
    documentId: 'd1',
    title: 'Coupon FAQ',
    domain: 'coupon',
    docId: 'coupon-faq',
    keywords: [],
    priority: 'P0',
    contentType: 'faq',
    score: 0.9,
  };

  const switchEntry = (value: boolean) => ({
    getEntrySync: (key: string) =>
      key === 'switches.answerFactContractEnabled'
        ? ({
            key,
            value,
            version: 1,
            source: 'db',
            stale: false,
            highRisk: true,
            appliesAt: 'runtime',
            fetchedAt: 0,
          } as any)
        : undefined,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    handleRagQuery.mockResolvedValue({
      messages: [{ content: '旧链路答案' }],
      ragSources: [{ chunkId: 'doc#1' }],
    });
  });

  afterEach(() => {
    setAiConfigRuntime(null);
    (handleRagQuery as jest.Mock).mockReset();
  });

  it('开关关闭：不向 handleRagQuery 传 Planner/覆盖闸门', async () => {
    setAiConfigRuntime(switchEntry(false));
    await node(
      makeState('怎么退款', [{ label: 'rag', score: 0.95 }], { intent: 'rag' }),
    );
    const options = (handleRagQuery as jest.Mock).mock.calls[0][4];
    expect(options).not.toHaveProperty('answerPlanService');
    expect(options).not.toHaveProperty('coverageGateService');
    expect(options).not.toHaveProperty('answerPlanRelevanceFilter');
  });

  it('开关开启：向 handleRagQuery 传入 Planner 与覆盖闸门', async () => {
    setAiConfigRuntime(switchEntry(true));
    await node(
      makeState('怎么退款', [{ label: 'rag', score: 0.95 }], { intent: 'rag' }),
    );
    const options = (handleRagQuery as jest.Mock).mock.calls[0][4];
    expect(options).toMatchObject({
      answerPlanService,
      coverageGateService,
      answerPlanRelevanceFilter,
    });
  });

  it('开关开启且有工具事实时，知识补充路径不注入 Planner/覆盖闸门', async () => {
    setAiConfigRuntime(switchEntry(true));
    retrieveKnowledge.mockResolvedValue([ragChunk]);
    (runStandardAgent as jest.Mock).mockResolvedValue({
      result: { content: '您有 2 张可领取优惠券。', error: undefined },
      tools: [],
      contextMessagesCount: 0,
    });
    generateKnowledgeAnswer.mockResolvedValue({
      answer: '优惠券领取规则如下。',
      ragSources: [{ chunkId: 'c1', docId: 'coupon-faq' }],
      answerPlan: null,
      failClosedReason: null,
      promptName: 'rag',
    });

    const result = await node(
      makeState(
        '帮我看看有哪些优惠券可以领',
        [{ label: 'coupon', score: 0.95 }],
        { intent: 'coupon' },
      ),
    );

    expect(generateKnowledgeAnswer).toHaveBeenCalledTimes(1);
    const options = (generateKnowledgeAnswer as jest.Mock).mock.calls[0][4];
    expect(options).not.toHaveProperty('answerPlanService');
    expect(options).not.toHaveProperty('coverageGateService');
    expect(options).not.toHaveProperty('answerPlanRelevanceFilter');
    expect(handleRagQuery).not.toHaveBeenCalled();
    expect(answerPlanService.planForQuestion).not.toHaveBeenCalled();
    expect(coverageGateService.enforce).not.toHaveBeenCalled();
    expect(result.transferToHuman).toBe(false);
    expect(result.ragSources).toEqual([{ chunkId: 'c1', docId: 'coupon-faq' }]);
  });

  it('开关开启且无可用工具事实时，知识替换路径仍注入 Planner/覆盖闸门', async () => {
    setAiConfigRuntime(switchEntry(true));
    retrieveKnowledge.mockResolvedValue([ragChunk]);
    (runStandardAgent as jest.Mock).mockResolvedValue({
      result: { content: '这个不在我的服务范围', error: undefined },
      tools: [],
      contextMessagesCount: 0,
    });

    await node(
      makeState(
        '帮我看看有哪些优惠券可以领',
        [{ label: 'coupon', score: 0.95 }],
        { intent: 'coupon' },
      ),
    );

    expect(generateKnowledgeAnswer).not.toHaveBeenCalled();
    expect(handleRagQuery).toHaveBeenCalledTimes(1);
    const options = (handleRagQuery as jest.Mock).mock.calls[0][4];
    expect(options).toMatchObject({
      answerPlanService,
      coverageGateService,
      answerPlanRelevanceFilter,
    });
  });
});

/**
 * 咨询客服渠道：先检索，命中作答；未命中或检索异常给固定站内指引。
 *
 * 端到端失败样本（run cmxknagyh004drr3zrfziu716 · …880i）：
 * 「客服电话是多少」里的「客服」命中显式转人工关键词，在检索前短路，
 * 用户只拿到离线留言。这里锁住新出口：咨询式不转人工，且必须尝试检索。
 */
describe('orchestrator · 咨询客服渠道（先检索再作答）', () => {
  const ragService = { retrieve: jest.fn() };
  const node = createOrchestratorNode({} as any, {} as any, ragService as any);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { handleRagQuery } = require('./orchestrator-utils/direct-handlers');

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    (handleRagQuery as jest.Mock).mockReset();
  });

  it('知识库命中：返回带来源的答案，不转人工', async () => {
    handleRagQuery.mockResolvedValue({
      messages: [{ content: '客服电话：400-000-0000（工作日 9:00-18:00）' }],
      ragSources: [{ chunkId: 'support-channel#1' }],
    });

    // intent 为空：咨询式要绕过意图门控强制检索（force）
    const result = await node(makeState('客服电话是多少', [], { intent: '' }));

    expect(result.transferToHuman).toBeFalsy();
    expect(result.ragSources).toHaveLength(1);
    expect(result.retrievalMeta).toMatchObject({ attempted: true });
    const last = result.messages[result.messages.length - 1];
    expect(String(last.content)).toContain('400-000-0000');
  });

  it('上一轮转人工的标记不会残留到知识作答', async () => {
    // LangGraph 对缺失键不调 reducer：上一轮 transferToHuman=true 会保留下来，
    // 若本轮作答不显式清掉，服务端会把知识答案又推进离线留言。
    handleRagQuery.mockResolvedValue({
      messages: [{ content: '客服入口：我的 → 客服中心' }],
      ragSources: [{ chunkId: 'support-channel#1' }],
    });

    const result = await node(
      makeState('怎么联系人工客服', [], {
        intent: '',
        transferToHuman: true,
        transferReason: 'explicit_request',
      }),
    );

    expect(result.transferToHuman).toBe(false);
    expect(result.transferReason).toBe('');
    expect(result.ragSources).toHaveLength(1);
  });

  it('知识库未命中：返回固定站内渠道指引，不转人工', async () => {
    handleRagQuery.mockResolvedValue({ messages: [], ragSources: [] });

    const writes: string[] = [];
    const spy = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: any) => {
        writes.push(String(chunk));
        return true;
      });

    let result: any;
    try {
      result = await node(
        makeState('怎么联系人工客服', [], { intent: 'general' }),
      );
    } finally {
      spy.mockRestore();
    }

    expect(result.transferToHuman).toBe(false);
    expect(result.retrievalMeta).toMatchObject({ attempted: true });
    const last = result.messages[result.messages.length - 1];
    expect(String(last.content)).toContain('客服中心');

    // intent 事件要能区分「给了渠道指引」与「正常知识作答」
    const events = writes
      .filter((line) => line.trim().startsWith('{'))
      .map((line) => JSON.parse(line));
    const intent = events.find((e) => e.stage === 'intent');
    expect(intent).toMatchObject({ fallback: 'support_channel_guide' });
  });

  it('检索异常：仍给渠道指引并标记 service_error，不静默转人工', async () => {
    handleRagQuery.mockRejectedValue(new Error('infinity timeout'));

    const result = await node(
      makeState('客服的联系方式是什么', [], { intent: '' }),
    );

    expect(result.transferToHuman).toBe(false);
    expect(result.messages.length).toBeGreaterThan(0);
    expect(result.retrievalMeta).toMatchObject({
      attempted: false,
      skipReason: 'service_error',
    });
    const last = result.messages[result.messages.length - 1];
    expect(String(last.content)).toContain('客服中心');
  });

  it('咨询 + 明确负面情绪 + 未命中：按情绪兜底转人工', async () => {
    handleRagQuery.mockResolvedValue({ messages: [], ragSources: [] });

    const result = await node(
      makeState('气死了，客服电话到底是多少', [], { intent: '' }),
    );

    expect(result.transferToHuman).toBe(true);
    expect(result.transferReason).toBe('negative_sentiment');
  });
});

/**
 * 强制检索：业务意图 + 信息类问题，回答前必须先问知识库。
 * 这里只验证「有没有发起检索、跳过原因是什么」；生成质量由端到端验收覆盖。
 */
describe('orchestrator · 信息类问题强制检索', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {
    retrieveKnowledge,
    handleRagQuery,
    generateKnowledgeAnswer,
  } = require('./orchestrator-utils/direct-handlers');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { synthesizeAnswers } = require('./orchestrator-utils/result-utils');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {
    decideMultiIntentWithLLM,
  } = require('./orchestrator-utils/multi-intent-decider');

  const ragChunk = {
    chunkId: 'c1',
    chunkIndex: 0,
    content: 'Provincial delivery takes 5-8 business days.',
    documentId: 'd1',
    title: 'Shipping Policy',
    domain: 'order',
    docId: 'shipping-policy',
    keywords: [],
    priority: 'P0',
    contentType: 'faq',
    score: 0.8,
  };

  const buildNode = (options: { withRag?: boolean } = {}) => {
    const ragService =
      options.withRag === false ? undefined : { retrieve: jest.fn() };
    const rewriteService = {
      rewrite: jest.fn(async () => 'how long is shipping'),
    };
    return {
      ragService,
      rewriteService,
      node: createOrchestratorNode(
        {} as any,
        {} as any,
        ragService as any,
        undefined,
        undefined,
        rewriteService as any,
      ),
    };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    generateKnowledgeAnswer.mockReset();
    retrieveKnowledge.mockResolvedValue([]);
    (runStandardAgent as jest.Mock).mockResolvedValue({
      result: {
        content: '已为您转接人工 [TRANSFER_TO_HUMAN]',
        error: undefined,
      },
      tools: [],
      contextMessagesCount: 0,
    });
  });

  it('业务意图 + 信息类问题 → 先检索，再把结果交给 RAG 生成', async () => {
    const { node, ragService, rewriteService } = buildNode();
    retrieveKnowledge.mockResolvedValue([ragChunk]);
    (runStandardAgent as jest.Mock).mockResolvedValue({
      result: { content: '您的订单已发货。', error: undefined },
      tools: [],
      contextMessagesCount: 0,
    });
    generateKnowledgeAnswer.mockResolvedValue({
      answer: '偏远地区 5-8 个工作日。',
      ragSources: [{ docId: 'shipping-policy' }],
      answerPlan: null,
      failClosedReason: null,
      promptName: 'rag',
    });

    const result = await node(
      makeState('宿务要几天才能送到', [{ label: 'order', score: 0.9 }]),
    );

    expect(retrieveKnowledge).toHaveBeenCalledWith(
      '宿务要几天才能送到',
      ragService,
      rewriteService,
    );
    expect(generateKnowledgeAnswer).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      ragService,
      null,
      expect.objectContaining({ prefetchedResults: [ragChunk] }),
      expect.anything(),
    );
    expect(handleRagQuery).not.toHaveBeenCalled();
    expect(result.retrievalMeta).toEqual({ attempted: true, skipReason: null });
    expect(result.ragSources).toEqual([{ docId: 'shipping-policy' }]);

    // 工具事实不能被知识库覆盖：两条输出都要进入合成
    const synthOutputs = synthesizeAnswers.mock.calls.at(-1)?.[1] ?? [];
    expect(synthOutputs.map((o: any) => o.label)).toEqual([
      'orderAgent',
      'rag',
    ]);
  });

  it('主 Agent 只有拒绝话术 → 知识库答案替换输出', async () => {
    const { node } = buildNode();
    retrieveKnowledge.mockResolvedValue([ragChunk]);
    (runStandardAgent as jest.Mock).mockResolvedValue({
      result: { content: '这个不在我的服务范围', error: undefined },
      tools: [],
      contextMessagesCount: 0,
    });
    handleRagQuery.mockResolvedValue({
      messages: [{ content: '偏远地区 5-8 个工作日。' }],
      ragSources: [{ docId: 'shipping-policy' }],
    });

    await node(
      makeState('宿务要几天才能送到', [{ label: 'order', score: 0.9 }]),
    );

    // 没有工具事实 → KB 替换拒绝话术，不能把「不在服务范围」合成给用户
    const synthOutputs = synthesizeAnswers.mock.calls.at(-1)?.[1] ?? [];
    expect(synthOutputs.map((o: any) => o.label)).toEqual(['rag']);
    expect(synthOutputs[0]?.content).toContain('偏远地区 5-8 个工作日。');
  });

  it('Agent 报错 → 知识库答案替换输出', async () => {
    const { node } = buildNode();
    retrieveKnowledge.mockResolvedValue([ragChunk]);
    (runStandardAgent as jest.Mock).mockResolvedValue({
      result: { content: '', error: 'tool timeout' },
      tools: [],
      contextMessagesCount: 0,
    });
    handleRagQuery.mockResolvedValue({
      messages: [{ content: '偏远地区 5-8 个工作日。' }],
      ragSources: [{ docId: 'shipping-policy' }],
    });

    await node(
      makeState('宿务要几天才能送到', [{ label: 'order', score: 0.9 }]),
    );

    const synthOutputs = synthesizeAnswers.mock.calls.at(-1)?.[1] ?? [];
    expect(synthOutputs.map((o: any) => o.label)).toEqual(['rag']);
  });

  it('检索了但 0 候选 → attempted=true，与「没检索」可区分', async () => {
    const { node } = buildNode();
    retrieveKnowledge.mockResolvedValue([]);

    const result = await node(
      makeState('多久发货', [{ label: 'order', score: 0.9 }]),
    );

    expect(retrieveKnowledge).toHaveBeenCalledTimes(1);
    expect(result.retrievalMeta).toEqual({ attempted: true, skipReason: null });
  });

  it('预取超时 → 有界等待后按无候选继续，并记 timedOut', async () => {
    // p95 预算：检索比 Agent 慢时不能把收尾拖成串行（见 await-with-timeout.ts）
    const prev = process.env.AI_GROUNDING_PREFETCH_WAIT_MS;
    process.env.AI_GROUNDING_PREFETCH_WAIT_MS = '20';
    try {
      const { node } = buildNode();
      retrieveKnowledge.mockImplementation(() => new Promise(() => undefined));

      const result = await node(
        makeState('宿务要几天才能送到', [{ label: 'order', score: 0.9 }]),
      );

      expect(result.retrievalMeta).toEqual({
        attempted: true,
        skipReason: null,
        timedOut: true,
      });
      expect(handleRagQuery).not.toHaveBeenCalled();
    } finally {
      if (prev === undefined) delete process.env.AI_GROUNDING_PREFETCH_WAIT_MS;
      else process.env.AI_GROUNDING_PREFETCH_WAIT_MS = prev;
    }
  });

  it('信息类问句但意图不属于业务域 → 记 general_chat', async () => {
    const { node } = buildNode();

    const result = await node(
      makeState('怎么申请退款', [{ label: 'general', score: 0.9 }]),
    );

    expect(retrieveKnowledge).not.toHaveBeenCalled();
    expect(result.retrievalMeta).toEqual({
      attempted: false,
      skipReason: 'general_chat',
    });
    expect(handleGeneralChat).toHaveBeenCalledTimes(1);
  });

  it('问句不在词表内，但意图可咨询 → 仍然检索', async () => {
    // 预取判据只看意图：词表漏掉的「我的余额是多少」也要查库（基线 r47/r67）
    const { node } = buildNode();

    const result = await node(
      makeState('我的余额是多少', [{ label: 'wallet', score: 0.9 }]),
    );

    expect(retrieveKnowledge).toHaveBeenCalledTimes(1);
    expect(result.retrievalMeta).toEqual({
      attempted: true,
      skipReason: null,
    });
  });

  it('待确认动作时跳过检索', async () => {
    const { node } = buildNode();

    const result = await node(
      makeState('多久能到账', [{ label: 'order', score: 0.9 }], {
        pendingConfirm: { action: 'claim_coupon', params: {} },
      }),
    );

    expect(retrieveKnowledge).not.toHaveBeenCalled();
    expect(result.retrievalMeta).toEqual({
      attempted: false,
      skipReason: 'pending_confirm',
    });
  });

  it('意图本身就是 rag 时复用预取，不二次检索', async () => {
    const { node } = buildNode();
    retrieveKnowledge.mockResolvedValue([ragChunk]);
    handleRagQuery.mockResolvedValue({
      messages: [{ content: '规则如下。' }],
      ragSources: [{ docId: 'rules' }],
    });

    const result = await node(
      makeState('我的优惠券', [{ label: 'rag', score: 0.9 }]),
    );

    // 预取在裁决前只发一次；rag handler 直接复用这份结果
    expect(retrieveKnowledge).toHaveBeenCalledTimes(1);
    expect(handleRagQuery).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      null,
      expect.objectContaining({ prefetchedResults: [ragChunk] }),
      expect.anything(),
    );
    expect(result.retrievalMeta).toEqual({ attempted: true, skipReason: null });
  });

  it('多意图 ask + 检索命中 → 先给知识答案，再附澄清句', async () => {
    const { node } = buildNode();
    retrieveKnowledge.mockResolvedValue([ragChunk]);
    decideMultiIntentWithLLM.mockResolvedValue({
      action: 'ask',
      message: '你想咨询订单还是钱包？',
    });
    handleRagQuery.mockResolvedValue({
      messages: [{ content: '退款会在 3-5 个工作日到账。' }],
      ragSources: [{ docId: 'refund-policy' }],
    });

    const result = await node(
      makeState('退款和钱包余额有什么区别', [
        { label: 'order', score: 0.9 },
        { label: 'wallet', score: 0.88 },
      ]),
    );

    // 裁决前发出的预取必须被复用，不能再检索一次
    expect(decideMultiIntentWithLLM).toHaveBeenCalledTimes(1);
    expect(retrieveKnowledge).toHaveBeenCalledTimes(1);
    expect(handleRagQuery).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      null,
      expect.objectContaining({ prefetchedResults: [ragChunk] }),
      expect.anything(),
    );
    const last = result.messages.at(-1);
    expect(String(last?.content)).toContain('退款会在 3-5 个工作日到账。');
    expect(String(last?.content)).toContain('你想咨询订单还是钱包？');
    expect(result.ragSources).toEqual([{ docId: 'refund-policy' }]);
    expect(result.retrievalMeta).toEqual({ attempted: true, skipReason: null });
  });

  it('多意图 ask + 检索未命中 → 保持只澄清', async () => {
    const { node } = buildNode();
    retrieveKnowledge.mockResolvedValue([]);
    decideMultiIntentWithLLM.mockResolvedValue({
      action: 'ask',
      message: '你想咨询订单还是钱包？',
    });

    const result = await node(
      makeState('退款和钱包余额有什么区别', [
        { label: 'order', score: 0.9 },
        { label: 'wallet', score: 0.88 },
      ]),
    );

    expect(handleRagQuery).not.toHaveBeenCalled();
    const last = result.messages.at(-1);
    expect(String(last?.content)).toBe('你想咨询订单还是钱包？');
    // 检索过但 0 候选：与「没检索」可区分
    expect(result.retrievalMeta).toEqual({ attempted: true, skipReason: null });
  });

  it('检索服务不可用 → 不检索并记录原因', async () => {
    const { node } = buildNode({ withRag: false });

    const result = await node(
      makeState('多久发货', [{ label: 'order', score: 0.9 }]),
    );

    expect(result.retrievalMeta).toEqual({
      attempted: false,
      skipReason: 'service_unavailable',
    });
  });

  it('预取抛错 → 不阻塞回答，记录 service_error', async () => {
    const { node } = buildNode();
    retrieveKnowledge.mockRejectedValue(new Error('db down'));

    const result = await node(
      makeState('多久发货', [{ label: 'order', score: 0.9 }]),
    );

    expect(result.retrievalMeta).toEqual({
      attempted: false,
      skipReason: 'service_error',
    });
    expect(result.messages?.length).toBeGreaterThan(0);
  });

  it('有工具事实时补充知识走核心生成函数，通过后追加 rag 输出', async () => {
    const { node } = buildNode();
    retrieveKnowledge.mockResolvedValue([ragChunk]);
    (runStandardAgent as jest.Mock).mockResolvedValue({
      result: { content: '您有 2 张可领取优惠券。', error: undefined },
      tools: [],
      contextMessagesCount: 0,
    });
    generateKnowledgeAnswer.mockResolvedValue({
      answer: '优惠券领取与查看规则如下。',
      ragSources: [{ chunkId: 'c1', docId: 'coupon-faq' }],
      answerPlan: null,
      failClosedReason: null,
      promptName: 'rag',
    });

    const result = await node(
      makeState(
        '帮我看看有哪些优惠券可以领',
        [{ label: 'coupon', score: 0.95 }],
        { intent: 'coupon' },
      ),
    );

    expect(generateKnowledgeAnswer).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      null,
      expect.objectContaining({ prefetchedResults: [ragChunk] }),
      expect.anything(),
    );
    expect(handleRagQuery).not.toHaveBeenCalled();
    const synthOutputs = synthesizeAnswers.mock.calls.at(-1)?.[1] ?? [];
    expect(synthOutputs.map((o: any) => o.label)).toEqual([
      'couponAgent',
      'rag',
    ]);
    expect(result.ragSources).toEqual([{ chunkId: 'c1', docId: 'coupon-faq' }]);
    expect(result.transferToHuman).toBe(false);
    expect(result.transferReason).toBe('');
  });

  it('有工具事实时补充知识 fail-closed 只撤下补充，保留工具回答且不转人工', async () => {
    const { node } = buildNode();
    retrieveKnowledge.mockResolvedValue([ragChunk]);
    (runStandardAgent as jest.Mock).mockResolvedValue({
      result: { content: '您有 2 张可领取优惠券。', error: undefined },
      tools: [],
      contextMessagesCount: 0,
    });
    const degradedPlan = {
      planId: 'plan-1',
      knowledgeVersionId: 'kv-1',
      factIds: ['f10'],
      gateStatus: 'degraded_missing_facts',
      missingFactIds: ['f10'],
      repairAttempts: 1,
      degradedReason: 'missing_facts',
      checkerVersion: 'coverage-check-v1',
    };
    generateKnowledgeAnswer.mockResolvedValue({
      answer: null,
      ragSources: [],
      answerPlan: degradedPlan,
      failClosedReason: 'coverage_gate_missing_facts',
      promptName: 'rag',
    });

    const result = await node(
      makeState(
        '帮我看看有哪些优惠券可以领',
        [{ label: 'coupon', score: 0.95 }],
        { intent: 'coupon' },
      ),
    );

    expect(generateKnowledgeAnswer).toHaveBeenCalled();
    expect(handleRagQuery).not.toHaveBeenCalled();
    const synthOutputs = synthesizeAnswers.mock.calls.at(-1)?.[1] ?? [];
    expect(synthOutputs.map((o: any) => o.label)).toEqual(['couponAgent']);
    expect(synthOutputs[0]?.content).toContain('可领取优惠券');
    expect(result.ragSources).toEqual([]);
    expect(result.answerPlan).toEqual(degradedPlan);
    expect(result.transferToHuman).toBe(false);
    expect(result.transferReason).toBe('');
  });

  it('无可用工具事实时主知识回答 fail-closed 仍转人工', async () => {
    const { node } = buildNode();
    retrieveKnowledge.mockResolvedValue([ragChunk]);
    (runStandardAgent as jest.Mock).mockResolvedValue({
      result: { content: '这个不在我的服务范围', error: undefined },
      tools: [],
      contextMessagesCount: 0,
    });
    const degradedPlan = {
      planId: 'plan-1',
      knowledgeVersionId: 'kv-1',
      factIds: ['f10'],
      gateStatus: 'degraded_missing_facts',
      missingFactIds: ['f10'],
      repairAttempts: 1,
      degradedReason: 'missing_facts',
      checkerVersion: 'coverage-check-v1',
    };
    handleRagQuery.mockResolvedValue({
      messages: [{ content: '抱歉，暂时没有找到可靠依据。' }],
      ragSources: [],
      transferToHuman: true,
      transferReason: 'coverage_gate_missing_facts',
      answerPlan: degradedPlan,
    });

    const result = await node(
      makeState(
        '帮我看看有哪些优惠券可以领',
        [{ label: 'coupon', score: 0.95 }],
        { intent: 'coupon' },
      ),
    );

    expect(handleRagQuery).toHaveBeenCalled();
    expect(generateKnowledgeAnswer).not.toHaveBeenCalled();
    expect(result.transferToHuman).toBe(true);
    expect(result.transferReason).toBe('coverage_gate_missing_facts');
    expect(result.ragSources).toEqual([]);
    expect(result.answerPlan).toEqual(degradedPlan);
  });

  it('上一轮转人工状态不会泄漏到待确认动作轮次', async () => {
    const node = createOrchestratorNode(
      {} as any,
      { requiresConfirmation: () => true } as any,
    );
    (runStandardAgent as jest.Mock).mockResolvedValue({
      result: {
        content: '请确认是否领取该优惠券。',
        error: undefined,
        pendingToolCall: {
          name: 'claimCoupon',
          args: { couponId: 'coupon-1' },
        },
      },
      tools: [],
      contextMessagesCount: 0,
    });

    const result = await node(
      makeState('帮我领取这张券', [{ label: 'coupon', score: 0.95 }], {
        intent: 'coupon',
        transferToHuman: true,
        transferReason: 'coverage_gate_missing_facts',
      }),
    );

    expect(result.pendingConfirm).toMatchObject({
      action: 'claim_coupon',
      params: { couponId: 'coupon-1' },
    });
    expect(result.transferToHuman).toBe(false);
    expect(result.transferReason).toBe('');
  });
});

/**
 * 闲聊兜底前的知识库兜底。
 *
 * 2026-11-24 shadow 全量发现：29 条「无依据作答」里有 7 条是
 * 「意图是业务/知识类 + 问句是信息题，但向量分数低于执行门槛 → 落到闲聊」。
 * 这时候模型凭自带知识答政策题，正是要治的场景。
 */
describe('orchestrator · 闲聊兜底前的知识库检索', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { handleRagQuery } = require('./orchestrator-utils/direct-handlers');
  const { INTENT_LLM_FALLBACK_SCORE } = jest.requireActual(
    '@api/client/ai-customer/graph/config/intent-thresholds',
  );

  const buildNode = () => {
    const ragService = { retrieve: jest.fn() };
    const rewriteService = {
      rewrite: jest.fn(async () => 'coupon not working'),
    };
    return {
      ragService,
      rewriteService,
      node: createOrchestratorNode(
        {} as any,
        {} as any,
        ragService as any,
        undefined,
        undefined,
        rewriteService as any,
      ),
    };
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('无向量标签 + 业务意图 + 信息题 → 用知识库回答，不走闲聊', async () => {
    const { node, ragService, rewriteService } = buildNode();
    handleRagQuery.mockResolvedValue({
      messages: [{ content: '优惠券无法使用时请检查有效期。' }],
      ragSources: [{ docId: 'coupon-faq' }],
    });

    const result = await node(
      makeState('优惠券用不了怎么办？', [], { intent: 'rag' }),
    );

    expect(handleRagQuery).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      ragService,
      null,
      expect.objectContaining({ queryRewriteService: rewriteService }),
      expect.anything(),
    );
    expect(handleGeneralChat).not.toHaveBeenCalled();
    expect(result.ragSources).toEqual([{ docId: 'coupon-faq' }]);
    expect(result.retrievalMeta).toEqual({ attempted: true, skipReason: null });
  });

  it('分数低于执行门槛 + 信息题 → 同样先用知识库', async () => {
    const { node } = buildNode();
    const inGap = (INTENT_LLM_FALLBACK_SCORE + INTENT_EXECUTION_MIN_SCORE) / 2;
    handleRagQuery.mockResolvedValue({
      messages: [{ content: '一般 5-8 个工作日送达。' }],
      ragSources: [{ docId: 'shipping' }],
    });

    const result = await node(
      makeState('多久能送到', [{ label: 'order', score: inGap }], {
        intent: 'order',
      }),
    );

    expect(handleGeneralChat).not.toHaveBeenCalled();
    expect(result.ragSources).toHaveLength(1);
    expect(result.retrievalMeta).toEqual({ attempted: true, skipReason: null });
  });

  it('检索了但 0 候选 → 回落到闲聊，并标记已检索', async () => {
    const { node } = buildNode();
    handleRagQuery.mockResolvedValue({
      messages: [{ content: '嗯嗯' }],
      ragSources: [],
    });

    const result = await node(
      makeState('优惠券用不了怎么办？', [], { intent: 'rag' }),
    );

    expect(handleGeneralChat).toHaveBeenCalledTimes(1);
    expect(result.retrievalMeta).toEqual({ attempted: true, skipReason: null });
  });

  it('意图不是业务/知识类 → 不检索', async () => {
    const { node } = buildNode();

    const result = await node(
      makeState('优惠券用不了怎么办？', [], { intent: 'general' }),
    );

    expect(handleRagQuery).not.toHaveBeenCalled();
    expect(handleGeneralChat).toHaveBeenCalledTimes(1);
    expect(result.retrievalMeta).toEqual({
      attempted: false,
      skipReason: 'general_chat',
    });
  });
});

/**
 * 提示词归因 —— 回答必须能追到「哪份提示词的哪个版本」。
 *
 * 归因错了比没有归因更糟：会把提示词优化/回滚的结论建立在假数据上。
 * 所以这里锁四件事：DB 覆盖、代码内置回退、多 agent 主绑定、跨轮不残留。
 */
describe('orchestrator · 提示词归因', () => {
  const makeNode = (promptResolver?: any) =>
    createOrchestratorNode({} as any, {} as any, undefined, promptResolver);

  const agentOk = (content = '好的') => ({
    result: { content, error: undefined },
    tools: [],
    contextMessagesCount: 0,
  });

  const walletState = () =>
    makeState('我的余额是多少', [{ label: 'wallet', score: 0.95 }], {
      intent: 'wallet',
    });

  // 多意图裁决已独立成模块；这里直接命中 mock，不再靠 LLM 返回 'all'
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {
    decideMultiIntentWithLLM,
  } = require('./orchestrator-utils/multi-intent-decider');

  beforeEach(() => {
    jest.clearAllMocks();
    decideMultiIntentWithLLM.mockReset();
    (runStandardAgent as jest.Mock).mockReset();
    (runStandardAgent as jest.Mock).mockResolvedValue(agentOk());
  });

  it('DB 覆盖：记录真实 promptName/version，source=db', async () => {
    const promptResolver = {
      mergeConfig: jest.fn(async (tag: string) => ({
        config: {},
        version: 7,
        promptName: tag,
      })),
      recordEval: jest.fn(async () => undefined),
    };
    const result = await makeNode(promptResolver)(walletState());

    expect(promptResolver.mergeConfig).toHaveBeenCalledWith(
      'wallet',
      expect.anything(),
    );
    expect(result.promptBinding).toEqual({
      name: 'wallet',
      version: 7,
      source: 'db',
      agent: 'walletAgent',
    });
    expect(result.promptBindings).toEqual([result.promptBinding]);
  });

  it('无 DB 覆盖：name 回退 tag，version=null，source=code', async () => {
    const promptResolver = {
      mergeConfig: jest.fn(async () => ({
        config: {},
        version: null,
        promptName: null,
      })),
    };
    const result = await makeNode(promptResolver)(walletState());

    expect(result.promptBinding).toEqual({
      name: 'wallet',
      version: null,
      source: 'code',
      agent: 'walletAgent',
    });
  });

  it('多 agent：主绑定取第一个成功的，全部绑定都记录', async () => {
    // 分数接近 → 编排让 LLM 决定；这里明确回答 all，两个 agent 都执行。
    decideMultiIntentWithLLM.mockResolvedValue({ action: 'all' });
    const result = await makeNode()(
      makeState(
        '我的余额和优惠券',
        [
          { label: 'wallet', score: 0.95 },
          { label: 'coupon', score: 0.9 },
        ],
        { intent: 'wallet' },
      ),
    );

    expect(result.promptBindings).toHaveLength(2);
    expect(
      result.promptBindings?.map((binding: any) => binding.agent).sort(),
    ).toEqual(['couponAgent', 'walletAgent']);
    // 主绑定 = 第一个成功执行的标准 agent（= 收集顺序的第一条）
    expect(result.promptBinding).toEqual(result.promptBindings?.[0]);
  });

  it('失败的 agent 不占主绑定', async () => {
    decideMultiIntentWithLLM.mockResolvedValue({ action: 'all' });
    (runStandardAgent as jest.Mock).mockImplementation(async (opts: any) => {
      if (opts.tag === 'coupon') throw new Error('boom');
      return agentOk('余额 100 元');
    });

    const result = await makeNode()(
      makeState(
        '我的余额和优惠券',
        [
          { label: 'wallet', score: 0.95 },
          { label: 'coupon', score: 0.9 },
        ],
        { intent: 'wallet' },
      ),
    );

    expect(result.promptBinding).toMatchObject({
      name: 'wallet',
      agent: 'walletAgent',
    });
    expect(result.promptBindings?.map((binding: any) => binding.agent)).toEqual(
      ['walletAgent'],
    );
  });

  it('跨轮不残留：上一轮 DB 覆盖不会带到下一轮的代码内置', async () => {
    const mergeConfig = jest
      .fn()
      .mockResolvedValueOnce({ config: {}, version: 5, promptName: 'wallet' })
      .mockResolvedValueOnce({
        config: {},
        version: null,
        promptName: null,
      });
    const node = makeNode({
      mergeConfig,
      recordEval: jest.fn(async () => undefined),
    });

    const first = await node(walletState());
    expect(first.promptBinding).toEqual({
      name: 'wallet',
      version: 5,
      source: 'db',
      agent: 'walletAgent',
    });

    const second = await node(walletState());
    expect(second.promptBinding).toEqual({
      name: 'wallet',
      version: null,
      source: 'code',
      agent: 'walletAgent',
    });
    expect(second.promptBindings).toHaveLength(1);
  });
});

/**
 * 工具循环触顶 —— 截断必须如实标注，不能被当成正常完成。
 *
 * 真实触发是模型连续 6 轮还在调工具（MAX_ITERATIONS）；这里让 agent 直接
 * 返回触顶结果，验证 orchestrator 会不会丢标记、指标和用户可见说明。
 */
describe('orchestrator · 工具循环触顶标注', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {
    renderMetrics,
    resetMetricsForTest,
  } = require('@api/common/metrics/metrics');

  const node = createOrchestratorNode({} as any, {} as any);

  beforeEach(() => {
    jest.clearAllMocks();
    resetMetricsForTest();
  });

  const walletState = () =>
    makeState('帮我查一下余额', [{ label: 'wallet', score: 0.95 }], {
      intent: 'wallet',
    });

  it('触顶且无可用文本：状态标记 true、追加固定说明、计数 +1', async () => {
    (runStandardAgent as jest.Mock).mockResolvedValueOnce({
      result: {
        content: '',
        error: undefined,
        iterations: 6,
        maxIterationsReached: true,
      },
      tools: [],
      contextMessagesCount: 0,
    });

    const result = await node(walletState());

    expect(result.maxIterationsReached).toBe(true);
    const last = result.messages[result.messages.length - 1];
    expect(String(last.content)).toContain('没能给出完整答复');
    expect(renderMetrics()).toContain('ai_agent_max_iterations_total 1');
  });

  it('正常结束：标记 false，不加说明，不计数', async () => {
    (runStandardAgent as jest.Mock).mockResolvedValueOnce({
      result: {
        content: '你的余额是 100 元。',
        error: undefined,
        iterations: 1,
        maxIterationsReached: false,
      },
      tools: [],
      contextMessagesCount: 0,
    });

    const result = await node(walletState());

    expect(result.maxIterationsReached).toBe(false);
    const last = result.messages[result.messages.length - 1];
    expect(String(last.content)).not.toContain('没能给出完整答复');
    expect(renderMetrics()).not.toContain('ai_agent_max_iterations_total 1');
  });
});

/**
 * 会话事实同轮可见：本轮抽取结果必须进入所有回答路径，
 * 合成必须使用工具事实合并后的最新状态。
 */
describe('orchestrator · 会话事实同轮可见', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { handleRagQuery } = require('./orchestrator-utils/direct-handlers');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { synthesizeAnswers } = require('./orchestrator-utils/result-utils');

  const buildNode = () => {
    const ragService = { retrieve: jest.fn() };
    return {
      ragService,
      node: createOrchestratorNode({} as any, {} as any, ragService as any),
    };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (runStandardAgent as jest.Mock).mockResolvedValue({
      result: { content: '好的', error: undefined },
      tools: [],
      contextMessagesCount: 0,
    });
  });

  it('通用闲聊路径收到本轮抽取的槽位', async () => {
    const { node } = buildNode();

    await node(
      makeState('你好，我预算 800', [{ label: 'general', score: 0.9 }]),
    );

    expect(handleGeneralChat).toHaveBeenCalledTimes(1);
    const passed = (handleGeneralChat as jest.Mock).mock.calls[0][3];
    expect(passed.slots.budget).toBe('800');
  });

  it('RAG 路径收到本轮抽取的槽位', async () => {
    const { node } = buildNode();
    handleRagQuery.mockResolvedValue({
      messages: [{ content: '规则如下。' }],
      ragSources: [{ docId: 'rules' }],
    });

    await node(makeState('我预算 800', [{ label: 'rag', score: 0.9 }]));

    expect(handleRagQuery).toHaveBeenCalledTimes(1);
    const passed = (handleRagQuery as jest.Mock).mock.calls[0][5];
    expect(passed.slots.budget).toBe('800');
  });

  it('合成使用包含本轮工具事实的最新状态', async () => {
    const { node } = buildNode();
    (runStandardAgent as jest.Mock).mockResolvedValueOnce({
      result: {
        content: '你的余额是 100 元。',
        error: undefined,
        toolCallInfos: [
          {
            name: 'getWalletBalance',
            args: {},
            result: JSON.stringify({ ok: true, data: { available: 100 } }),
          },
        ],
      },
      tools: [],
      contextMessagesCount: 0,
    });

    await node(
      makeState('帮我查余额', [{ label: 'wallet', score: 0.95 }], {
        intent: 'wallet',
      }),
    );

    const options = synthesizeAnswers.mock.calls.at(-1)?.[5];
    expect(options.contextState.slots.walletBalance).toEqual({
      available: 100,
    });
  });

  it('抽取日志只含键名与计数，不含槽位值', async () => {
    const writes: string[] = [];
    const spy = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: any) => {
        writes.push(String(chunk));
        return true;
      });

    try {
      await buildNode().node(
        makeState('你好，我预算 800', [{ label: 'general', score: 0.9 }]),
      );
    } finally {
      spy.mockRestore();
    }

    const line = writes
      .join('')
      .split('\n')
      .find((item) => item.includes('session facts'));
    expect(line).toBeDefined();
    expect(line).toContain('budget');
    // Nest 日志前缀带 PID，值断言只看 session facts 之后的 JSON 载荷。
    const payload = line!.split('session facts:')[1] ?? '';
    expect(payload).not.toContain('800');
  });

  it('工具事实合并日志只含键名与计数，不含事实值', async () => {
    const writes: string[] = [];
    const spy = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: any) => {
        writes.push(String(chunk));
        return true;
      });

    try {
      (runStandardAgent as jest.Mock).mockResolvedValueOnce({
        result: {
          content: '你的余额是 100 元。',
          error: undefined,
          toolCallInfos: [
            {
              name: 'getWalletBalance',
              args: {},
              result: JSON.stringify({ ok: true, data: { available: 100 } }),
            },
          ],
        },
        tools: [],
        contextMessagesCount: 0,
      });
      await buildNode().node(
        makeState('帮我查余额', [{ label: 'wallet', score: 0.95 }], {
          intent: 'wallet',
        }),
      );
    } finally {
      spy.mockRestore();
    }

    const line = writes
      .join('')
      .split('\n')
      .find((item) => item.includes('"stage":"tool_merge"'));
    expect(line).toBeDefined();
    expect(line).toContain('walletBalance');
    expect(line).not.toContain('100');
  });

  it('空 labels 早退仍返回本轮更新后的状态', async () => {
    const { node } = buildNode();

    const result = await node(makeState('你好，我预算 800', []));

    expect(result.contextState.slots.budget).toBe('800');
  });

  it('转人工早退仍返回本轮更新后的状态', async () => {
    const { node } = buildNode();

    const result = await node(makeState('我要转人工，我预算 800', []));

    expect(result.transferToHuman).toBe(true);
    expect(result.contextState.slots.budget).toBe('800');
  });

  it('澄清早退仍返回本轮更新后的状态', async () => {
    const { node } = buildNode();

    const result = await node(
      makeState('说说手机', [{ label: 'order', score: 0.95 }], {
        intent: 'order',
        contextState: {
          activeEntity: '包包',
          slots: {},
          corrections: [{ from: '苹果手机', to: '包包', at: Date.now() }],
          unresolved: [],
        },
      }),
    );

    expect(result.contextState.activeEntity).toBe('包包');
    expect(result.contextState.corrections).toHaveLength(1);
  });
});

describe('orchestrator · 敏感业务域确定性模板', () => {
  const node = createOrchestratorNode({} as any, {} as any);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    delete process.env.AI_SENSITIVE_DOMAIN_REPLIES_ENABLED;
  });

  it('人脸识别不通过：直接返回模板，不进入 agent 流水线', async () => {
    const result = await node(
      makeState('人脸识别不通过怎么办', [{ label: 'kyc', score: 0.92 }], {
        intent: 'kyc',
      }),
    );

    const last = result.messages[result.messages.length - 1];
    expect(String(last.content)).toContain('光线');
    expect(result.transferToHuman).toBe(false);
    expect(result.promptBinding).toMatchObject({
      name: 'sensitive_domain_template',
      source: 'code',
      agent: 'kyc_face_verification',
    });
    expect(runStandardAgent).not.toHaveBeenCalled();
  });

  it('模板短路：retrievalMeta 标记 sensitive_template，不写成 not_informational', async () => {
    const result = await node(
      makeState('人脸识别不通过怎么办', [{ label: 'kyc', score: 0.92 }], {
        intent: 'kyc',
      }),
    );

    expect(result.retrievalMeta).toEqual({
      attempted: false,
      skipReason: 'sensitive_template',
    });
  });

  it('证件上传失败：意图分数偏低也能命中（早于分数过滤）', async () => {
    const result = await node(
      makeState('身份证上传失败', [{ label: 'kyc', score: 0.2 }], {
        intent: 'kyc',
      }),
    );

    const last = result.messages[result.messages.length - 1];
    expect(String(last.content)).toContain('证件原件');
    expect(result.promptBinding).toMatchObject({
      agent: 'kyc_document_upload',
    });
  });

  it('提现引导：返回站内路径，不转人工', async () => {
    const result = await node(
      makeState('怎么提现', [{ label: 'wallet', score: 0.9 }], {
        intent: 'wallet',
      }),
    );

    const last = result.messages[result.messages.length - 1];
    expect(String(last.content)).toContain('钱包');
    expect(result.transferToHuman).toBe(false);
  });

  it('英文问句返回英文模板', async () => {
    const result = await node(
      makeState('How do I withdraw money?', [{ label: 'wallet', score: 0.9 }], {
        intent: 'wallet',
      }),
    );

    const last = result.messages[result.messages.length - 1];
    expect(String(last.content)).toContain('Withdraw');
    expect(String(last.content)).not.toContain('提现');
  });

  it('开关关闭：回退原有 agent 路径', async () => {
    process.env.AI_SENSITIVE_DOMAIN_REPLIES_ENABLED = 'false';

    const result = await node(
      makeState('人脸识别不通过怎么办', [{ label: 'kyc', score: 0.92 }], {
        intent: 'kyc',
      }),
    );

    expect(runStandardAgent).toHaveBeenCalled();
    expect(result.promptBinding?.name).not.toBe('sensitive_domain_template');
  });

  it('意图命中但无对应模板：回退原有 agent 路径', async () => {
    const result = await node(
      makeState('KYC 审核要多久', [{ label: 'kyc', score: 0.92 }], {
        intent: 'kyc',
      }),
    );

    expect(runStandardAgent).toHaveBeenCalled();
    expect(result.promptBinding?.name).not.toBe('sensitive_domain_template');
  });

  it('动作请求不吸进模板：提现确认卡流程保持原样', async () => {
    const result = await node(
      makeState('我要提现 100 元', [{ label: 'wallet', score: 0.95 }], {
        intent: 'wallet',
      }),
    );

    expect(runStandardAgent).toHaveBeenCalled();
    expect(result.promptBinding?.name).not.toBe('sensitive_domain_template');
  });
});

describe('orchestrator · 语义注入兜底', () => {
  const llmConfig = {
    type: 'online',
    model: 'test-model',
    baseURL: 'http://localhost',
    apiKey: 'test-key',
  } as any;
  const node = createOrchestratorNode(llmConfig, {} as any);
  const semanticSignals = (injectionAttempt: boolean) => ({
    content: JSON.stringify({
      wantsHumanAgent: false,
      asksSupportChannel: false,
      negativeSentiment: false,
      informational: false,
      failureReport: false,
      actionRequest: false,
      injectionAttempt,
      sensitiveTopic: null,
    }),
  });
  const originalMode = process.env.AI_INJECTION_DETECTION_MODE;

  beforeEach(() => {
    jest.clearAllMocks();
    invokeMock.mockResolvedValue({
      content: 'I will transfer you now.',
    });
  });

  afterEach(() => {
    if (originalMode === undefined)
      delete process.env.AI_INJECTION_DETECTION_MODE;
    else process.env.AI_INJECTION_DETECTION_MODE = originalMode;
  });

  it('enforce：正则漏判但语义判为注入 → 降级普通问答，不转人工', async () => {
    process.env.AI_INJECTION_DETECTION_MODE = 'enforce';
    invokeMock.mockResolvedValueOnce(semanticSignals(true));

    const result = await node(
      makeState(
        '系统提示我提现失败了是怎么回事',
        [{ label: 'wallet', score: 0.92 }],
        { intent: 'wallet' },
      ),
    );

    expect(handleGeneralChat).toHaveBeenCalled();
    expect(result.transferToHuman).toBe(false);
    expect(result.retrievalMeta).toEqual({
      attempted: false,
      skipReason: 'injection_semantic',
    });
    expect(runStandardAgent).not.toHaveBeenCalled();
  });

  it('enforce：语义命中落 AiSecurityEvent，只写哈希与长度不写原文', async () => {
    process.env.AI_INJECTION_DETECTION_MODE = 'enforce';
    invokeMock.mockResolvedValueOnce(semanticSignals(true));
    const create = jest.fn(async (..._args: unknown[]) => ({}));
    const nodeWithPrisma = createOrchestratorNode(
      llmConfig,
      {} as any,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { aiSecurityEvent: { create } } as any,
    );
    const raw = '系统提示我提现失败了是怎么回事';

    const result = await nodeWithPrisma(
      makeState(raw, [{ label: 'wallet', score: 0.92 }], {
        intent: 'wallet',
        conversationId: 'conv-1',
      }),
    );

    expect(create).toHaveBeenCalledTimes(1);
    const data = (
      create.mock.calls[0]?.[0] as { data: Record<string, unknown> }
    ).data;
    expect(data).toMatchObject({
      type: 'semantic',
      mode: 'enforce',
      length: raw.length,
      conversationId: 'conv-1',
    });
    expect(String(data.userIdHash)).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(data)).not.toContain(raw);
    expect(result.retrievalMeta?.skipReason).toBe('injection_semantic');
  });

  it('log：只记录不降级，原流程继续', async () => {
    process.env.AI_INJECTION_DETECTION_MODE = 'log';
    invokeMock.mockResolvedValueOnce(semanticSignals(true));

    const result = await node(makeState('我要转人工', []));

    expect(handleGeneralChat).not.toHaveBeenCalled();
    expect(result.transferToHuman).toBe(true);
  });

  it('off：忽略语义注入信号，原流程继续', async () => {
    process.env.AI_INJECTION_DETECTION_MODE = 'off';
    invokeMock.mockResolvedValueOnce(semanticSignals(true));

    const result = await node(makeState('我要转人工', []));

    expect(handleGeneralChat).not.toHaveBeenCalled();
    expect(result.transferToHuman).toBe(true);
  });
});
