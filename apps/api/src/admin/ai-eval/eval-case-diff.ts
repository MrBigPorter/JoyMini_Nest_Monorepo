/** 用例差异比较固定字段；修改字段列表顺序与草稿差异保持一致。 */
export const CASE_DIFF_FIELDS = [
  'question',
  'answer',
  'expect',
  'expected',
  'expectedAnswer',
  'requiredFacts',
  'metadata',
  'tags',
] as const;

export type CaseDiffField = (typeof CASE_DIFF_FIELDS)[number];

/** 版本快照或草稿行统一后的可比较形状。 */
export interface ComparableCase {
  caseId: string;
  caseVersion: number;
  externalKey?: string | null;
  question: string;
  answer?: unknown;
  expect?: unknown;
  expected?: unknown;
  expectedAnswer?: unknown;
  requiredFacts?: unknown;
  metadata?: unknown;
  tags?: unknown;
}

export interface CaseDiffAdded {
  caseId: string;
  externalKey: string | null;
  question: string;
  toVersion: number;
}

export interface CaseDiffModified {
  caseId: string;
  externalKey: string | null;
  question: string;
  changedFields: CaseDiffField[];
  fromVersion: number;
  toVersion: number;
}

export interface CaseDiffRemoved {
  caseId: string;
  externalKey: string | null;
  question: string;
  fromVersion: number;
}

export interface CaseSetDiff {
  added: CaseDiffAdded[];
  modified: CaseDiffModified[];
  removed: CaseDiffRemoved[];
  unchanged: number;
  summary: {
    added: number;
    modified: number;
    removed: number;
    unchanged: number;
    total: number;
  };
}

/** 递归排序对象键，保证同一内容即使键顺序不同也得到同一指纹。 */
export function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sortJsonValue(item));
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = sortJsonValue((value as Record<string, unknown>)[key]);
        return acc;
      }, {});
  }
  return value;
}

function fieldValue(item: ComparableCase, field: CaseDiffField): unknown {
  return (item[field] as unknown) ?? null;
}

function changedFields(
  base: ComparableCase,
  next: ComparableCase,
): CaseDiffField[] {
  return CASE_DIFF_FIELDS.filter(
    (field) =>
      JSON.stringify(sortJsonValue(fieldValue(base, field))) !==
      JSON.stringify(sortJsonValue(fieldValue(next, field))),
  );
}

/**
 * 比较基线与目标用例集合。
 *
 * 基线为空时（首版）目标全部计为新增；match 键为 caseId，
 * 同 caseId 且任一字段变化计为修改，缺失计为删除，其余计为未变化。
 * `summary.total` 为目标版本的用例总数。
 */
export function diffCaseSets(
  baseCases: ComparableCase[],
  nextCases: ComparableCase[],
): CaseSetDiff {
  const baseById = new Map(baseCases.map((item) => [item.caseId, item]));
  const nextById = new Map(nextCases.map((item) => [item.caseId, item]));
  const added: CaseDiffAdded[] = [];
  const modified: CaseDiffModified[] = [];
  const removed: CaseDiffRemoved[] = [];
  let unchanged = 0;

  for (const next of nextCases) {
    const base = baseById.get(next.caseId);
    if (!base) {
      added.push({
        caseId: next.caseId,
        externalKey: next.externalKey ?? null,
        question: next.question,
        toVersion: next.caseVersion,
      });
      continue;
    }
    const fields = changedFields(base, next);
    if (fields.length > 0) {
      modified.push({
        caseId: next.caseId,
        externalKey: next.externalKey ?? base.externalKey ?? null,
        question: next.question,
        changedFields: fields,
        fromVersion: base.caseVersion,
        toVersion: next.caseVersion,
      });
    } else {
      unchanged += 1;
    }
  }

  for (const base of baseCases) {
    if (nextById.has(base.caseId)) continue;
    removed.push({
      caseId: base.caseId,
      externalKey: base.externalKey ?? null,
      question: base.question,
      fromVersion: base.caseVersion,
    });
  }

  return {
    added,
    modified,
    removed,
    unchanged,
    summary: {
      added: added.length,
      modified: modified.length,
      removed: removed.length,
      unchanged,
      total: nextCases.length,
    },
  };
}
