import {
  applyUserSlots,
  detectCorrection,
  detectEntity,
  extractSlotCancellations,
  extractUserSlots,
  normalizeAttributeNumber,
  updateContextState,
} from './context-state-utils';
import type { AttributeCandidateMap } from './context-state-utils';
import { emptyContextState } from '@api/client/ai-customer/graph/state';
import { MAX_SLOT_VALUE_CHARS } from './slot-schema';

describe('context-state-utils · 实体与纠正', () => {
  it('识别“我的苹果手机去哪里了”的实体', () => {
    expect(detectEntity('我的苹果手机去哪里了')).toBe('苹果手机');
  });

  it('“不是苹果手机，是包包”识别为纠正（from → to）', () => {
    expect(detectCorrection('不是苹果手机，是包包')).toEqual({
      from: '苹果手机',
      to: '包包',
    });
  });

  it('改口后 activeEntity 被覆盖，旧实体只进 corrections', () => {
    const first = updateContextState(
      emptyContextState(),
      '我的苹果手机去哪里了',
    );
    expect(first.state.activeEntity).toBe('苹果手机');

    const second = updateContextState(first.state, '不是苹果手机，是包包');
    expect(second.state.activeEntity).toBe('包包');
    expect(second.state.corrections).toHaveLength(1);
    expect(second.state.corrections[0]).toMatchObject({
      from: '苹果手机',
      to: '包包',
    });
    expect(second.clarification).toBeUndefined();
  });

  it('事实纠正只记 corrections，不覆盖 activeEntity', () => {
    const first = updateContextState(
      emptyContextState(),
      '我的苹果手机去哪里了',
    );
    const second = updateContextState(first.state, '预算不是 500，是 800');

    expect(second.state.activeEntity).toBe('苹果手机');
    expect(second.state.corrections[0]).toMatchObject({
      from: '500',
      to: '800',
    });
    expect(second.state.unresolved).toEqual(first.state.unresolved);
  });

  it('纠正后再问“说说手机” → 先澄清，不默认回旧实体', () => {
    const first = updateContextState(
      emptyContextState(),
      '我的苹果手机去哪里了',
    );
    const second = updateContextState(first.state, '不是苹果手机，是包包');
    const third = updateContextState(second.state, '说说手机');

    expect(third.state.activeEntity).toBe('包包');
    expect(third.clarification).toContain('苹果手机');
    expect(third.clarification).toContain('包包');
  });

  it('纠正后问“那个到哪了” → 不澄清，继续用包包', () => {
    const first = updateContextState(
      emptyContextState(),
      '我的苹果手机去哪里了',
    );
    const second = updateContextState(first.state, '不是苹果手机，是包包');
    const third = updateContextState(second.state, '那个到哪了');

    expect(third.state.activeEntity).toBe('包包');
    expect(third.clarification).toBeUndefined();
  });
});

describe('context-state-utils · schema 驱动的事实槽位', () => {
  it('陈述句抽取预算 / 收礼人 / 时间约束', () => {
    expect(extractUserSlots('我预算 800 左右')).toEqual({ budget: '800' });
    expect(extractUserSlots('这个包是送给妈妈的')).toEqual({
      recipient: '妈妈',
    });
    expect(extractUserSlots('下周三要用')).toEqual({ deadline: '下周三' });
  });

  it('售后与提现场景抽取', () => {
    expect(extractUserSlots('收到是破的')).toEqual({ refundReason: '破损' });
    expect(extractUserSlots('想换货')).toEqual({ expectedResolution: '换货' });
    expect(extractUserSlots('想提 500')).toEqual({ withdrawAmount: '500' });
    expect(extractUserSlots('提到微信')).toEqual({ withdrawChannel: '微信' });
  });

  it('schema 里没有的键即使规则命中也不输出', () => {
    const schema = [
      {
        key: 'stylePreference',
        label: '款式偏好',
        category: 'recommendation' as const,
        valueType: 'text' as const,
        description: '用户对款式的偏好',
        examples: ['不要皮革'],
        maxChars: 40,
      },
    ];
    expect(extractUserSlots('我预算 800，送给妈妈', schema)).toEqual({});
  });

  it('问句不写槽位', () => {
    expect(extractUserSlots('我预算多少合适？')).toEqual({});
    expect(extractUserSlots('这个包是送给谁的？')).toEqual({});
    expect(extractUserSlots('什么时候到呢')).toEqual({});
  });

  it('纯否定不写槽位', () => {
    expect(extractUserSlots('预算不是 500')).toEqual({});
    expect(extractUserSlots('不要提现了')).toEqual({});
  });

  it('「预算不是 A，是 B」取 B', () => {
    expect(extractUserSlots('预算不是 500，是 800')).toEqual({
      budget: '800',
    });
  });

  it('含疑问词的陈述句不会被整句丢弃（但数值不写）', () => {
    expect(
      extractUserSlots('我朋友问我预算多少合适，我觉得 3000 可以'),
    ).toEqual({});
  });

  it('收礼人只认「送给」，排除代词与物流动作词', () => {
    expect(extractUserSlots('这个送给你')).toEqual({});
    expect(extractUserSlots('这份礼物送给快递员')).toEqual({});
    expect(extractUserSlots('送快递的到了')).toEqual({});
    expect(extractUserSlots('送给朋友')).toEqual({ recipient: '朋友' });
  });

  it('金额数字归一化', () => {
    expect(extractUserSlots('我预算 3000')).toEqual({ budget: '3000' });
    expect(extractUserSlots('我预算 1,000')).toEqual({ budget: '1000' });
    expect(extractUserSlots('我预算三千')).toEqual({ budget: '3000' });
    expect(extractUserSlots('我预算三千五')).toEqual({ budget: '3500' });
    expect(extractUserSlots('我预算一万二')).toEqual({ budget: '12000' });
  });

  it('normalizeAttributeNumber 归一化各类写法，非数字返回 null', () => {
    expect(normalizeAttributeNumber('八百')).toBe('800');
    expect(normalizeAttributeNumber('2,800')).toBe('2800');
    expect(normalizeAttributeNumber('3k')).toBe('3000');
    expect(normalizeAttributeNumber('1.5万')).toBe('15000');
    expect(normalizeAttributeNumber('abc')).toBeNull();
    expect(normalizeAttributeNumber('八百左右')).toBeNull();
  });

  it('候选值清洗：不可见字符被去掉、超长按 schema maxChars 截断', () => {
    const invisible = String.fromCodePoint(0x200b);
    expect(extractUserSlots(`送给妈${invisible}妈`)).toEqual({
      recipient: '妈妈',
    });

    const long = extractUserSlots(`送给${'长'.repeat(60)}`);
    expect(long.recipient).toBeDefined();
    expect(long.recipient!.length).toBeLessThanOrEqual(MAX_SLOT_VALUE_CHARS);
    expect(extractUserSlots(`送给妈\n妈`).recipient).not.toContain('\n');
  });

  it('文本值命中敏感值时不写入', () => {
    expect(
      updateContextState(emptyContextState(), '送给北京市朝阳区').state.slots,
    ).toEqual({});
    expect(
      updateContextState(emptyContextState(), '送给 13812345678').state.slots,
    ).toEqual({});
  });

  it('显式取消删除对应键', () => {
    const previous = {
      ...emptyContextState(),
      slots: { budget: '800', recipient: '妈妈' },
    };
    const result = updateContextState(previous, '不要这个预算了');

    expect(result.state.slots).not.toHaveProperty('budget');
    expect(result.state.slots.recipient).toBe('妈妈');
    expect(result.slotDiagnostics?.cancelledKeys).toEqual(['budget']);
    expect(extractSlotCancellations('不要这个预算了')).toEqual(['budget']);
  });

  it('updateContextState 合并槽位，且不覆盖工具槽位', () => {
    const previous = {
      ...emptyContextState(),
      slots: { walletBalance: { available: 100 } },
    };
    const result = updateContextState(previous, '我预算 800');
    expect(result.state.slots).toMatchObject({
      walletBalance: { available: 100 },
      budget: '800',
    });
  });

  it('纠正分支也带上本轮抽到的槽位', () => {
    const result = updateContextState(
      emptyContextState(),
      '预算不是 500，是 800，送给妈妈',
    );
    expect(result.state.corrections[0]).toMatchObject({
      from: '500',
      to: '800',
    });
    expect(result.state.slots.budget).toBe('800');
    expect(result.state.slots.recipient).toBe('妈妈');
  });

  it('传入模型候选时按 schema 校验后写入，不在 schema 的键丢弃', () => {
    const previous = emptyContextState();
    const extracted: AttributeCandidateMap = {
      budget: '八百',
      recipient: '妈妈',
      codeword: '紫色小猫',
    };
    const result = updateContextState(previous, '随便说点', extracted);

    expect(result.state.slots).toEqual({ budget: '800', recipient: '妈妈' });
    expect(result.slotDiagnostics?.droppedKeys).toEqual(['codeword']);
    expect(result.slotDiagnostics?.extractedKeys).toEqual([
      'budget',
      'recipient',
    ]);
  });
});

describe('context-state-utils · 白名单合并与并发', () => {
  const baseline = (): ReturnType<typeof emptyContextState> => ({
    ...emptyContextState(),
    slots: { walletBalance: { available: 100 } },
  });

  it('不同键共存', () => {
    const { state } = applyUserSlots(baseline(), { budget: '800' });
    expect(state.slots).toMatchObject({
      walletBalance: { available: 100 },
      budget: '800',
    });
  });

  it('同名冲突保留工具值并计数', () => {
    const slots = {
      walletBalance: '用户说余额是 999',
    } as unknown as AttributeCandidateMap;
    const { state, diagnostics } = applyUserSlots(baseline(), slots);

    expect(state.slots.walletBalance).toEqual({ available: 100 });
    expect(diagnostics.conflictKeys).toEqual(['walletBalance']);
    expect(diagnostics.extractedKeys).toEqual([]);
  });

  it('白名单外不写入', () => {
    const slots = { amount: '500' } as unknown as AttributeCandidateMap;
    const { state, diagnostics } = applyUserSlots(baseline(), slots);

    expect(state.slots).not.toHaveProperty('amount');
    expect(diagnostics.droppedKeys).toEqual(['amount']);
  });

  it('数值属性收到非数字时丢弃', () => {
    const slots = { budget: '差不多八百块上下' };
    const { state, diagnostics } = applyUserSlots(emptyContextState(), slots);

    expect(state.slots).not.toHaveProperty('budget');
    expect(diagnostics.droppedKeys).toEqual(['budget']);
  });

  it('合并不修改入参，返回新的 slots 对象', () => {
    const previous = baseline();
    const snapshot = JSON.parse(JSON.stringify(previous));
    const { state } = applyUserSlots(previous, { budget: '800' });

    expect(previous).toEqual(snapshot);
    expect(previous.slots).not.toHaveProperty('budget');
    expect(state.slots).not.toBe(previous.slots);
  });

  it('同一基线两次更新互不影响，顺序更新以后写为准', () => {
    const previous = baseline();
    const first = updateContextState(previous, '我预算 500');
    const second = updateContextState(previous, '我预算 800');

    expect(first.state.slots.budget).toBe('500');
    expect(second.state.slots.budget).toBe('800');
    expect(previous.slots).not.toHaveProperty('budget');

    const last = updateContextState(first.state, '我预算 800');
    expect(last.state.slots.budget).toBe('800');
    expect(first.state.slots.budget).toBe('500');
  });

  it('不同 thread 的状态互不影响', () => {
    const threadA = updateContextState(emptyContextState(), '我预算 500');
    const threadB = updateContextState(emptyContextState(), '我预算 800');

    expect(threadA.state.slots.budget).toBe('500');
    expect(threadB.state.slots.budget).toBe('800');
    expect(threadA.state.corrections).toHaveLength(0);
    expect(threadB.state.corrections).toHaveLength(0);
  });

  it('诊断信息只含键名与计数，不含槽位值', () => {
    const result = updateContextState(emptyContextState(), '送给妈妈，预算 800');
    expect(JSON.stringify(result.slotDiagnostics)).not.toContain('妈妈');
    expect(JSON.stringify(result.slotDiagnostics)).not.toContain('800');
    expect(result.slotDiagnostics?.extractedKeys).toEqual(
      expect.arrayContaining(['budget', 'recipient']),
    );
  });
});
