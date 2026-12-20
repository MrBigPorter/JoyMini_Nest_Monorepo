import { describe, expect, it } from 'vitest';
import type { EvalDataset } from '@/type/types';
import {
  DATASET_TEMPLATES,
  REQUIRED_FACTS_SCHEMA_NODE,
  buildCaseTemplate,
  buildCsvTemplate,
  buildExportFile,
  extractPublishFieldIssues,
  groupDatasets,
  isLegacyRequiredFactsCase,
  isRequiredFactsV2Case,
  normalizeDatasetSchema,
  parseImportText,
  validateCaseAgainstSchema,
  validateRequiredFactsContract,
} from '@/components/ai-ops/dataset-governance/dataset-governance-lib';

describe('dataset-governance-lib', () => {
  it('内置模板覆盖 RAG/意图/任务/多轮会话/空白且带中文字段标签', () => {
    expect(DATASET_TEMPLATES.map((t) => t.id)).toEqual([
      'rag',
      'intent',
      'task',
      'conversation',
      'blank',
    ]);
    for (const template of DATASET_TEMPLATES) {
      const schema = normalizeDatasetSchema(template.inputSchema);
      expect(Object.keys(schema.fields).length).toBeGreaterThan(0);
      expect(schema.fields.question?.title).toBeTruthy();
    }
  });

  it('兼容旧 fields 与递归 properties schema', () => {
    const legacy = normalizeDatasetSchema({
      fields: { question: { type: 'string', required: true } },
    });
    expect(legacy.fields.question.required).toBe(true);

    const recursive = normalizeDatasetSchema({
      type: 'object',
      required: ['question'],
      properties: {
        question: { type: 'string', title: '题干' },
        metadata: {
          type: 'object',
          properties: {
            domain: { type: 'string', title: '领域' },
            turns: {
              type: 'array',
              items: {
                type: 'object',
                properties: { text: { type: 'string' } },
              },
            },
          },
        },
      },
    });
    expect(recursive.fields.question.required).toBe(true);
    expect(recursive.fields.metadata.properties?.domain.title).toBe('领域');
    expect(recursive.fields.metadata.properties?.turns.items?.type).toBe(
      'object',
    );
  });

  it('递归校验返回字段路径与中文错误，嵌套数组/对象可定位', () => {
    const schema = normalizeDatasetSchema({
      type: 'object',
      required: ['question', 'metadata'],
      properties: {
        question: { type: 'string', title: '题干', maxLength: 5 },
        metadata: {
          type: 'object',
          title: '扩展信息',
          required: ['score'],
          properties: {
            score: { type: 'number', title: '分值' },
            tags: { type: 'string[]', title: '标签', maxItems: 2 },
            turns: {
              type: 'array',
              title: '轮次',
              items: {
                type: 'object',
                properties: { text: { type: 'string', title: '文本' } },
              },
            },
          },
        },
      },
    });
    const issues = validateCaseAgainstSchema(
      {
        question: '太长的题干啊',
        metadata: {
          score: '不是数字',
          tags: ['a', 'b', 'c'],
          turns: [{ text: 123 }],
        },
      },
      schema,
    );
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'question',
          fieldLabel: '题干',
          message: expect.stringContaining('超过上限'),
        }),
        expect.objectContaining({
          path: 'metadata.score',
          fieldLabel: '扩展信息.分值',
          message: '必须是数字',
        }),
        expect.objectContaining({
          path: 'metadata.tags',
          message: expect.stringContaining('超过上限'),
        }),
        expect.objectContaining({
          path: 'metadata.turns[0].text',
          fieldLabel: '扩展信息.轮次.文本',
          message: '必须是字符串',
        }),
      ]),
    );
  });

  it('数据集分组：系统集默认收起，支持搜索与分类筛选', () => {
    const list = [
      { id: '1', name: 'golden-kb', governance: { category: 'canonical' } },
      { id: '2', name: 'intent-holdout', governance: { category: 'frozen' } },
      { id: '3', name: 'old-ds', governance: { category: 'archived' } },
      { id: '4', name: 'e2e:abc', governance: { category: 'system' } },
      { id: '5', name: 'normal', governance: { category: 'active' } },
    ] as unknown as EvalDataset[];
    const groups = groupDatasets(list, { query: '', category: 'all' });
    const system = groups.find((g) => g.category === 'system');
    expect(system?.collapsedByDefault).toBe(true);
    expect(system?.items.map((item) => item.id)).toEqual(['4']);
    expect(groups.find((g) => g.category === 'canonical')?.items[0].id).toBe(
      '1',
    );
    expect(
      groupDatasets(list, { query: 'holdout', category: 'all' }).flatMap((g) =>
        g.items.map((item) => item.id),
      ),
    ).toEqual(['2']);
    expect(
      groupDatasets(list, { query: '', category: 'frozen' }).map(
        (g) => g.category,
      ),
    ).toEqual(['frozen']);
  });

  it('解析 JSON/JSONL/CSV 导入文本，CSV 复杂字段按 JSON 解码', () => {
    expect(
      parseImportText(
        JSON.stringify([{ externalKey: 'k1', question: '问', answer: '答' }]),
      ).rows,
    ).toEqual([{ externalKey: 'k1', question: '问', answer: '答' }]);

    expect(
      parseImportText(
        '{"externalKey":"k1","question":"问"}\n{"externalKey":"k2","question":"问2"}',
      ).rows.map((r) => r.externalKey),
    ).toEqual(['k1', 'k2']);

    const csv =
      'externalKey,question,answer,tags,expect,metadata\n' +
      'k1,"带逗号,的问题",回答,"[""a"",""b""]","{""mustMention"":[""要点""]}","{""domain"":""rag""}"\n';
    const parsed = parseImportText(csv, 'csv');
    expect(parsed.rows).toEqual([
      {
        externalKey: 'k1',
        question: '带逗号,的问题',
        answer: '回答',
        tags: ['a', 'b'],
        expect: { mustMention: ['要点'] },
        metadata: { domain: 'rag' },
      },
    ]);
    expect(parsed.errors).toEqual([]);
  });

  it('解析非法文本返回行号错误而非抛异常', () => {
    const parsed = parseImportText('{"question":"缺 answer"}\n不是 JSON');
    expect(parsed.rows.length).toBe(1);
    expect(parsed.errors).toEqual([
      expect.objectContaining({
        row: 2,
        message: expect.stringContaining('JSON'),
      }),
    ]);
  });

  it('模板与导出文件带中文说明与示例', () => {
    const template = DATASET_TEMPLATES[0];
    const csv = buildCsvTemplate(template.inputSchema);
    expect(csv).toContain('question');
    expect(csv).toContain('题干');
    expect(csv).toContain('退款多久能到账？');
    expect(csv).toContain('示例行');
    const jsonl = buildCaseTemplate(template.inputSchema);
    const parsed = JSON.parse(jsonl.split('\n')[0]);
    expect(parsed).toHaveProperty('question');
    expect(parsed.question).toBe('退款多久能到账？');
    expect(parsed.requiredFacts?.[0]).toMatchObject({
      factId: 'fact-refund-time',
      factText: '退款 1-3 个工作日内原路退回',
      essentiality: 'must_have',
      sourceRefs: [
        expect.objectContaining({
          documentVersionId: 'dv-demo',
          docKey: 'refund-policy',
          chunkId: 'chunk-refund-time',
          sectionPath: '退款政策 > 到账时间',
        }),
      ],
    });
    expect(template.inputSchema.properties?.requiredFacts?.type).toBe('array');
    const exported = buildExportFile(
      [{ externalKey: 'k1', question: '问', answer: '答' }],
      'jsonl',
    );
    expect(JSON.parse(exported.trim())).toMatchObject({
      externalKey: 'k1',
      question: '问',
    });
  });

  it('必答事实 schema 含 essentiality 枚举与四项精确来源字段说明', () => {
    const item = REQUIRED_FACTS_SCHEMA_NODE.items;
    expect(item?.additionalProperties).toBe(false);
    expect(item?.properties?.essentiality).toMatchObject({
      type: 'string',
      required: true,
      enum: ['must_have', 'supporting'],
    });
    expect(REQUIRED_FACTS_SCHEMA_NODE.description).toContain('must_have');
    expect(REQUIRED_FACTS_SCHEMA_NODE.description).toContain('精确来源');
    const refs = item?.properties?.sourceRefs;
    expect(refs?.description).toContain('documentVersionId');
    for (const field of [
      'documentVersionId',
      'docKey',
      'chunkId',
      'sectionPath',
    ]) {
      expect(refs?.items?.properties?.[field]?.title).toBeTruthy();
    }
    expect(refs?.items?.additionalProperties).toBe(false);
  });

  it('校验契约 v2：requires must_have、精确来源完整与 supporting 结构来源例外', () => {
    const schema = normalizeDatasetSchema({
      type: 'object',
      properties: { requiredFacts: REQUIRED_FACTS_SCHEMA_NODE },
    });
    const exact = {
      documentVersionId: 'dv-1',
      docKey: 'doc-1',
      chunkId: 'chunk-1',
      sectionPath: '退款政策 > 到账时间',
    };

    expect(
      validateRequiredFactsContract(
        [
          {
            factId: 'fact-1',
            factText: '退款 1-3 个工作日',
            essentiality: 'must_have',
            sourceRefs: [exact],
          },
          {
            factId: 'fact-2',
            factText: '补充说明',
            essentiality: 'supporting',
            sourceRefs: [{ docKey: 'doc-1' }],
          },
        ],
        schema,
      ),
    ).toEqual([]);

    const allSupporting = validateRequiredFactsContract(
      [
        {
          factId: 'fact-1',
          factText: '仅可选',
          essentiality: 'supporting',
          sourceRefs: [{ docKey: 'doc-1' }],
        },
      ],
      schema,
    );
    expect(allSupporting).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'requiredFacts',
          code: 'must_have_required',
        }),
      ]),
    );

    const docKeyOnlyMustHave = validateRequiredFactsContract(
      [
        {
          factId: 'fact-1',
          factText: '必答',
          essentiality: 'must_have',
          sourceRefs: [{ docKey: 'doc-1' }],
        },
      ],
      schema,
    );
    expect(docKeyOnlyMustHave).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'requiredFacts[0].sourceRefs',
          fieldLabel: '必答事实.来源引用',
          code: 'exact_source_required',
        }),
      ]),
    );

    const partialExact = validateRequiredFactsContract(
      [
        {
          factId: 'fact-1',
          factText: '必答',
          essentiality: 'must_have',
          sourceRefs: [{ docKey: 'doc-1', documentVersionId: 'dv-1' }],
        },
      ],
      schema,
    );
    expect(partialExact.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        'exact_source_incomplete',
        'exact_source_required',
      ]),
    );

    const supportingPartialExact = validateRequiredFactsContract(
      [
        {
          factId: 'fact-1',
          factText: '必答',
          essentiality: 'must_have',
          sourceRefs: [exact],
        },
        {
          factId: 'fact-2',
          factText: '可选',
          essentiality: 'supporting',
          sourceRefs: [{ docKey: 'doc-1', chunkId: 'chunk-1' }],
        },
      ],
      schema,
    );
    expect(supportingPartialExact).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'requiredFacts[1].sourceRefs[0]',
          code: 'exact_source_incomplete',
        }),
      ]),
    );
    expect(
      supportingPartialExact.some(
        (issue) => issue.code === 'exact_source_required',
      ),
    ).toBe(false);
  });

  it('识别 legacy_v1 与契约 v2，并从发布错误提取字段级 issues', () => {
    expect(isRequiredFactsV2Case([{ essentiality: 'must_have' }])).toBe(true);
    expect(isRequiredFactsV2Case([{ essentiality: 'supporting' }])).toBe(false);
    expect(isLegacyRequiredFactsCase([{ factId: 'fact-1' }])).toBe(true);
    expect(isLegacyRequiredFactsCase([{ essentiality: 'supporting' }])).toBe(
      true,
    );
    expect(isLegacyRequiredFactsCase([{ essentiality: 'must_have' }])).toBe(
      false,
    );

    expect(
      extractPublishFieldIssues({
        response: {
          data: {
            message: '发布校验失败',
            issues: [
              {
                caseId: 'case-1',
                factId: 'fact-1',
                field: 'requiredFacts[0].sourceRefs',
                path: 'requiredFacts[0].sourceRefs',
                code: 'exact_source_required',
                reason: '缺少精确来源',
              },
            ],
          },
        },
      }),
    ).toEqual([
      {
        caseId: 'case-1',
        factId: 'fact-1',
        field: 'requiredFacts[0].sourceRefs',
        path: 'requiredFacts[0].sourceRefs',
        code: 'exact_source_required',
        reason: '缺少精确来源',
      },
    ]);
    expect(extractPublishFieldIssues(new Error('plain'))).toEqual([]);
  });
});
