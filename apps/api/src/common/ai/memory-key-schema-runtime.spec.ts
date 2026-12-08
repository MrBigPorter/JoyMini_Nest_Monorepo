import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';
import {
  getCoreMemoryKeyPairs,
  getEffectiveMemoryKeySchema,
  getUnknownKeyPolicy,
  isMemoryKeyEnabled,
  resetMemoryKeyRuntimeCache,
} from './memory-key-schema-runtime';

jest.mock('@api/admin/ai-config/ai-config.runtime', () => ({
  getAiConfig: jest.fn(),
}));

const getAiConfigMock = getAiConfig as jest.MockedFunction<typeof getAiConfig>;

function schemaFixture() {
  return [
    {
      kind: 'preference',
      key: 'nickname',
      label: '昵称',
      description: '用户希望被称呼的昵称。',
      examples: [],
      core: true,
      enabled: true,
    },
  ];
}

describe('memory-key-schema-runtime', () => {
  beforeEach(() => {
    resetMemoryKeyRuntimeCache();
    getAiConfigMock.mockReset();
  });

  it('读取合法 schema 并直接返回', () => {
    getAiConfigMock.mockReturnValue(schemaFixture());
    const schema = getEffectiveMemoryKeySchema();
    expect(schema).toHaveLength(1);
    expect(schema[0].key).toBe('nickname');
  });

  it('非法 schema 回落代码默认值', () => {
    getAiConfigMock.mockReturnValue('not-an-array');
    const schema = getEffectiveMemoryKeySchema();
    expect(schema).toHaveLength(5);
    expect(schema.map((item) => item.key)).toContain('addressAs');
  });

  it('同一对象引用命中缓存，不重复校验', () => {
    const raw = schemaFixture();
    getAiConfigMock.mockReturnValue(raw);
    const first = getEffectiveMemoryKeySchema();
    const second = getEffectiveMemoryKeySchema();
    expect(getAiConfigMock).toHaveBeenCalled();
    expect(second).toBe(first);
  });

  it('引用变化后重新解析', () => {
    getAiConfigMock.mockReturnValueOnce(schemaFixture());
    const first = getEffectiveMemoryKeySchema();
    getAiConfigMock.mockReturnValueOnce([
      ...schemaFixture(),
      { ...schemaFixture()[0], key: 'nickname2', core: false },
    ]);
    const second = getEffectiveMemoryKeySchema();
    expect(second).not.toBe(first);
    expect(second).toHaveLength(2);
  });

  it('核心键只取 core=true 且未停用的键', () => {
    getAiConfigMock.mockReturnValue([
      { ...schemaFixture()[0], key: 'core_on' },
      { ...schemaFixture()[0], key: 'core_off', enabled: false },
      { ...schemaFixture()[0], key: 'non_core', core: false },
    ]);
    expect(getCoreMemoryKeyPairs()).toEqual([
      { kind: 'preference', key: 'core_on' },
    ]);
  });

  it('未知键策略默认 allow，只有显式 drop 才收紧', () => {
    getAiConfigMock.mockReturnValue(undefined);
    expect(getUnknownKeyPolicy()).toBe('allow');
    getAiConfigMock.mockReturnValue('allow');
    expect(getUnknownKeyPolicy()).toBe('allow');
    getAiConfigMock.mockReturnValue('drop');
    expect(getUnknownKeyPolicy()).toBe('drop');
  });

  it('isMemoryKeyEnabled：停用返回 false，未登记返回 true', () => {
    getAiConfigMock.mockReturnValue([
      { ...schemaFixture()[0], key: 'enabled_key' },
      { ...schemaFixture()[0], key: 'disabled_key', enabled: false },
    ]);
    expect(isMemoryKeyEnabled('preference', 'enabled_key')).toBe(true);
    expect(isMemoryKeyEnabled('preference', 'disabled_key')).toBe(false);
    expect(isMemoryKeyEnabled('preference', 'unregistered')).toBe(true);
  });

  it('空 schema 表示自由抽取，所有键视为可用', () => {
    getAiConfigMock.mockReturnValue([]);
    expect(isMemoryKeyEnabled('preference', 'anything')).toBe(true);
    expect(getCoreMemoryKeyPairs()).toEqual([]);
  });
});
