import {
  cloneDefaultMemoryKeySchema,
  DEFAULT_MEMORY_KEY_SCHEMA,
  findMemoryKeyDef,
  gateMemoryKey,
  MAX_MEMORY_KEY_COUNT,
  normalizeMemoryKeySchema,
  type MemoryKeyDef,
} from './memory-key-schema';

function validDef(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'preference',
    key: 'nickname',
    label: '昵称',
    description: '用户希望被称呼的昵称。',
    examples: ['叫我小王'],
    core: false,
    enabled: true,
    ...overrides,
  };
}

describe('memory-key-schema', () => {
  it('默认清单为 5 个核心键且全部启用', () => {
    const schema = cloneDefaultMemoryKeySchema();
    expect(schema).toHaveLength(5);
    expect(schema.map((def) => `${def.kind}.${def.key}`)).toEqual([
      'preference.language',
      'preference.addressAs',
      'fact.city',
      'fact.kyc_verified',
      'fact.name',
    ]);
    expect(schema.every((def) => def.core && def.enabled)).toBe(true);
  });

  it('默认清单深拷贝，不被调用方修改污染', () => {
    const first = cloneDefaultMemoryKeySchema();
    first[0].examples.push('mutated');
    expect(DEFAULT_MEMORY_KEY_SCHEMA[0].examples).not.toContain('mutated');
  });

  it('接受合法 schema 并丢弃未知字段', () => {
    const result = normalizeMemoryKeySchema([validDef({ extra: 'ignored' })]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0]).toEqual({
      kind: 'preference',
      key: 'nickname',
      label: '昵称',
      description: '用户希望被称呼的昵称。',
      examples: ['叫我小王'],
      core: false,
      enabled: true,
    });
  });

  it('空数组合法（自由抽取）', () => {
    expect(normalizeMemoryKeySchema([])).toEqual({ ok: true, value: [] });
  });

  it('非数组拒绝', () => {
    expect(normalizeMemoryKeySchema('not-an-array').ok).toBe(false);
  });

  it('超过上限拒绝', () => {
    const schema = Array.from({ length: MAX_MEMORY_KEY_COUNT + 1 }, (_, i) =>
      validDef({ key: `key_${i}` }),
    );
    const result = normalizeMemoryKeySchema(schema);
    expect(result.ok).toBe(false);
  });

  it('重复 kind:key 拒绝，同 key 不同 kind 允许', () => {
    expect(
      normalizeMemoryKeySchema([
        validDef(),
        validDef({ description: '另一条' }),
      ]).ok,
    ).toBe(false);
    expect(
      normalizeMemoryKeySchema([validDef(), validDef({ kind: 'fact' })]).ok,
    ).toBe(true);
  });

  it('原型污染键拒绝', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      expect(normalizeMemoryKeySchema([validDef({ key })]).ok).toBe(false);
    }
  });

  it('业务事实键拒绝，kyc_verified 放行', () => {
    expect(
      normalizeMemoryKeySchema([validDef({ key: 'order_status' })]).ok,
    ).toBe(false);
    expect(
      normalizeMemoryKeySchema([
        validDef({ kind: 'fact', key: 'kyc_verified' }),
      ]).ok,
    ).toBe(true);
  });

  it('非法 key 字符拒绝', () => {
    expect(normalizeMemoryKeySchema([validDef({ key: '1nickname' })]).ok).toBe(
      false,
    );
    expect(normalizeMemoryKeySchema([validDef({ key: 'nick name' })]).ok).toBe(
      false,
    );
  });

  it('非法 kind 拒绝', () => {
    expect(normalizeMemoryKeySchema([validDef({ kind: 'summary' })]).ok).toBe(
      false,
    );
  });

  it('label / description / examples 边界校验', () => {
    expect(normalizeMemoryKeySchema([validDef({ label: '' })]).ok).toBe(false);
    expect(
      normalizeMemoryKeySchema([validDef({ description: 'x'.repeat(201) })]).ok,
    ).toBe(false);
    expect(
      normalizeMemoryKeySchema([
        validDef({ examples: ['a', 'b', 'c', 'd', 'e', 'f'] }),
      ]).ok,
    ).toBe(false);
    expect(normalizeMemoryKeySchema([validDef({ examples: [1] })]).ok).toBe(
      false,
    );
  });

  it('core 默认 false，enabled 默认 true', () => {
    const result = normalizeMemoryKeySchema([
      validDef({ core: undefined, enabled: undefined }),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0].core).toBe(false);
    expect(result.value[0].enabled).toBe(true);
  });

  it('findMemoryKeyDef 按 kind + key 查找', () => {
    const schema = cloneDefaultMemoryKeySchema();
    expect(findMemoryKeyDef(schema, 'fact', 'city')?.label).toBe('城市');
    expect(findMemoryKeyDef(schema, 'preference', 'city')).toBeUndefined();
  });

  describe('gateMemoryKey', () => {
    const schema = [
      validDef({ key: 'nickname' }),
      validDef({ key: 'disabled_key', enabled: false }),
      validDef({ kind: 'fact', key: 'only_fact' }),
      validDef({ key: 'both_kinds' }),
      validDef({ kind: 'fact', key: 'both_kinds' }),
    ] as MemoryKeyDef[];

    it('已登记且启用放行，不返回治理结果', () => {
      expect(gateMemoryKey('preference', 'nickname', schema, 'allow')).toEqual({
        keep: true,
        kind: 'preference',
      });
    });

    it('已登记但停用拒绝', () => {
      expect(
        gateMemoryKey('preference', 'disabled_key', schema, 'allow'),
      ).toEqual({
        keep: false,
        kind: 'preference',
        result: 'disabled',
      });
    });

    it('未知键 allow 策略放行并标注，drop 策略丢弃', () => {
      expect(gateMemoryKey('fact', 'unregistered', schema, 'allow')).toEqual({
        keep: true,
        kind: 'fact',
        result: 'allow_unknown',
      });
      expect(gateMemoryKey('fact', 'unregistered', schema, 'drop')).toEqual({
        keep: false,
        kind: 'fact',
        result: 'dropped_unknown',
      });
    });

    it('同 key 仅登记在另一 kind 时按 schema 纠正 kind', () => {
      expect(gateMemoryKey('preference', 'only_fact', schema, 'drop')).toEqual({
        keep: true,
        kind: 'fact',
        result: 'kind_corrected',
      });
    });

    it('同 key 在两个 kind 都登记时按模型给出的 kind 放行', () => {
      expect(gateMemoryKey('fact', 'both_kinds', schema, 'drop')).toEqual({
        keep: true,
        kind: 'fact',
      });
      expect(gateMemoryKey('preference', 'both_kinds', schema, 'drop')).toEqual(
        {
          keep: true,
          kind: 'preference',
        },
      );
    });

    it('空 schema 表示自由抽取，全部放行', () => {
      expect(gateMemoryKey('fact', 'anything', [], 'drop')).toEqual({
        keep: true,
        kind: 'fact',
      });
    });
  });
});
