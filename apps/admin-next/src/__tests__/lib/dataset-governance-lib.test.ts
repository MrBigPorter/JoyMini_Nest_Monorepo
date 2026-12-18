import { describe, expect, it } from 'vitest';
import type { EvalDataset } from '@/type/types';
import {
  DATASET_TEMPLATES,
  buildCaseTemplate,
  buildCsvTemplate,
  buildExportFile,
  groupDatasets,
  normalizeDatasetSchema,
  parseImportText,
  validateCaseAgainstSchema,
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
      sourceRefs: [expect.objectContaining({ documentVersionId: 'dv-demo' })],
    });
    expect(template.inputSchema.properties?.requiredFacts?.type).toBe(
      'array',
    );
    const exported = buildExportFile(
      [{ externalKey: 'k1', question: '问', answer: '答' }],
      'jsonl',
    );
    expect(JSON.parse(exported.trim())).toMatchObject({
      externalKey: 'k1',
      question: '问',
    });
  });
});
