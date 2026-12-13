import {
  AGENT_ERROR_MSG,
  prepareSynthesizerInput,
  synthesizeAnswers,
} from './result-utils';

/**
 * 多 Agent 合成阶段的输入契约。
 *
 * Agent 失败时 orchestrator 会把 AGENT_ERROR_MSG 作为 content 写进 agentOutputs
 * （success=false）。这里锁定：错误文案不进入合成输入，兜底跟随输入语言。
 */
describe('prepareSynthesizerInput · 合成输入组装', () => {
  it('只有一路输出时直接返回正文，不标注来源', () => {
    const prepared = prepareSynthesizerInput([
      { label: 'order', content: '订单已发货', success: true },
    ]);
    expect(prepared.single).toBe('订单已发货');
  });

  it('多路输出带 [label] 标注', () => {
    const prepared = prepareSynthesizerInput([
      { label: 'order', content: '订单已发货', success: true },
      { label: 'coupon', content: '有一张 JOY10 优惠券', success: true },
    ]);
    expect(prepared.agentOutput).toContain('[order]: 订单已发货');
    expect(prepared.agentOutput).toContain('[coupon]: 有一张 JOY10 优惠券');
  });

  it('空内容被过滤', () => {
    const prepared = prepareSynthesizerInput([
      { label: 'order', content: '订单已发货', success: true },
      { label: 'coupon', content: '', success: true },
    ]);
    expect(prepared.single).toBe('订单已发货');
  });

  it('失败 Agent 的固定错误文案不进入合成输入', () => {
    const prepared = prepareSynthesizerInput([
      { label: 'order', content: '订单已发货', success: true },
      {
        label: 'coupon',
        content: AGENT_ERROR_MSG('coupon'),
        success: false,
        error: 'boom',
      },
    ]);
    expect(prepared.single).toBe('订单已发货');
    expect(prepared.agentOutput).not.toContain('encountered an issue');
  });
});

describe('synthesizeAnswers · 兜底与部分失败', () => {
  it('中文输入且无可用输出时返回中文兜底', async () => {
    const answer = await synthesizeAnswers({} as any, [], '我的订单到哪了');
    expect(answer).toContain('抱歉');
    expect(answer).not.toMatch(/^Sorry/);
  });

  it('英文输入且无可用输出时返回英文兜底', async () => {
    const answer = await synthesizeAnswers(
      {} as any,
      [],
      'where is my order',
    );
    expect(answer).toMatch(/^Sorry/);
  });

  it('全部 Agent 失败时不暴露 Agent 错误文案', async () => {
    const answer = await synthesizeAnswers(
      {} as any,
      [
        {
          label: 'order',
          content: AGENT_ERROR_MSG('order'),
          success: false,
          error: 'boom',
        },
      ],
      '我的订单到哪了',
    );
    expect(answer).toContain('抱歉');
    expect(answer).not.toContain('encountered an issue');
  });

  it('部分 Agent 失败时保留可用结论并追加提示', async () => {
    const answer = await synthesizeAnswers(
      {} as any,
      [
        { label: 'order', content: '订单已发货', success: true },
        {
          label: 'coupon',
          content: AGENT_ERROR_MSG('coupon'),
          success: false,
          error: 'boom',
        },
      ],
      '我的订单和优惠券',
    );
    expect(answer).toContain('订单已发货');
    expect(answer).toContain('部分内容暂时无法查询');
    expect(answer).not.toContain('encountered an issue');
  });
});
