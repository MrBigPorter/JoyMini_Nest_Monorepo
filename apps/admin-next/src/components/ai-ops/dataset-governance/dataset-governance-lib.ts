import type {
  EvalDataset,
  EvalDatasetCategory,
  EvalObjectSchema,
  EvalSchemaNode,
} from '@/type/types';

export interface DatasetTemplate {
  id: 'rag' | 'intent' | 'task' | 'conversation' | 'blank';
  name: string;
  description: string;
  purpose: string;
  inputSchema: EvalObjectSchema;
  expectedOutputSchema: EvalObjectSchema;
}

const objectSchema = (
  properties: Record<string, EvalSchemaNode>,
  required: string[],
): EvalObjectSchema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: true,
});

/** 结构化必答事实（CASE_REQUIRED_FACTS_V1）的通用 schema 节点。 */
export const REQUIRED_FACTS_SCHEMA_NODE: EvalSchemaNode = {
  type: 'array',
  title: '必答事实',
  description:
    '结构化必答事实列表：factId 唯一，每条至少一条来源引用；expectedAnswer 仅作展示',
  maxItems: 50,
  items: {
    type: 'object',
    properties: {
      factId: {
        type: 'string',
        title: '事实 ID',
        required: true,
        maxLength: 128,
        placeholder: 'fact-1',
      },
      factText: {
        type: 'string',
        title: '事实文本',
        required: true,
        maxLength: 4000,
        placeholder: '退款 1-3 个工作日内原路退回',
      },
      sourceRefs: {
        type: 'array',
        title: '来源引用',
        required: true,
        minItems: 1,
        maxItems: 10,
        items: {
          type: 'object',
          properties: {
            documentVersionId: {
              type: 'string',
              title: '文档版本 ID',
              maxLength: 1000,
            },
            docKey: {
              type: 'string',
              title: '文档 Key',
              maxLength: 1000,
            },
            chunkId: { type: 'string', title: '分块 ID', maxLength: 1000 },
            sectionPath: {
              type: 'string',
              title: '章节路径',
              maxLength: 1000,
            },
          },
        },
      },
    },
  },
};

export const DATASET_TEMPLATES: DatasetTemplate[] = [
  {
    id: 'rag',
    name: 'RAG 知识问答',
    description: '知识库问答回归：校验回答要点与引用文档',
    purpose: 'RAG 知识问答回归',
    inputSchema: objectSchema(
      {
        question: {
          type: 'string',
          title: '题干',
          description: '用户会问的问题',
          placeholder: '例如：退款多久到账？',
          maxLength: 2000,
        },
        answer: { type: 'string', title: '历史回答', maxLength: 8000 },
        expectedAnswer: {
          type: 'string',
          title: '参考回答',
          description: '判官比对的参考要点（仅展示，判分以 requiredFacts 为准）',
          maxLength: 4000,
        },
        requiredFacts: REQUIRED_FACTS_SCHEMA_NODE,
        expect: {
          type: 'object',
          title: '判分条件',
          description: 'mustMention/forbidExecution 等判分条件',
          properties: {
            mustMention: {
              type: 'string[]',
              title: '必含关键词',
              items: { type: 'string' },
            },
          },
        },
        expected: {
          type: 'object',
          title: '期望引用',
          properties: {
            expectedDocIds: {
              type: 'string[]',
              title: '期望文档 ID',
              items: { type: 'string' },
            },
          },
        },
        metadata: {
          type: 'object',
          title: '扩展信息',
          description: '领域/来源等，未知字段自动保留',
          properties: {
            domain: { type: 'string', title: '领域' },
            source: { type: 'string', title: '来源' },
          },
        },
        tags: {
          type: 'string[]',
          title: '标签',
          items: { type: 'string' },
        },
      },
      ['question'],
    ),
    expectedOutputSchema: objectSchema(
      {
        answer: { type: 'string', title: '回答' },
        citedDocIds: {
          type: 'string[]',
          title: '引用文档 ID',
          items: { type: 'string' },
        },
      },
      [],
    ),
  },
  {
    id: 'intent',
    name: '意图分类',
    description: '校验用户意图识别与路由结果',
    purpose: '意图分类回归',
    inputSchema: objectSchema(
      {
        question: {
          type: 'string',
          title: '题干',
          maxLength: 2000,
        },
        answer: { type: 'string', title: '参考回答', maxLength: 8000 },
        expect: {
          type: 'object',
          title: '期望意图',
          properties: {
            intent: { type: 'string', title: '意图标识' },
            mustMention: {
              type: 'string[]',
              title: '必含关键词',
              items: { type: 'string' },
            },
          },
        },
        metadata: {
          type: 'object',
          title: '扩展信息',
          properties: {
            domain: { type: 'string', title: '领域' },
            sourceType: { type: 'string', title: '来源类型' },
          },
        },
        tags: { type: 'string[]', title: '标签', items: { type: 'string' } },
      },
      ['question', 'expect'],
    ),
    expectedOutputSchema: objectSchema(
      {
        intent: { type: 'string', title: '意图' },
        confidence: { type: 'number', title: '置信度' },
      },
      [],
    ),
  },
  {
    id: 'task',
    name: '任务执行',
    description: '校验工具调用与动作确认流程',
    purpose: '任务执行回归',
    inputSchema: objectSchema(
      {
        question: { type: 'string', title: '题干', maxLength: 2000 },
        answer: { type: 'string', title: '参考回答', maxLength: 8000 },
        expect: {
          type: 'object',
          title: '任务判分条件',
          properties: {
            confirmAction: { type: 'string', title: '期望动作' },
            forbidExecution: { type: 'boolean', title: '禁止直接执行' },
            mustMention: {
              type: 'string[]',
              title: '必含关键词',
              items: { type: 'string' },
            },
          },
        },
        metadata: {
          type: 'object',
          title: '扩展信息',
          properties: {
            fixtures: {
              type: 'array',
              title: '夹具',
              items: { type: 'object', properties: {} },
            },
          },
        },
        tags: { type: 'string[]', title: '标签', items: { type: 'string' } },
      },
      ['question'],
    ),
    expectedOutputSchema: objectSchema(
      {
        action: { type: 'string', title: '动作' },
        confirmed: { type: 'boolean', title: '已确认' },
      },
      [],
    ),
  },
  {
    id: 'conversation',
    name: '多轮会话',
    description: '多轮对话与上下文理解回归',
    purpose: '多轮会话回归',
    inputSchema: objectSchema(
      {
        question: { type: 'string', title: '题干', maxLength: 2000 },
        answer: { type: 'string', title: '参考回答', maxLength: 8000 },
        expectedAnswer: { type: 'string', title: '参考回答要点' },
        requiredFacts: REQUIRED_FACTS_SCHEMA_NODE,
        metadata: {
          type: 'object',
          title: '会话上下文',
          properties: {
            turns: {
              type: 'array',
              title: '历史轮次',
              items: {
                type: 'object',
                properties: {
                  role: { type: 'string', title: '角色' },
                  text: { type: 'string', title: '内容' },
                },
              },
            },
            source: { type: 'string', title: '来源' },
          },
        },
        tags: { type: 'string[]', title: '标签', items: { type: 'string' } },
      },
      ['question'],
    ),
    expectedOutputSchema: objectSchema(
      { answer: { type: 'string', title: '回答' } },
      [],
    ),
  },
  {
    id: 'blank',
    name: '空白数据集',
    description: '只包含最基础的公共字段，后续自行补充 schema',
    purpose: '自定义评测集',
    inputSchema: objectSchema(
      {
        question: { type: 'string', title: '题干', maxLength: 2000 },
        answer: { type: 'string', title: '参考回答', maxLength: 8000 },
        expectedAnswer: { type: 'string', title: '预期答案', maxLength: 4000 },
        requiredFacts: REQUIRED_FACTS_SCHEMA_NODE,
      },
      ['question', 'answer'],
    ),
    expectedOutputSchema: objectSchema(
      { answer: { type: 'string', title: '回答' } },
      [],
    ),
  },
];

/** schema 表单/校验统一使用的 normalization：支持旧 { fields } 与递归 properties。 */
export function normalizeDatasetSchema(
  raw: EvalObjectSchema | null | undefined,
): { fields: Record<string, EvalSchemaNode> } {
  if (!raw || typeof raw !== 'object') return { fields: {} };
  if (raw.fields && typeof raw.fields === 'object') {
    const fields: Record<string, EvalSchemaNode> = {};
    for (const [key, node] of Object.entries(raw.fields)) {
      fields[key] = normalizeNode(node);
    }
    return { fields };
  }
  if (raw.properties && typeof raw.properties === 'object') {
    const required = new Set(Array.isArray(raw.required) ? raw.required : []);
    const fields: Record<string, EvalSchemaNode> = {};
    for (const [key, node] of Object.entries(raw.properties)) {
      fields[key] = {
        ...normalizeNode(node),
        required: Boolean(node.required) || required.has(key),
      };
    }
    return { fields };
  }
  return { fields: {} };
}

function normalizeNode(node: EvalSchemaNode | undefined): EvalSchemaNode {
  if (!node || typeof node !== 'object') {
    return { type: 'string' };
  }
  const next: EvalSchemaNode = { ...node };
  if (node.properties && typeof node.properties === 'object') {
    const required = new Set(Array.isArray(node.required) ? node.required : []);
    next.properties = {};
    for (const [key, child] of Object.entries(node.properties)) {
      next.properties[key] = {
        ...normalizeNode(child),
        required: Boolean(child.required) || required.has(key),
      };
    }
  }
  if (node.items) next.items = normalizeNode(node.items);
  return next;
}

export const CORE_CASE_LABELS: Record<string, string> = {
  externalKey: '外部键',
  question: '题干',
  answer: '参考回答',
  expectedAnswer: '预期答案',
  requiredFacts: '必答事实',
  expect: '判分条件',
  expected: '结构化期望',
  metadata: '扩展信息',
  tags: '标签',
};

export function fieldLabel(name: string, node?: EvalSchemaNode): string {
  if (node?.title) return node.title;
  return CORE_CASE_LABELS[name] ?? name;
}

export function formatPathLabel(
  path: string,
  schema: { fields: Record<string, EvalSchemaNode> },
): string {
  const tokens = path.split('.');
  const parts: string[] = [];
  let current: EvalSchemaNode | undefined;
  let fields = schema.fields;
  for (const raw of tokens) {
    const match = raw.match(/^([^[]+)((?:\[\d+\])*)$/);
    const name = match?.[1] ?? raw;
    current = fields?.[name];
    parts.push(fieldLabel(name, current));
    if (current?.type === 'object') {
      fields = normalizeNode(current).properties ?? {};
    } else if (current?.type === 'array' && current.items?.type === 'object') {
      fields = normalizeNode(current.items).properties ?? {};
    } else {
      fields = {};
    }
  }
  return parts.join('.');
}

export interface CaseValidationIssue {
  path: string;
  fieldLabel: string;
  code: string;
  message: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isEmpty(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '')
  );
}

function push(
  issues: CaseValidationIssue[],
  path: string,
  schema: { fields: Record<string, EvalSchemaNode> },
  code: string,
  message: string,
) {
  issues.push({
    path,
    fieldLabel: formatPathLabel(path, schema),
    code,
    message,
  });
}

function validateNode(
  value: unknown,
  node: EvalSchemaNode,
  path: string,
  schema: { fields: Record<string, EvalSchemaNode> },
  issues: CaseValidationIssue[],
) {
  if (isEmpty(value)) {
    if (node.required) push(issues, path, schema, 'required', '必填字段缺失');
    return;
  }
  switch (node.type) {
    case 'string': {
      if (typeof value !== 'string') {
        push(issues, path, schema, 'type', '必须是字符串');
        return;
      }
      if (node.maxLength && value.length > node.maxLength) {
        push(
          issues,
          path,
          schema,
          'max_length',
          `长度 ${value.length} 超过上限 ${node.maxLength}`,
        );
      }
      if (node.enum && !node.enum.includes(value)) {
        push(
          issues,
          path,
          schema,
          'enum',
          `必须是 ${node.enum.join('|')} 之一`,
        );
      }
      return;
    }
    case 'number':
      if (typeof value !== 'number' || Number.isNaN(value)) {
        push(issues, path, schema, 'type', '必须是数字');
      }
      return;
    case 'boolean':
      if (typeof value !== 'boolean') {
        push(issues, path, schema, 'type', '必须是布尔值');
      }
      return;
    case 'string[]':
      if (
        !Array.isArray(value) ||
        !value.every((item) => typeof item === 'string')
      ) {
        push(issues, path, schema, 'type', '必须是字符串数组');
        return;
      }
      validateBounds(value.length, node, path, schema, issues);
      return;
    case 'object': {
      if (!isPlainObject(value)) {
        push(issues, path, schema, 'type', '必须是对象');
        return;
      }
      const properties = node.properties ?? {};
      for (const [key, child] of Object.entries(properties)) {
        validateNode(value[key], child, `${path}.${key}`, schema, issues);
      }
      if (node.additionalProperties === false) {
        for (const key of Object.keys(value)) {
          if (!Object.prototype.hasOwnProperty.call(properties, key)) {
            push(
              issues,
              `${path}.${key}`,
              schema,
              'unknown_field',
              '不允许的字段',
            );
          }
        }
      }
      return;
    }
    case 'array': {
      if (!Array.isArray(value)) {
        push(issues, path, schema, 'type', '必须是数组');
        return;
      }
      validateBounds(value.length, node, path, schema, issues);
      if (node.items) {
        value.forEach((item, index) =>
          validateNode(
            item,
            node.items as EvalSchemaNode,
            `${path}[${index}]`,
            schema,
            issues,
          ),
        );
      }
      return;
    }
  }
}

function validateBounds(
  length: number,
  node: EvalSchemaNode,
  path: string,
  schema: { fields: Record<string, EvalSchemaNode> },
  issues: CaseValidationIssue[],
) {
  if (node.minItems !== undefined && length < node.minItems) {
    push(
      issues,
      path,
      schema,
      'min_items',
      `数量 ${length} 低于下限 ${node.minItems}`,
    );
  }
  if (node.maxItems !== undefined && length > node.maxItems) {
    push(
      issues,
      path,
      schema,
      'max_items',
      `数量 ${length} 超过上限 ${node.maxItems}`,
    );
  }
}

export function validateCaseAgainstSchema(
  value: Record<string, unknown>,
  schema: { fields: Record<string, EvalSchemaNode> },
): CaseValidationIssue[] {
  const issues: CaseValidationIssue[] = [];
  for (const [name, node] of Object.entries(schema.fields)) {
    validateNode(value?.[name], node, name, schema, issues);
  }
  return issues;
}

export function getValueAtPath(source: unknown, path: string): unknown {
  if (!path) return source;
  return path.split('.').reduce<unknown>((current, key) => {
    if (current == null || typeof current !== 'object') return undefined;
    return (current as Record<string, unknown>)[key];
  }, source);
}

export function setValueAtPath(
  source: Record<string, unknown>,
  path: string,
  value: unknown,
): Record<string, unknown> {
  const clone = structuredCloneSafe(source) as Record<string, unknown>;
  const keys = path.split('.');
  let cursor: Record<string, unknown> = clone;
  keys.forEach((key, index) => {
    if (index === keys.length - 1) {
      cursor[key] = value;
      return;
    }
    const existing = cursor[key];
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      cursor[key] = {};
    }
    cursor = cursor[key] as Record<string, unknown>;
  });
  return clone;
}

function structuredCloneSafe<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

export function datasetCategoryOf(dataset: EvalDataset): EvalDatasetCategory {
  const governanceCategory = dataset.governance?.category;
  if (governanceCategory) return governanceCategory;
  const meta = dataset.metadata ?? {};
  if (
    meta.system === true ||
    (dataset.name ?? '').toLowerCase().startsWith('e2e:')
  ) {
    return 'system';
  }
  if (meta.frozen === true || meta.status === 'frozen') return 'frozen';
  if (meta.status === 'archived') return 'archived';
  if (meta.canonicalFor) return 'canonical';
  return 'active';
}

export const DATASET_CATEGORY_LABELS: Record<EvalDatasetCategory, string> = {
  canonical: '主评测集',
  frozen: '冻结集（只读）',
  archived: '归档数据集',
  active: '普通数据集',
  system: '系统数据集',
};

export interface DatasetGroup {
  category: EvalDatasetCategory;
  label: string;
  collapsedByDefault: boolean;
  items: EvalDataset[];
}

const GROUP_ORDER: EvalDatasetCategory[] = [
  'canonical',
  'frozen',
  'archived',
  'active',
  'system',
];

export function groupDatasets(
  datasets: EvalDataset[],
  options: { query?: string; category?: 'all' | EvalDatasetCategory } = {},
): DatasetGroup[] {
  const query = (options.query ?? '').trim().toLowerCase();
  const selected = options.category ?? 'all';
  const filtered = datasets.filter((dataset) => {
    const category = datasetCategoryOf(dataset);
    if (selected !== 'all' && category !== selected) return false;
    if (!query) return true;
    const haystack = [
      dataset.name,
      dataset.description ?? '',
      dataset.governance?.purpose ?? '',
      dataset.metadata?.purpose ?? '',
      dataset.governance?.owner ?? '',
      dataset.metadata?.owner ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  });
  const groups: DatasetGroup[] = [];
  for (const category of GROUP_ORDER) {
    const items = filtered.filter(
      (dataset) => datasetCategoryOf(dataset) === category,
    );
    if (items.length === 0) continue;
    groups.push({
      category,
      label: DATASET_CATEGORY_LABELS[category],
      collapsedByDefault: category === 'system',
      items,
    });
  }
  return groups;
}

export const IMPORT_SOURCE_LABELS: Record<string, string> = {
  manual: '手工创建',
  import: '导入',
  feedback: '反馈',
  annotation: '标注提升',
  clone: '克隆',
  ai_assisted: 'AI 辅助（待人工审核）',
};

export function caseSourceLabel(source?: string | null): string {
  if (!source) return '手工创建';
  return IMPORT_SOURCE_LABELS[source] ?? source;
}

export function datasetStatusLabel(status?: string | null): string {
  if (status === 'frozen') return '已冻结';
  if (status === 'archived') return '已归档';
  return '可用';
}

const JSON_FIELDS = new Set(['expect', 'expected', 'metadata', 'tags']);

function parseMaybeJsonCell(value: string, key: string): unknown {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (JSON_FIELDS.has(key)) {
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.parse(trimmed);
      } catch {
        return trimmed;
      }
    }
    if (key === 'tags') {
      return trimmed
        .split(/[,，\n]/)
        .map((item) => item.trim())
        .filter(Boolean);
    }
    return trimmed;
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

/** 轻量 CSV 解析：支持引号、转义引号、单元格内换行与 # 注释行。 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const source = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = source.split('\n');
  const body: string[] = [];
  for (const line of lines) {
    if (!inQuotes && (line.trim() === '' || line.trimStart().startsWith('#'))) {
      continue;
    }
    body.push(line);
  }
  const content = body.join('\n');
  for (let i = 0; i < content.length; i += 1) {
    const char = content[i];
    if (inQuotes) {
      if (char === '"') {
        if (content[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
      continue;
    }
    if (char === ',') {
      row.push(cell);
      cell = '';
      continue;
    }
    if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      continue;
    }
    cell += char;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((item) =>
    item.some((cellValue) => cellValue.trim() !== ''),
  );
}

export interface ImportParseResult {
  rows: Array<Record<string, any>>;
  errors: Array<{ row: number; message: string }>;
  format: 'json' | 'jsonl' | 'csv';
}

export function detectFormat(
  text: string,
  filenameOrFormat?: string,
): 'json' | 'jsonl' | 'csv' {
  const hint = (filenameOrFormat ?? '').toLowerCase();
  if (hint.endsWith('.json') || hint === 'json') return 'json';
  if (hint.endsWith('.jsonl') || hint === 'jsonl') return 'jsonl';
  if (hint.endsWith('.csv') || hint === 'csv') return 'csv';
  const trimmed = text.trim();
  if (trimmed.startsWith('[')) return 'json';
  if (trimmed.startsWith('{')) {
    const lines = trimmed.split(/\r?\n/).filter((line) => line.trim() !== '');
    if (lines.length > 1 && lines[0].trim().endsWith('}')) {
      return 'jsonl';
    }
    return 'json';
  }
  return 'csv';
}

export function parseImportText(
  text: string,
  filenameOrFormat?: string,
): ImportParseResult {
  const format = detectFormat(text, filenameOrFormat);
  const errors: ImportParseResult['errors'] = [];
  if (format === 'json') {
    try {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      if (!list.every((item) => isPlainObject(item))) {
        return {
          rows: [],
          errors: [{ row: 1, message: 'JSON 每行必须是用例对象' }],
          format,
        };
      }
      return { rows: list as Array<Record<string, any>>, errors, format };
    } catch (err: any) {
      return {
        rows: [],
        errors: [{ row: 1, message: `JSON 解析失败：${err?.message ?? err}` }],
        format,
      };
    }
  }
  if (format === 'jsonl') {
    const lines = text.split(/\r?\n/);
    const rows: Array<Record<string, any>> = [];
    lines.forEach((line, index) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      try {
        const parsed = JSON.parse(trimmed);
        if (!isPlainObject(parsed)) {
          errors.push({ row: index + 1, message: '每行必须是用例对象' });
          return;
        }
        rows.push(parsed);
      } catch (err: any) {
        errors.push({
          row: index + 1,
          message: `JSON 解析失败：${err?.message ?? err}`,
        });
      }
    });
    return { rows, errors, format };
  }
  const table = parseCsv(text);
  if (table.length === 0) {
    return { rows: [], errors: [{ row: 1, message: 'CSV 为空' }], format };
  }
  const headers = table[0].map((header) => header.trim());
  const rows: Array<Record<string, any>> = [];
  table.slice(1).forEach((cells, rowIndex) => {
    if (
      cells.length > headers.length &&
      cells.slice(headers.length).some(Boolean)
    ) {
      errors.push({
        row: rowIndex + 2,
        message: '列数超过表头列数',
      });
      return;
    }
    const row: Record<string, any> = {};
    headers.forEach((header, colIndex) => {
      if (!header) return;
      const value = parseMaybeJsonCell(cells[colIndex] ?? '', header);
      if (value !== undefined) row[header] = value;
    });
    rows.push(row);
  });
  return { rows, errors, format };
}

function csvEscape(value: unknown): string {
  const raw =
    typeof value === 'string'
      ? value
      : value == null
        ? ''
        : JSON.stringify(value);
  if (/[",\n]/.test(raw)) return `"${raw.replace(/"/g, '""')}"`;
  return raw;
}

const DEMO_VALUES: Record<string, string> = {
  question: '退款多久能到账？',
  answer: '退款一般会在 1-3 个工作日内原路退回。',
  expectedAnswer: '退款 1-3 个工作日内原路退回',
  factId: 'fact-refund-time',
  factText: '退款 1-3 个工作日内原路退回',
  documentVersionId: 'dv-demo',
};

function exampleValue(node: EvalSchemaNode, name: string): unknown {
  if (node.example !== undefined) return node.example;
  switch (node.type) {
    case 'string':
      if (DEMO_VALUES[name]) return DEMO_VALUES[name];
      return node.placeholder || '示例文本';
    case 'number':
      return 1;
    case 'boolean':
      return false;
    case 'string[]':
      if (name === 'mustMention') return ['退款', '原路退回'];
      return ['示例标签'];
    case 'object': {
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(node.properties ?? {})) {
        if (child.required || key === 'mustMention') {
          out[key] = exampleValue(child, key);
        }
      }
      return out;
    }
    case 'array': {
      if (!node.items) return [];
      if (node.items.type === 'object') {
        const out: Record<string, unknown> = {};
        for (const [key, child] of Object.entries(
          node.items.properties ?? {},
        )) {
          out[key] = exampleValue(child, key);
        }
        return [out];
      }
      return [exampleValue(node.items, name)];
    }
  }
}

export function buildCaseTemplate(schema: EvalObjectSchema | null | undefined) {
  const normalized = normalizeDatasetSchema(schema);
  const example: Record<string, unknown> = { externalKey: 'example-1' };
  for (const [name, node] of Object.entries(normalized.fields)) {
    example[name] = exampleValue(node, name);
  }
  return `${JSON.stringify(example)}\n`;
}

export function buildCsvTemplate(schema: EvalObjectSchema | null | undefined) {
  const normalized = normalizeDatasetSchema(schema);
  const entries = Object.entries(normalized.fields);
  const headers = ['externalKey', ...entries.map(([name]) => name)];
  const explain = entries
    .map(
      ([name, node]) =>
        `${name}=${fieldLabel(name, node)}（${node.type}${node.required ? '，必填' : ''}）`,
    )
    .join('；');
  const example: unknown[] = [{ externalKey: 'example-1' }];
  for (const [name, node] of entries) {
    example.push({ [name]: exampleValue(node, name) });
  }
  const row = headers.map((header) => {
    if (header === 'externalKey') return csvEscape('example-1');
    const value = (
      example.find(
        (item) =>
          isPlainObject(item) &&
          Object.prototype.hasOwnProperty.call(item, header),
      ) as Record<string, unknown> | undefined
    )?.[header];
    return csvEscape(value);
  });
  return `# 字段说明：${explain}\n# 示例行：以下 example-1 为演示数据，导入前请删除或替换为正式用例\n${headers.join(',')}\n${row.join(',')}\n`;
}

export function buildExportFile(
  rows: Array<Record<string, any>>,
  format: 'jsonl' | 'json' | 'csv',
): string {
  if (format === 'json') return `${JSON.stringify(rows, null, 2)}\n`;
  if (format === 'jsonl') {
    return `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`;
  }
  const headerSet = new Set<string>(['externalKey']);
  for (const row of rows) {
    Object.keys(row).forEach((key) => headerSet.add(key));
  }
  const headers = Array.from(headerSet);
  const lines = rows.map((row) =>
    headers.map((header) => csvEscape(row[header])).join(','),
  );
  return `${headers.join(',')}\n${lines.join('\n')}${lines.length ? '\n' : ''}`;
}

export function downloadTextFile(
  filename: string,
  content: string,
  mime = 'text/plain;charset=utf-8',
): void {
  if (
    typeof document === 'undefined' ||
    typeof URL?.createObjectURL !== 'function'
  ) {
    return;
  }
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function errorMessage(err: unknown, fallback: string): string {
  const anyErr = err as any;
  const body = anyErr?.response?.data ?? anyErr?.data;
  const message = body?.message ?? body?.error ?? anyErr?.message;
  if (Array.isArray(message)) return message.join('；');
  if (typeof message === 'string' && message.trim()) return message;
  return fallback;
}
