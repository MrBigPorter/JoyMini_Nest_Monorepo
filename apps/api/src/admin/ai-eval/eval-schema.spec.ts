import {
  DEFAULT_EVAL_EXPECTED_OUTPUT_SCHEMA,
  DEFAULT_EVAL_INPUT_SCHEMA,
  generateImportExternalKey,
  generateManualExternalKey,
  normalizeEvalQuestionKey,
  resolveEvalExternalKey,
  validateEvalCase,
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

describe('递归 schema 与公共归一化契约', () => {
  it('接受根对象 schema 并归一化嵌套对象、数组与中文元信息', () => {
    const { schema, issues } = validateEvalSchema({
      type: 'object',
      properties: {
        question: {
          type: 'string',
          maxLength: 2000,
          title: '题干',
          description: '用户输入的问题',
          placeholder: '例如：如何申请退款',
          example: '如何申请退款',
        },
        metadata: {
          type: 'object',
          additionalProperties: true,
          properties: {
            domain: { type: 'string', enum: ['rag', 'task'] },
            turns: {
              type: 'array',
              minItems: 1,
              maxItems: 5,
              items: {
                type: 'object',
                properties: {
                  role: { type: 'string', required: true },
                  text: { type: 'string' },
                },
              },
            },
          },
          required: ['domain'],
        },
      },
      required: ['question'],
    });

    expect(issues).toEqual([]);
    expect(schema?.fields.question).toEqual({
      type: 'string',
      required: true,
      maxLength: 2000,
      title: '题干',
      description: '用户输入的问题',
      placeholder: '例如：如何申请退款',
      example: '如何申请退款',
    });
    expect(schema?.fields.metadata).toMatchObject({
      type: 'object',
      required: false,
      additionalProperties: true,
    });
    expect((schema?.fields.metadata as any).properties.domain).toMatchObject({
      type: 'string',
      required: true,
      enum: ['rag', 'task'],
    });
    expect((schema?.fields.metadata as any).properties.turns).toMatchObject({
      type: 'array',
      required: false,
      minItems: 1,
      maxItems: 5,
    });
  });

  it('拒绝非法嵌套 schema 并指出路径', () => {
    const { issues } = validateEvalSchema({
      type: 'object',
      properties: {
        metadata: {
          type: 'object',
          properties: {
            bad: { type: 'date' },
            arr: { type: 'array' },
          },
        },
      },
    });
    expect(issues.map((issue) => issue.field)).toEqual(
      expect.arrayContaining([
        'metadata.properties.bad',
        'metadata.properties.arr',
      ]),
    );
  });

  it('递归校验嵌套字段并返回路径与稳定错误码', () => {
    const { schema } = validateEvalSchema({
      type: 'object',
      properties: {
        question: { type: 'string', required: true },
        metadata: {
          type: 'object',
          properties: {
            domain: { type: 'string', enum: ['rag', 'task'], required: true },
            turns: {
              type: 'array',
              minItems: 1,
              maxItems: 2,
              items: {
                type: 'object',
                properties: {
                  role: { type: 'string', required: true },
                },
              },
            },
          },
        },
      },
    });

    const issues = validateEvalCase(
      {
        question: 'q',
        metadata: {
          domain: 'other',
          turns: [{}, { role: 'assistant' }, { role: 'user' }],
          extraKept: 'yes',
        } as any,
      },
      schema,
    );

    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'metadata.domain',
          code: 'enum',
          field: 'metadata.domain',
        }),
        expect.objectContaining({
          path: 'metadata.turns',
          code: 'max_items',
          field: 'metadata.turns',
        }),
      ]),
    );
    expect(issues.some((issue) => issue.path.includes('extraKept'))).toBe(
      false,
    );
  });

  it('校验 expect、expected、metadata 与 tags 信封字段', () => {
    const { schema } = validateEvalSchema({
      type: 'object',
      properties: {
        question: { type: 'string', required: true },
        tags: { type: 'string[]', maxItems: 2 },
        expect: {
          type: 'object',
          properties: {
            confirmAction: { type: 'boolean', required: true },
          },
        },
        expected: {
          type: 'object',
          additionalProperties: true,
          properties: { docIds: { type: 'string[]' } },
        },
        metadata: {
          type: 'object',
          properties: { lang: { type: 'string', required: true } },
        },
      },
    });

    const issues = validateEvalCase(
      {
        question: 'q',
        tags: ['a', 'b', 'c'],
        expect: {} as any,
        expected: { docIds: 'not-array' } as any,
        metadata: {} as any,
      },
      schema,
    );

    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'tags', code: 'max_items' }),
        expect.objectContaining({
          path: 'expect.confirmAction',
          code: 'required',
        }),
        expect.objectContaining({ path: 'expected.docIds', code: 'type' }),
        expect.objectContaining({ path: 'metadata.lang', code: 'required' }),
      ]),
    );
  });

  it('旧 {fields} 格式保持原归一化形状与错误投影', () => {
    const { schema, issues } = validateEvalSchema({
      fields: {
        question: { type: 'string', required: true, maxLength: 2000 },
        answer: { type: 'string' },
      },
    });
    expect(issues).toEqual([]);
    expect(schema).toEqual({
      fields: {
        question: { type: 'string', required: true, maxLength: 2000 },
        answer: { type: 'string', required: false },
      },
    });
    expect(
      validateEvalCaseInput({ question: '', answer: 'x' }, schema),
    ).toEqual([{ field: 'question', reason: '必填字段缺失' }]);
    expect(validateEvalCase({ question: '', answer: 'x' }, schema)).toEqual([
      expect.objectContaining({
        field: 'question',
        path: 'question',
        code: 'required',
        reason: '必填字段缺失',
      }),
    ]);
  });

  it('限制 schema 深度', () => {
    let node: any = { type: 'string' };
    for (let i = 0; i < 20; i++) {
      node = { type: 'object', properties: { child: node } };
    }
    const { issues } = validateEvalSchema(node);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0].field).toBeTruthy();
  });

  it('externalKey 生成稳定且区分手写与导入', () => {
    const manual = generateManualExternalKey();
    expect(manual).toMatch(/^manual:[0-9a-f-]{36}$/);
    expect(generateManualExternalKey()).not.toBe(manual);

    const first = generateImportExternalKey('  如何  Refund  ');
    const second = generateImportExternalKey('如何 refund');
    expect(first).toMatch(/^auto:[0-9a-f]{16}$/);
    expect(first).toBe(second);
    expect(normalizeEvalQuestionKey('  Ａ  B ')).toBe('a b');

    expect(resolveEvalExternalKey('  knowledge:1 ', 'q', 'import')).toBe(
      'knowledge:1',
    );
    expect(resolveEvalExternalKey(undefined, 'q', 'import')).toBe(
      generateImportExternalKey('q'),
    );
    expect(resolveEvalExternalKey('', 'q', 'manual')).toMatch(/^manual:/);
  });
});
