/**
 * 模型间一致率（派生只读指标）。
 *
 * 由本次运行的 `EvalScore` 单点计算：同一用例下，不同 evaluator 版本的
 * 结论是否完全相同。缺指派或参与判官不足 2 路时如实标 `not_computable`，
 * 不输出 0%/100% 冒充结论。
 *
 * 该字段不进 `AiEvalResult.verdict`、不影响 accuracy 与发布证据。
 */

export interface EvalScoreAgreementRow {
  caseId: string;
  evaluatorVersionId: string;
  scoreType: string;
  value: number | null;
  booleanValue: boolean | null;
  category: string | null;
  /** 数值分数的精度来源；缺省按 4 位小数归一。 */
  outputDefinition?: unknown;
}

export interface JudgeModelAgreement {
  status: 'measured' | 'not_computable';
  /** 完全一致的用例 / 可计算用例（参与判官 ≥ 2 的用例数）。 */
  value: number | null;
  sampleSize: number;
  evaluators: string[];
}

export function notComputableAgreement(
  evaluators: string[] = [],
): JudgeModelAgreement {
  return {
    status: 'not_computable',
    value: null,
    sampleSize: 0,
    evaluators: [...new Set(evaluators)].sort(),
  };
}

export function computeModelAgreement(
  rows: EvalScoreAgreementRow[],
): JudgeModelAgreement {
  const evaluators = [...new Set(rows.map((row) => row.evaluatorVersionId))].sort();
  // caseId → evaluatorVersionId → 归一化结论；同一 evaluator 的多条指派只取第一条。
  const byCase = new Map<string, Map<string, string>>();
  for (const row of rows) {
    let perCase = byCase.get(row.caseId);
    if (!perCase) {
      perCase = new Map();
      byCase.set(row.caseId, perCase);
    }
    if (!perCase.has(row.evaluatorVersionId)) {
      perCase.set(row.evaluatorVersionId, normalizeConclusion(row));
    }
  }

  let measurable = 0;
  let agreeing = 0;
  for (const perCase of byCase.values()) {
    if (perCase.size < 2) continue;
    measurable += 1;
    const conclusions = [...perCase.values()];
    if (conclusions.every((item) => item === conclusions[0])) agreeing += 1;
  }

  if (measurable === 0) return notComputableAgreement(evaluators);
  return {
    status: 'measured',
    value: Number((agreeing / measurable).toFixed(4)),
    sampleSize: measurable,
    evaluators,
  };
}

function normalizeConclusion(row: EvalScoreAgreementRow): string {
  if (row.scoreType === 'BOOLEAN') return `b:${String(row.booleanValue)}`;
  if (row.scoreType === 'CATEGORICAL') return `c:${row.category ?? ''}`;
  if (row.scoreType === 'NUMERIC') {
    if (row.value === null || !Number.isFinite(row.value)) return 'n:null';
    return `n:${row.value.toFixed(precisionOf(row.outputDefinition))}`;
  }
  return `${row.scoreType}:${row.value}:${row.booleanValue}:${row.category ?? ''}`;
}

/** 输出定义可声明 precision（0–8）；未声明时按 4 位小数归一。 */
function precisionOf(definition: unknown): number {
  if (definition && typeof definition === 'object') {
    const precision = (definition as Record<string, unknown>).precision;
    if (
      typeof precision === 'number' &&
      Number.isInteger(precision) &&
      precision >= 0 &&
      precision <= 8
    ) {
      return precision;
    }
  }
  return 4;
}
