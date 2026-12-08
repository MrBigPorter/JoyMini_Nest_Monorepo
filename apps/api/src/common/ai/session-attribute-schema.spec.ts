import {
  DEFAULT_SESSION_ATTRIBUTE_SCHEMA,
  cloneDefaultSessionAttributeSchema,
  getSessionAttributeDef,
  isSessionAttributeKey,
  normalizeSessionAttributeSchema,
  sortSessionAttributeDefs,
} from './session-attribute-schema';

function validDef(overrides: Record<string, unknown> = {}) {
  return {
    key: 'budget',
    label: '用户预算',
    category: 'recommendation',
    valueType: 'number',
    description: '用户愿意花在推荐商品上的预算。',
    examples: ['预算 800 左右'],
    maxChars: 40,
    ...overrides,
  };
}

describe('session-attribute-schema', () => {
  it('默认清单自身通过校验', () => {
    const parsed = normalizeSessionAttributeSchema(
      cloneDefaultSessionAttributeSchema(),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value).toHaveLength(
        DEFAULT_SESSION_ATTRIBUTE_SCHEMA.length,
      );
      expect(parsed.value.map((def) => def.key)).toEqual(
        DEFAULT_SESSION_ATTRIBUTE_SCHEMA.map((def) => def.key),
      );
    }
  });

  it('空数组合法，表示停止抽取', () => {
    expect(normalizeSessionAttributeSchema([])).toEqual({
      ok: true,
      value: [],
    });
  });

  it('非数组被拒绝', () => {
    expect(normalizeSessionAttributeSchema({}).ok).toBe(false);
    expect(normalizeSessionAttributeSchema(null).ok).toBe(false);
    expect(normalizeSessionAttributeSchema('[]').ok).toBe(false);
  });

  it('重复键被拒绝', () => {
    const parsed = normalizeSessionAttributeSchema([
      validDef(),
      validDef({ label: '另一个预算' }),
    ]);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.message).toContain('重复');
  });

  it('与工具事实键冲突被拒绝', () => {
    const parsed = normalizeSessionAttributeSchema([
      validDef({ key: 'walletBalance' }),
    ]);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.message).toContain('工具事实');
  });

  it('原型污染键被拒绝', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      expect(
        normalizeSessionAttributeSchema([validDef({ key })]).ok,
      ).toBe(false);
    }
  });

  it('超过 20 条被拒绝', () => {
    const many = Array.from({ length: 21 }, (_, index) =>
      validDef({ key: `attr${index}` }),
    );
    const parsed = normalizeSessionAttributeSchema(many);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.message).toContain('20');
  });

  it('非法 key、label、description、examples、maxChars 被拒绝', () => {
    expect(normalizeSessionAttributeSchema([validDef({ key: '1abc' })]).ok).toBe(
      false,
    );
    expect(
      normalizeSessionAttributeSchema([validDef({ key: 'a'.repeat(33) })]).ok,
    ).toBe(false);
    expect(
      normalizeSessionAttributeSchema([validDef({ label: '' })]).ok,
    ).toBe(false);
    expect(
      normalizeSessionAttributeSchema([
        validDef({ label: '标'.repeat(21) }),
      ]).ok,
    ).toBe(false);
    expect(
      normalizeSessionAttributeSchema([validDef({ description: '' })]).ok,
    ).toBe(false);
    expect(
      normalizeSessionAttributeSchema([
        validDef({ examples: Array.from({ length: 6 }, () => '例') }),
      ]).ok,
    ).toBe(false);
    expect(
      normalizeSessionAttributeSchema([validDef({ maxChars: 0 })]).ok,
    ).toBe(false);
    expect(
      normalizeSessionAttributeSchema([validDef({ maxChars: 41 })]).ok,
    ).toBe(false);
  });

  it('未知字段被丢弃，默认 maxChars 为 40', () => {
    const parsed = normalizeSessionAttributeSchema([
      { ...validDef(), extra: 'x', maxChars: undefined },
    ]);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value[0].maxChars).toBe(40);
      expect('extra' in parsed.value[0]).toBe(false);
    }
  });

  it('默认值深拷贝，修改副本不影响共享常量', () => {
    const copy = cloneDefaultSessionAttributeSchema();
    copy[0].key = 'changed';
    copy[0].examples.push('x');
    expect(DEFAULT_SESSION_ATTRIBUTE_SCHEMA[0].key).not.toBe('changed');
    expect(DEFAULT_SESSION_ATTRIBUTE_SCHEMA[0].examples).not.toContain('x');
  });

  it('查询与排序辅助函数可用', () => {
    const schema = cloneDefaultSessionAttributeSchema();
    expect(getSessionAttributeDef(schema, 'budget')?.label).toBe('用户预算');
    expect(isSessionAttributeKey(schema, 'budget')).toBe(true);
    expect(isSessionAttributeKey(schema, 'nope')).toBe(false);
    const sorted = sortSessionAttributeDefs(schema);
    const categories = sorted.map((def) => def.category);
    expect(categories.indexOf('order')).toBeLessThan(
      categories.indexOf('wallet'),
    );
  });
});
