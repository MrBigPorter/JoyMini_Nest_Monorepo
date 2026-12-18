import type { EvalCaseIssue } from './eval-schema';
import { hashCanonical } from './eval-canonical-json';

/**
 * 结构化必答事实（CASE_REQUIRED_FACTS_V1）：
 *   [{ factId, factText, sourceRefs: [{ documentVersionId?, docKey?, chunkId?, sectionPath? }] }]
 *
 * 判分范围只取这里的 factId；expectedAnswer 仅作展示与参考。
 */
export interface EvalRequiredFactSourceRef {
  documentVersionId?: string;
  docKey?: string;
  chunkId?: string;
  sectionPath?: string;
}

export interface EvalRequiredFact {
  factId: string;
  factText: string;
  sourceRefs: EvalRequiredFactSourceRef[];
}

export const REQUIRED_FACTS_MAX_ITEMS = 50;
export const REQUIRED_FACTS_MAX_REFS = 10;
export const REQUIRED_FACT_ID_MAX = 128;
export const REQUIRED_FACT_TEXT_MAX = 4000;
export const REQUIRED_FACT_REF_FIELD_MAX = 1000;

const SOURCE_REF_FIELDS = [
  'documentVersionId',
  'docKey',
  'chunkId',
  'sectionPath',
] as const;

/** 知识类用例类别：与判官打分范围一致；未知/规则类不要求 requiredFacts */
export const KNOWLEDGE_CASE_KINDS = new Set([
  'knowledge',
  'negative',
  'multi',
  'kb',
  'rag',
]);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * 校验 requiredFacts 结构；返回字段级结构化错误。
 * undefined/null 视为未登记（是否必填由发布校验或运行兜底决定）。
 */
export function validateRequiredFacts(
  value: unknown,
  basePath = 'requiredFacts',
): EvalCaseIssue[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    return [
      {
        field: basePath,
        path: basePath,
        code: 'type',
        reason: '必须是数组',
      },
    ];
  }
  if (value.length === 0) {
    return [
      {
        field: basePath,
        path: basePath,
        code: 'min_items',
        reason: '至少包含一条必答事实',
      },
    ];
  }
  if (value.length > REQUIRED_FACTS_MAX_ITEMS) {
    return [
      {
        field: basePath,
        path: basePath,
        code: 'max_items',
        reason: `数量 ${value.length} 超过上限 ${REQUIRED_FACTS_MAX_ITEMS}`,
      },
    ];
  }

  const issues: EvalCaseIssue[] = [];
  const seenFactIds = new Map<string, number>();

  value.forEach((item, index) => {
    const path = `${basePath}[${index}]`;
    if (!isPlainObject(item)) {
      issues.push({
        field: path,
        path,
        code: 'type',
        reason: '必须是对象',
      });
      return;
    }

    const factId = typeof item.factId === 'string' ? item.factId.trim() : '';
    if (!factId) {
      issues.push({
        field: `${path}.factId`,
        path: `${path}.factId`,
        code: 'required',
        reason: 'factId 必填',
      });
    } else if (factId.length > REQUIRED_FACT_ID_MAX) {
      issues.push({
        field: `${path}.factId`,
        path: `${path}.factId`,
        code: 'max_length',
        reason: `长度 ${factId.length} 超过上限 ${REQUIRED_FACT_ID_MAX}`,
      });
    } else if (seenFactIds.has(factId)) {
      issues.push({
        field: `${path}.factId`,
        path: `${path}.factId`,
        code: 'duplicate',
        reason: `factId 与第 ${seenFactIds.get(factId)} 项重复`,
      });
    } else {
      seenFactIds.set(factId, index);
    }

    const factText =
      typeof item.factText === 'string' ? item.factText.trim() : '';
    if (!factText) {
      issues.push({
        field: `${path}.factText`,
        path: `${path}.factText`,
        code: 'required',
        reason: 'factText 必填',
      });
    } else if (factText.length > REQUIRED_FACT_TEXT_MAX) {
      issues.push({
        field: `${path}.factText`,
        path: `${path}.factText`,
        code: 'max_length',
        reason: `长度 ${factText.length} 超过上限 ${REQUIRED_FACT_TEXT_MAX}`,
      });
    }

    const refs = item.sourceRefs;
    if (!Array.isArray(refs) || refs.length === 0) {
      issues.push({
        field: `${path}.sourceRefs`,
        path: `${path}.sourceRefs`,
        code: 'required',
        reason: 'sourceRefs 至少包含一条来源引用',
      });
    } else if (refs.length > REQUIRED_FACTS_MAX_REFS) {
      issues.push({
        field: `${path}.sourceRefs`,
        path: `${path}.sourceRefs`,
        code: 'max_items',
        reason: `数量 ${refs.length} 超过上限 ${REQUIRED_FACTS_MAX_REFS}`,
      });
    } else {
      refs.forEach((ref, refIndex) => {
        const refPath = `${path}.sourceRefs[${refIndex}]`;
        if (!isPlainObject(ref)) {
          issues.push({
            field: refPath,
            path: refPath,
            code: 'type',
            reason: '来源引用必须是对象',
          });
          return;
        }
        const unknownKeys = Object.keys(ref).filter(
          (key) => !(SOURCE_REF_FIELDS as readonly string[]).includes(key),
        );
        if (unknownKeys.length > 0) {
          issues.push({
            field: refPath,
            path: refPath,
            code: 'unknown_field',
            reason: `不支持的来源引用字段：${unknownKeys.join(', ')}`,
          });
        }
        let hasValue = false;
        for (const field of SOURCE_REF_FIELDS) {
          const raw = ref[field];
          if (raw === undefined || raw === null) continue;
          if (typeof raw !== 'string') {
            issues.push({
              field: `${refPath}.${field}`,
              path: `${refPath}.${field}`,
              code: 'type',
              reason: '必须是字符串',
            });
            continue;
          }
          if (raw.trim().length > 0) hasValue = true;
          if (raw.length > REQUIRED_FACT_REF_FIELD_MAX) {
            issues.push({
              field: `${refPath}.${field}`,
              path: `${refPath}.${field}`,
              code: 'max_length',
              reason: `长度 ${raw.length} 超过上限 ${REQUIRED_FACT_REF_FIELD_MAX}`,
            });
          }
        }
        if (!hasValue) {
          issues.push({
            field: refPath,
            path: refPath,
            code: 'required',
            reason:
              '来源引用至少填写 documentVersionId/docKey/chunkId/sectionPath 之一',
          });
        }
      });
    }
  });

  return issues;
}

/** 规范化 canonical 形状：用于哈希/指纹，忽略字段顺序与首尾空白。 */
export function canonicalRequiredFacts(
  value: unknown,
): EvalRequiredFact[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(isPlainObject).map((item) => {
    const refs = Array.isArray(item.sourceRefs)
      ? item.sourceRefs.filter(isPlainObject).map((ref) => {
          const normalized: EvalRequiredFactSourceRef = {};
          for (const field of SOURCE_REF_FIELDS) {
            const raw = ref[field];
            if (typeof raw === 'string' && raw.trim().length > 0) {
              normalized[field] = raw.trim();
            }
          }
          return normalized;
        })
      : [];
    return {
      factId: typeof item.factId === 'string' ? item.factId.trim() : '',
      factText: typeof item.factText === 'string' ? item.factText.trim() : '',
      sourceRefs: refs,
    };
  });
}

/**
 * 判定用例是否属于「知识类」（发布新版本时必须有 requiredFacts）。
 * 规则：带 expectedAnswer，或 tags/metadata.kind 属于知识类别。
 */
export function isKnowledgeEvalCase(row: {
  expectedAnswer?: string | null;
  tags?: unknown;
  metadata?: unknown;
}): boolean {
  if (
    typeof row.expectedAnswer === 'string' &&
    row.expectedAnswer.trim().length > 0
  ) {
    return true;
  }
  const metadata = isPlainObject(row.metadata) ? row.metadata : {};
  const kind = typeof metadata.kind === 'string' ? metadata.kind : '';
  if (KNOWLEDGE_CASE_KINDS.has(kind.trim().toLowerCase())) return true;
  if (Array.isArray(row.tags)) {
    return row.tags.some(
      (tag) =>
        typeof tag === 'string' &&
        KNOWLEDGE_CASE_KINDS.has(tag.trim().toLowerCase()),
    );
  }
  return false;
}

export function hasNonEmptyRequiredFacts(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

/**
 * 运行快照里的 requiredFacts 指纹：按 caseId 排序后对规范化事实做 canonical hash。
 * 快照缺 cases（历史/脏数据）时返回 null，交给调用方按「无法证明同源」处理；
 * 没有登记 requiredFacts 的用例按空数组参与，保证旧运行之间指纹可比。
 */
export function requiredFactsFingerprintOfSnapshot(
  snapshot: unknown,
): string | null {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return null;
  }
  const cases = (snapshot as { cases?: unknown }).cases;
  if (!Array.isArray(cases)) return null;
  const normalized = cases
    .map((item) => {
      const record =
        item && typeof item === 'object' && !Array.isArray(item)
          ? (item as Record<string, unknown>)
          : {};
      return {
        caseId: typeof record.caseId === 'string' ? record.caseId : '',
        requiredFacts: canonicalRequiredFacts(record.requiredFacts) ?? [],
      };
    })
    .sort((a, b) => a.caseId.localeCompare(b.caseId));
  return hashCanonical(normalized);
}
