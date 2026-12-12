import {
  JudgeOutputError,
  normalizeScoreDefinition,
  parseScoreByOutputDefinition,
} from './eval-output-definition';

const booleanDef = { type: 'BOOLEAN' };
const numericDef = { type: 'NUMERIC', min: 0, max: 1 };
const categoricalDef = {
  type: 'CATEGORICAL',
  categories: ['good', 'bad', 'unknown'],
};

describe('normalizeScoreDefinition', () => {
  it('支持显式类型定义', () => {
    expect(normalizeScoreDefinition(booleanDef)).toEqual({ type: 'BOOLEAN' });
    expect(normalizeScoreDefinition(numericDef)).toEqual({
      type: 'NUMERIC',
      fieldName: undefined,
      min: 0,
      max: 1,
    });
    expect(normalizeScoreDefinition(categoricalDef)).toEqual({
      type: 'CATEGORICAL',
      fieldName: undefined,
      categories: ['good', 'bad', 'unknown'],
    });
  });

  it('内置 fields 定义按字段类型推断', () => {
    expect(
      normalizeScoreDefinition({
        fields: [
          { name: 'faithful', type: 'boolean' },
          { name: 'score', type: 'number', min: 0, max: 1 },
        ],
      }),
    ).toEqual({ type: 'BOOLEAN', fieldName: 'faithful' });

    expect(
      normalizeScoreDefinition({
        fields: [{ name: 'score', type: 'number', min: 0, max: 5 }],
      }),
    ).toEqual({ type: 'NUMERIC', fieldName: 'score', min: 0, max: 5 });
  });

  it('缺少可识别类型或分类枚举为空时拒绝', () => {
    expect(() => normalizeScoreDefinition(null)).toThrow();
    expect(() => normalizeScoreDefinition({ fields: [] })).toThrow();
    expect(() =>
      normalizeScoreDefinition({ type: 'CATEGORICAL', categories: [] }),
    ).toThrow();
  });
});

describe('parseScoreByOutputDefinition', () => {
  it('BOOLEAN 解析 JSON 字段与纯文本', () => {
    expect(
      parseScoreByOutputDefinition(booleanDef, '{"booleanValue":true}'),
    ).toMatchObject({ scoreType: 'BOOLEAN', booleanValue: true });

    expect(
      parseScoreByOutputDefinition(
        { type: 'BOOLEAN', field: 'faithful' },
        '```json\n{"faithful":false,"reason":"x"}\n```',
      ),
    ).toMatchObject({ booleanValue: false });

    expect(parseScoreByOutputDefinition(booleanDef, 'true')).toMatchObject({
      booleanValue: true,
    });
  });

  it('BOOLEAN 无法解析时抛 JudgeOutputError 并带原文', () => {
    expect(() =>
      parseScoreByOutputDefinition(booleanDef, 'not-a-verdict'),
    ).toThrow(JudgeOutputError);
    try {
      parseScoreByOutputDefinition(booleanDef, 'not-a-verdict');
    } catch (error) {
      expect((error as JudgeOutputError).rawOutput).toBe('not-a-verdict');
      expect((error as JudgeOutputError).kind).toBe('output_format');
    }
  });

  it('NUMERIC 越界时夹取并标记', () => {
    expect(parseScoreByOutputDefinition(numericDef, '{"value":1.5}')).toEqual({
      scoreType: 'NUMERIC',
      value: 1,
      booleanValue: null,
      category: null,
      clamped: true,
    });
    expect(parseScoreByOutputDefinition(numericDef, '{"score":0.4}')).toEqual({
      scoreType: 'NUMERIC',
      value: 0.4,
      booleanValue: null,
      category: null,
      clamped: false,
    });
  });

  it('NUMERIC 缺字段或非有限数时拒绝', () => {
    expect(() =>
      parseScoreByOutputDefinition(numericDef, '{"reason":"x"}'),
    ).toThrow(JudgeOutputError);
    expect(() =>
      parseScoreByOutputDefinition(numericDef, '{"value":"NaNx"}'),
    ).toThrow(JudgeOutputError);
  });

  it('CATEGORICAL 校验枚举', () => {
    expect(
      parseScoreByOutputDefinition(categoricalDef, '{"category":"good"}'),
    ).toEqual({
      scoreType: 'CATEGORICAL',
      value: null,
      booleanValue: null,
      category: 'good',
      clamped: false,
    });
  });

  it('CATEGORICAL 不在枚举内时拒绝并保留原文', () => {
    try {
      parseScoreByOutputDefinition(categoricalDef, '{"category":"great"}');
      throw new Error('should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(JudgeOutputError);
      expect((error as JudgeOutputError).rawOutput).toContain('great');
    }
  });
});
