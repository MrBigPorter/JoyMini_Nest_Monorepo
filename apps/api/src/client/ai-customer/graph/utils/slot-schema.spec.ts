import {
  MAX_INJECTED_SLOT_CHARS,
  MAX_INJECTED_SLOT_KEYS,
  MAX_SLOT_VALUE_CHARS,
  TOOL_FACT_SLOT_KEYS,
  getUserFactSlotKeys,
  isToolFactSlotKey,
  isUserFactSlotKey,
  slotSourceMap,
  slotSourceOf,
} from './slot-schema';
import { DEFAULT_SESSION_ATTRIBUTE_SCHEMA } from '@api/common/ai/session-attribute-schema';

describe('slot-schema · 键清单与来源分类', () => {
  it('默认 schema 里的会话属性键全部归 user', () => {
    for (const def of DEFAULT_SESSION_ATTRIBUTE_SCHEMA) {
      expect(slotSourceOf(def.key)).toBe('user');
      expect(isUserFactSlotKey(def.key)).toBe(true);
      expect(isToolFactSlotKey(def.key)).toBe(false);
    }
    expect(getUserFactSlotKeys(DEFAULT_SESSION_ATTRIBUTE_SCHEMA)).toEqual(
      DEFAULT_SESSION_ATTRIBUTE_SCHEMA.map((def) => def.key),
    );
  });

  it('工具事实键全部归 tool，且与会话属性键不重名', () => {
    for (const key of TOOL_FACT_SLOT_KEYS) {
      expect(slotSourceOf(key)).toBe('tool');
      expect(isToolFactSlotKey(key)).toBe(true);
      expect(isUserFactSlotKey(key)).toBe(false);
    }
    const overlap = TOOL_FACT_SLOT_KEYS.filter((key) =>
      isUserFactSlotKey(key),
    );
    expect(overlap).toEqual([]);
  });

  it('未知键与旧内置键归 other', () => {
    expect(slotSourceOf('amount')).toBe('other');
    expect(slotSourceOf('codeword')).toBe('other');
    expect(slotSourceOf('friendBudget')).toBe('other');
  });

  it('分类跟随生效 schema：传自定义 schema 时用它判定', () => {
    const schema = [
      {
        key: 'deadline',
        label: '时间约束',
        category: 'recommendation' as const,
        valueType: 'text' as const,
        description: '用户提到的时间约束',
        examples: ['下周三要用'],
        maxChars: 40,
      },
    ];
    expect(slotSourceOf('deadline', schema)).toBe('user');
    expect(slotSourceOf('budget', schema)).toBe('other');
  });

  it('slotSourceMap 为快照内每个键算出来源', () => {
    expect(
      slotSourceMap({
        deadline: '下周三',
        walletBalance: { realBalance: '1.00' },
        codeword: '紫色小猫',
        amount: '500',
      }),
    ).toEqual({
      deadline: 'user',
      walletBalance: 'tool',
      codeword: 'other',
      amount: 'other',
    });
  });

  it('上限常量有效（正数且层级合理）', () => {
    expect(MAX_SLOT_VALUE_CHARS).toBeGreaterThan(0);
    expect(MAX_INJECTED_SLOT_KEYS).toBeGreaterThanOrEqual(
      DEFAULT_SESSION_ATTRIBUTE_SCHEMA.length,
    );
    expect(MAX_INJECTED_SLOT_CHARS).toBeGreaterThan(
      MAX_SLOT_VALUE_CHARS * DEFAULT_SESSION_ATTRIBUTE_SCHEMA.length,
    );
  });
});
