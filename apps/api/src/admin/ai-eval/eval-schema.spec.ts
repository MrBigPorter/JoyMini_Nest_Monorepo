import {
  DEFAULT_EVAL_EXPECTED_OUTPUT_SCHEMA,
  DEFAULT_EVAL_INPUT_SCHEMA,
  validateEvalCaseInput,
  validateEvalSchema,
} from './eval-schema';

describe('validateEvalSchema', () => {
  it('接受合法 schema 并归一化默认值', () => {
    const { schema, issues } = validateEvalSchema({
      fields: {
        question: { type: 'string', required: true, maxLength: 2000 },
        answer: { type: 'string' },
        citedDocIds: { type: 'string[]' },
      },
    });

    expect(issues).toEqual([]);
    expect(schema).toEqual({
      fields: {
        question: { type: 'string', required: true, maxLength: 2000 },
        answer: { type: 'string', required: false },
        citedDocIds: { type: 'string[]', required: false },
      },
    });
  });

  it('拒绝非对象、空字段、未知类型与非法 maxLength/enum', () => {
    expect(validateEvalSchema(null).issues[0].field).toBe('$');
    expect(validateEvalSchema({ fields: {} }).issues[0].field).toBe('fields');
    expect(
      validateEvalSchema({ fields: { q: { type: 'date' } } }).issues[0].field,
    ).toBe('q');
    expect(
      validateEvalSchema({ fields: { q: { type: 'string', maxLength: 0 } } })
        .issues[0].field,
    ).toBe('q');
    expect(
      validateEvalSchema({ fields: { q: { type: 'string', enum: [] } } })
        .issues[0].field,
    ).toBe('q');
  });
});

describe('validateEvalCaseInput', () => {
  it('默认输入 schema 要求 question/answer 且限制长度', () => {
    expect(
      validateEvalCaseInput(
        { question: '怎么退款', answer: '订单页申请' },
        DEFAULT_EVAL_INPUT_SCHEMA,
      ),
    ).toEqual([]);

    expect(
      validateEvalCaseInput(
        { question: '', answer: 'x' },
        DEFAULT_EVAL_INPUT_SCHEMA,
      ),
    ).toEqual([{ field: 'question', reason: '必填字段缺失' }]);
    expect(
      validateEvalCaseInput({ question: 'q', answer: 'a'.repeat(8001) }).map(
        (issue) => issue.field,
      ),
    ).toEqual(['answer']);
  });

  it('expectedAnswer 超长与类型不符按字段返回', () => {
    expect(
      validateEvalCaseInput({
        question: 'q',
        answer: 'a',
        expectedAnswer: 'e'.repeat(4001),
      }),
    ).toEqual([{ field: 'expectedAnswer', reason: '长度 4001 超过上限 4000' }]);
    expect(
      validateEvalCaseInput({
        question: 'q',
        answer: 'a',
        expectedAnswer: 123 as unknown as string,
      }),
    ).toEqual([{ field: 'expectedAnswer', reason: '必须是字符串' }]);
  });

  it('自定义 schema 的枚举与数组类型生效', () => {
    const schema = {
      fields: {
        question: { type: 'string' as const, required: true },
        kind: { type: 'string' as const, enum: ['faq', 'task'] },
        citedDocIds: { type: 'string[]' as const },
      },
    };

    expect(
      validateEvalCaseInput(
        { question: 'q', ...({ kind: 'faq', citedDocIds: ['d1'] } as any) },
        schema,
      ),
    ).toEqual([]);
    expect(
      validateEvalCaseInput(
        { question: 'q', ...({ kind: 'other', citedDocIds: 'd1' } as any) },
        schema,
      ),
    ).toEqual([
      { field: 'kind', reason: '必须是 faq|task 之一' },
      { field: 'citedDocIds', reason: '必须是字符串数组' },
    ]);
  });

  it('默认期望输出 schema 声明 answer 与 citedDocIds', () => {
    expect(Object.keys(DEFAULT_EVAL_EXPECTED_OUTPUT_SCHEMA.fields)).toEqual([
      'answer',
      'citedDocIds',
    ]);
  });
});
