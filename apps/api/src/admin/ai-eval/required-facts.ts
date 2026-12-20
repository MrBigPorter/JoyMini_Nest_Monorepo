import type { EvalCaseIssue } from './eval-schema';
import { hashCanonical } from './eval-canonical-json';

/**
 * 结构化必答事实（CASE_REQUIRED_FACTS_V1 / V2）：
 *   V1: [{ factId, factText, sourceRefs: [{ documentVersionId?, docKey?, chunkId?, sectionPath? }] }]
 *   V2: 在 V1 基础上新增 essentiality: 'must_have' | 'supporting'
 *
 * 判分范围只取 must_have 的 factId；expectedAnswer 仅作展示与参考。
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

export type EvalRequiredFactEssentiality = 'must_have' | 'supporting';

export type EvalRequiredFactsContractVersion =
  | 'required_facts_v2'
  | 'legacy_v1';

export interface EvalRequiredFactV2 extends EvalRequiredFact {
  essentiality: EvalRequiredFactEssentiality;
}

export const REQUIRED_FACT_ESSENTIALITIES: readonly EvalRequiredFactEssentiality[] =
  ['must_have', 'supporting'] as const;

export const REQUIRED_FACTS_V2_CONTRACT_VERSION = 'required_facts_v2';
export const REQUIRED_FACTS_LEGACY_CONTRACT_VERSION = 'legacy_v1';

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

const REQUIRED_FACT_FIELDS = [
  'factId',
  'factText',
  'essentiality',
  'sourceRefs',
] as const;

/**
 * 需要登记 requiredFacts 的知识类用例类别；未知/规则类不要求。
 *
 * `negative`（拒答/不可答负样本）没有目标事实，不在此集合内；
 * 若负样本显式登记了 requiredFacts，仍会走结构/来源校验。
 */
export const KNOWLEDGE_CASE_KINDS = new Set([
  'knowledge',
  'multi',
  'kb',
  'rag',
]);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const isEssentiality = (
  value: unknown,
): value is EvalRequiredFactEssentiality =>
  value === 'must_have' || value === 'supporting';

const nonEmptyString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

/** 来源引用是否含四项精确字段（非空字符串）。 */
export function isExactRequiredFactSourceRef(ref: unknown): boolean {
  if (!isPlainObject(ref)) return false;
  return SOURCE_REF_FIELDS.every(
    (field) => nonEmptyString(ref[field]) !== null,
  );
}

/**
 * 校验 requiredFacts 基础结构（V1 兼容）；返回字段级结构化错误。
 * undefined/null 视为未登记（是否必填由发布校验或运行兜底决定）。
 * 若条目携带 essentiality，则校验其类型/取值，但不强制存在。
 */
export function validateRequiredFacts(
  value: unknown,
  basePath = 'requiredFacts',
): EvalCaseIssue[] {
  return validateRequiredFactsInternal(value, basePath, false);
}

/**
 * 校验 requiredFacts 契约 v2 结构：
 * - 每条必须有合法 essentiality；
 * - 至少一条 must_have；
 * - 每条 must_have 至少有一条四项齐全的精确来源；
 * - expectedDocIds 必须为非空数组，且 must_have 的 docKey 必须在其中；
 * - 不接受未知字段。
 */
export function validateRequiredFactsV2(
  value: unknown,
  basePath = 'requiredFacts',
  options: { expectedDocIds?: unknown } = {},
): EvalCaseIssue[] {
  const issues = validateRequiredFactsInternal(value, basePath, true);
  if (!Array.isArray(value) || value.length === 0) return issues;

  const expectedDocIds = Array.isArray(options.expectedDocIds)
    ? options.expectedDocIds
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    : [];
  if (expectedDocIds.length === 0) {
    issues.push({
      field: 'expectedDocIds',
      path: 'expectedDocIds',
      code: 'required',
      reason: '契约 v2 知识用例必须登记非空的 expectedDocIds',
    });
  }
  const expectedDocIdSet = new Set(expectedDocIds);

  value.forEach((item, index) => {
    if (!isPlainObject(item)) return;
    const path = `${basePath}[${index}]`;
    const essentiality = item.essentiality;
    if (!isEssentiality(essentiality)) return;

    const refs = Array.isArray(item.sourceRefs) ? item.sourceRefs : [];
    if (essentiality === 'must_have') {
      const hasExact = refs.some((ref) => isExactRequiredFactSourceRef(ref));
      if (!hasExact) {
        issues.push({
          field: `${path}.sourceRefs`,
          path: `${path}.sourceRefs`,
          code: 'exact_source_required',
          reason:
            'must_have 事实至少需要一条同时包含 documentVersionId/docKey/chunkId/sectionPath 的精确来源',
        });
      }
      const docKeys = refs
        .filter(isPlainObject)
        .map((ref) => nonEmptyString(ref.docKey))
        .filter((key): key is string => key !== null);
      if (docKeys.length === 0) {
        issues.push({
          field: `${path}.sourceRefs.docKey`,
          path: `${path}.sourceRefs[0].docKey`,
          code: 'required',
          reason: 'must_have 事实来源必须包含 docKey',
        });
      } else if (expectedDocIds.length > 0) {
        for (const docKey of new Set(docKeys)) {
          if (!expectedDocIdSet.has(docKey)) {
            issues.push({
              field: `${path}.sourceRefs.docKey`,
              path: `${path}.sourceRefs`,
              code: 'doc_not_in_expected_doc_ids',
              reason: `来源文档 ${docKey} 不在用例 expectedDocIds 中`,
            });
          }
        }
      }
    }
  });

  return issues;
}

function validateRequiredFactsInternal(
  value: unknown,
  basePath: string,
  requireEssentiality: boolean,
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
  let mustHaveCount = 0;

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

    if (requireEssentiality) {
      const unknownKeys = Object.keys(item).filter(
        (key) => !(REQUIRED_FACT_FIELDS as readonly string[]).includes(key),
      );
      if (unknownKeys.length > 0) {
        issues.push({
          field: path,
          path,
          code: 'unknown_field',
          reason: `不支持的事实字段：${unknownKeys.join(', ')}`,
        });
      }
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

    if (item.essentiality !== undefined && item.essentiality !== null) {
      if (!isEssentiality(item.essentiality)) {
        issues.push({
          field: `${path}.essentiality`,
          path: `${path}.essentiality`,
          code: 'enum',
          reason: 'essentiality 只能是 must_have 或 supporting',
        });
      } else if (item.essentiality === 'must_have') {
        mustHaveCount += 1;
      }
    } else if (requireEssentiality) {
      issues.push({
        field: `${path}.essentiality`,
        path: `${path}.essentiality`,
        code: 'required',
        reason: 'essentiality 必填（must_have 或 supporting）',
      });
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

  if (requireEssentiality && mustHaveCount === 0) {
    issues.push({
      field: basePath,
      path: basePath,
      code: 'must_have_required',
      reason: '至少需要一条 essentiality=must_have 的事实',
    });
  }

  return issues;
}

/** 规范化 canonical 形状（V1）：用于哈希/指纹，忽略字段顺序与首尾空白。 */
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

/** 规范化 V2 canonical 形状：含 essentiality，来源引用按字段稳定排序。 */
export function canonicalRequiredFactsV2(
  value: unknown,
): Array<
  EvalRequiredFact & { essentiality?: EvalRequiredFactEssentiality }
> | null {
  if (!Array.isArray(value)) return null;
  return value.filter(isPlainObject).map((item) => {
    const refs = Array.isArray(item.sourceRefs)
      ? item.sourceRefs
          .filter(isPlainObject)
          .map((ref) => {
            const normalized: EvalRequiredFactSourceRef = {};
            for (const field of SOURCE_REF_FIELDS) {
              const raw = ref[field];
              if (typeof raw === 'string' && raw.trim().length > 0) {
                normalized[field] = raw.trim();
              }
            }
            return normalized;
          })
          .sort((a, b) => {
            const aKey = SOURCE_REF_FIELDS.map((f) => a[f] ?? '').join(
              '\u0000',
            );
            const bKey = SOURCE_REF_FIELDS.map((f) => b[f] ?? '').join(
              '\u0000',
            );
            return aKey.localeCompare(bKey);
          })
      : [];
    const rawEssentiality = item.essentiality;
    const essentiality = isEssentiality(rawEssentiality)
      ? rawEssentiality
      : undefined;
    return {
      factId: typeof item.factId === 'string' ? item.factId.trim() : '',
      factText: typeof item.factText === 'string' ? item.factText.trim() : '',
      ...(essentiality ? { essentiality } : {}),
      sourceRefs: refs,
    };
  });
}

/**
 * 判定一份 requiredFacts 是否满足契约 v2 的版本条件：
 * 每条都有合法 essentiality 且至少一条 must_have。
 */
export function isRequiredFactsV2(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0) return false;
  let mustHave = 0;
  for (const item of value) {
    if (!isPlainObject(item)) return false;
    if (!isEssentiality(item.essentiality)) return false;
    if (item.essentiality === 'must_have') mustHave += 1;
  }
  return mustHave > 0;
}

/** 从用例的 requiredFacts 派生契约版本；空/非法按 legacy_v1 处理。 */
export function deriveRequiredFactsContractVersion(
  value: unknown,
): EvalRequiredFactsContractVersion {
  return isRequiredFactsV2(value)
    ? REQUIRED_FACTS_V2_CONTRACT_VERSION
    : REQUIRED_FACTS_LEGACY_CONTRACT_VERSION;
}

/**
 * 从数据集快照派生契约版本：仅当存在 v2 事实且不存在非 v2 的 requiredFacts 时为 v2。
 * 历史快照无 requiredFacts 时返回 legacy_v1。
 */
export function datasetContractVersionOfSnapshot(
  snapshot: unknown,
): EvalRequiredFactsContractVersion {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return REQUIRED_FACTS_LEGACY_CONTRACT_VERSION;
  }
  const cases = (snapshot as { cases?: unknown }).cases;
  if (!Array.isArray(cases)) return REQUIRED_FACTS_LEGACY_CONTRACT_VERSION;
  let hasV2 = false;
  let hasLegacyFacts = false;
  for (const item of cases) {
    if (!isPlainObject(item)) continue;
    const facts = item.requiredFacts;
    if (!Array.isArray(facts) || facts.length === 0) continue;
    if (isRequiredFactsV2(facts)) {
      hasV2 = true;
    } else {
      hasLegacyFacts = true;
    }
  }
  return hasV2 && !hasLegacyFacts
    ? REQUIRED_FACTS_V2_CONTRACT_VERSION
    : REQUIRED_FACTS_LEGACY_CONTRACT_VERSION;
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

/** 解析用例期望文档 ID：优先 expected 数组，其次 metadata.expectedDocIds。 */
export function expectedDocIdsOfCase(row: {
  expected?: unknown;
  metadata?: unknown;
  expectedDocIds?: unknown;
}): string[] {
  const source = Array.isArray(row.expected)
    ? row.expected
    : Array.isArray(row.expectedDocIds)
      ? row.expectedDocIds
      : isPlainObject(row.metadata) &&
          Array.isArray(row.metadata.expectedDocIds)
        ? row.metadata.expectedDocIds
        : [];
  return [
    ...new Set(
      source
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  ];
}

export interface RequiredFactsContractExemption {
  reason: string;
  approvedBy: string;
  approvedAt: string;
}

export type RequiredFactsExemptionParseResult =
  | { present: false; exemption: null; error: null }
  | { present: true; exemption: RequiredFactsContractExemption; error: null }
  | { present: true; exemption: null; error: string };

/**
 * 读取数据集元数据里的显式契约豁免。
 * 只有三项齐全才生效；声明了但字段不全时返回 error，由发布校验显式拒绝。
 */
export function parseRequiredFactsContractExemption(
  metadata: unknown,
): RequiredFactsExemptionParseResult {
  if (!isPlainObject(metadata)) {
    return { present: false, exemption: null, error: null };
  }
  const raw = metadata.requiredFactsContractExemption;
  if (raw === undefined || raw === null) {
    return { present: false, exemption: null, error: null };
  }
  if (!isPlainObject(raw)) {
    return {
      present: true,
      exemption: null,
      error: 'requiredFactsContractExemption 必须是对象',
    };
  }
  const reason = nonEmptyString(raw.reason);
  const approvedBy = nonEmptyString(raw.approvedBy);
  const approvedAt = nonEmptyString(raw.approvedAt);
  if (!reason || !approvedBy || !approvedAt) {
    return {
      present: true,
      exemption: null,
      error:
        'requiredFactsContractExemption 必须包含非空的 reason、approvedBy、approvedAt',
    };
  }
  if (!Number.isFinite(Date.parse(approvedAt))) {
    return {
      present: true,
      exemption: null,
      error: 'requiredFactsContractExemption.approvedAt 必须是可解析的时间',
    };
  }
  return {
    present: true,
    exemption: { reason, approvedBy, approvedAt },
    error: null,
  };
}

/**
 * 运行快照里的 requiredFacts 指纹：按 caseId 排序后对规范化事实做 canonical hash。
 * 快照缺 cases（历史/脏数据）时返回 null，交给调用方按「无法证明同源」处理；
 * 没有登记 requiredFacts 的用例按空数组参与，保证旧运行之间指纹可比。
 * 存在任何带 essentiality 的事实（v2）时使用 V2 canonical（含等级与排序来源），
 * 否则保持旧 V1 canonical，历史指纹不变。
 */
export function requiredFactsFingerprintOfSnapshot(
  snapshot: unknown,
): string | null {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return null;
  }
  const cases = (snapshot as { cases?: unknown }).cases;
  if (!Array.isArray(cases)) return null;
  const hasV2Shape = cases.some((item) => {
    if (!isPlainObject(item)) return false;
    const facts = item.requiredFacts;
    return (
      Array.isArray(facts) &&
      facts.some(
        (fact) => isPlainObject(fact) && fact.essentiality !== undefined,
      )
    );
  });
  const normalized = cases
    .map((item) => {
      const record = isPlainObject(item) ? item : {};
      return {
        caseId: typeof record.caseId === 'string' ? record.caseId : '',
        requiredFacts: hasV2Shape
          ? (canonicalRequiredFactsV2(record.requiredFacts) ?? [])
          : (canonicalRequiredFacts(record.requiredFacts) ?? []),
      };
    })
    .sort((a, b) => a.caseId.localeCompare(b.caseId));
  return hashCanonical(normalized);
}
