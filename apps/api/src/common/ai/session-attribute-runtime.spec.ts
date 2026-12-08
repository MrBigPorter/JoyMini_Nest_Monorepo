import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';
import {
  getEffectiveSessionAttributeSchema,
  isSessionAttributeLlmEnabled,
  resetSessionAttributeRuntimeCache,
} from './session-attribute-runtime';

jest.mock('@api/admin/ai-config/ai-config.runtime', () => ({
  getAiConfig: jest.fn(),
}));

const getAiConfigMock = getAiConfig as jest.MockedFunction<typeof getAiConfig>;

function schemaFixture() {
  return [
    {
      key: 'budget',
      label: '用户预算',
      category: 'recommendation',
      valueType: 'number',
      description: '预算金额',
      examples: [],
      maxChars: 40,
    },
  ];
}

describe('session-attribute-runtime', () => {
  beforeEach(() => {
    resetSessionAttributeRuntimeCache();
    getAiConfigMock.mockReset();
  });

  it('读取合法 schema 并直接返回', () => {
    getAiConfigMock.mockReturnValue(schemaFixture());
    const schema = getEffectiveSessionAttributeSchema();
    expect(schema).toHaveLength(1);
    expect(schema[0].key).toBe('budget');
  });

  it('非法 schema 回落代码默认值并告警', () => {
    getAiConfigMock.mockReturnValue('not-an-array');
    const schema = getEffectiveSessionAttributeSchema();
    expect(schema.length).toBeGreaterThan(1);
    expect(schema.map((item) => item.key)).toContain('recipient');
  });

  it('同一对象引用命中缓存，不重复校验', () => {
    const raw = schemaFixture();
    getAiConfigMock.mockReturnValue(raw);
    const first = getEffectiveSessionAttributeSchema();
    const second = getEffectiveSessionAttributeSchema();
    expect(getAiConfigMock).toHaveBeenCalled();
    expect(second).toBe(first);
  });

  it('引用变化后重新解析', () => {
    getAiConfigMock.mockReturnValueOnce(schemaFixture());
    const first = getEffectiveSessionAttributeSchema();
    getAiConfigMock.mockReturnValueOnce([
      ...schemaFixture(),
      { ...schemaFixture()[0], key: 'recipient', valueType: 'text' },
    ]);
    const second = getEffectiveSessionAttributeSchema();
    expect(second).not.toBe(first);
    expect(second).toHaveLength(2);
  });

  it('模型开关默认开启，只有显式 false 才关闭', () => {
    getAiConfigMock.mockReturnValue(undefined);
    expect(isSessionAttributeLlmEnabled()).toBe(true);
    getAiConfigMock.mockReturnValue(true);
    expect(isSessionAttributeLlmEnabled()).toBe(true);
    getAiConfigMock.mockReturnValue(false);
    expect(isSessionAttributeLlmEnabled()).toBe(false);
  });
});
