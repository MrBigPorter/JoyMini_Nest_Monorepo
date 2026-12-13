/**
 * 校准样本的共享定义：数据集名称、来源标识与提升幂等键。
 *
 * 样本沿用 `AiEvalCase`，这里只收敛跨服务（标注队列 / 评测数据集）
 * 必须一致的字符串，避免两处各写一份后漂移。
 */

/** 固定校准数据集；首次提升时自动创建。 */
export const CALIBRATION_DATASET_NAME = '标注校准样本';

/** `AiEvalCase.source` 列是 VarChar(16)，不能用更长的描述。 */
export const CALIBRATION_SOURCE = 'promotion';

/**
 * 分类一致性比较的固定类目。判官 verdict 与人工 correctness 都是这三个
 * 取值时才进入 3×3 矩阵；人工的 unsafe / abstain 单独计数排除。
 */
export const CALIBRATION_LABELS = ['solved', 'partial', 'unsolved'] as const;

export type CalibrationLabel = (typeof CALIBRATION_LABELS)[number];

export type CategoryConfusionCount = {
  judge: CalibrationLabel;
  human: CalibrationLabel;
  count: number;
};

export type CategoryAgreementStats = {
  /** 进入分类比较的样本量（不含 unsafe / abstain）。 */
  n: number;
  agreements: number;
  /** 分类一致率百分比（一位小数）；无样本时为 null。 */
  agreementRate: number | null;
  /** Cohen's κ（三位小数）；无样本或期望一致率 pe=1 时为 null。 */
  cohenKappa: number | null;
  /** 按人工标签 support 加权的 F1（三位小数）；无样本时为 null。 */
  weightedF1: number | null;
  /** 行 = 判官，列 = 人工；固定 9 项，零计数也返回。 */
  matrix: CategoryConfusionCount[];
  excludedLabels: { unsafe: number; abstain: number };
};

export function isCalibrationLabel(
  value: string | null | undefined,
): value is CalibrationLabel {
  return (CALIBRATION_LABELS as readonly string[]).includes(value ?? '');
}

/**
 * 统计分类一致性：混淆计数、一致率、Cohen's κ 与按 support 加权的 F1。
 * 只做纯计算，样本量门槛由调用方判断；unsafe / abstain 不映射到三个类目，
 * 分别计数后排除。
 */
export function computeCategoryAgreement(
  pairs: Array<{ judgeVerdict: string; humanCorrectness: string }>,
): CategoryAgreementStats {
  const counts = new Map<string, number>();
  const excludedLabels = { unsafe: 0, abstain: 0 };
  let n = 0;
  let agreements = 0;

  for (const pair of pairs) {
    if (pair.humanCorrectness === 'unsafe') {
      excludedLabels.unsafe += 1;
      continue;
    }
    if (pair.humanCorrectness === 'abstain') {
      excludedLabels.abstain += 1;
      continue;
    }
    if (
      !isCalibrationLabel(pair.judgeVerdict) ||
      !isCalibrationLabel(pair.humanCorrectness)
    ) {
      continue;
    }
    n += 1;
    if (pair.judgeVerdict === pair.humanCorrectness) agreements += 1;
    const key = `${pair.judgeVerdict}#${pair.humanCorrectness}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const matrix: CategoryConfusionCount[] = CALIBRATION_LABELS.flatMap(
    (judge) =>
      CALIBRATION_LABELS.map((human) => ({
        judge,
        human,
        count: counts.get(`${judge}#${human}`) ?? 0,
      })),
  );

  return {
    n,
    agreements,
    agreementRate: n > 0 ? round((agreements / n) * 100, 1) : null,
    cohenKappa: cohenKappaOf(matrix, n, agreements),
    weightedF1: weightedF1Of(matrix, n),
    matrix,
    excludedLabels,
  };
}

function cohenKappaOf(
  matrix: CategoryConfusionCount[],
  n: number,
  agreements: number,
): number | null {
  if (n === 0) return null;
  const cell = (judge: CalibrationLabel, human: CalibrationLabel) =>
    matrix.find((item) => item.judge === judge && item.human === human)
      ?.count ?? 0;
  let chance = 0;
  for (const label of CALIBRATION_LABELS) {
    const rowTotal = CALIBRATION_LABELS.reduce(
      (sum, human) => sum + cell(label, human),
      0,
    );
    const columnTotal = CALIBRATION_LABELS.reduce(
      (sum, row) => sum + cell(row, label),
      0,
    );
    chance += rowTotal * columnTotal;
  }
  const pe = chance / (n * n);
  if (pe >= 1) return null;
  const po = agreements / n;
  return round((po - pe) / (1 - pe), 3);
}

function weightedF1Of(
  matrix: CategoryConfusionCount[],
  n: number,
): number | null {
  if (n === 0) return null;
  const cell = (judge: CalibrationLabel, human: CalibrationLabel) =>
    matrix.find((item) => item.judge === judge && item.human === human)
      ?.count ?? 0;
  let weighted = 0;
  for (const label of CALIBRATION_LABELS) {
    const truePositive = cell(label, label);
    const falsePositive = CALIBRATION_LABELS.reduce(
      (sum, judge) => (judge === label ? sum : sum + cell(judge, label)),
      0,
    );
    const falseNegative = CALIBRATION_LABELS.reduce(
      (sum, human) => (human === label ? sum : sum + cell(label, human)),
      0,
    );
    const support = CALIBRATION_LABELS.reduce(
      (sum, judge) => sum + cell(judge, label),
      0,
    );
    const denominator = 2 * truePositive + falsePositive + falseNegative;
    const f1 = denominator === 0 ? 0 : (2 * truePositive) / denominator;
    weighted += support * f1;
  }
  return round(weighted / n, 3);
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** 同一会话同一轮次的稳定幂等键；受 `(datasetId, externalKey)` 唯一约束。 */
export function calibrationExternalKey(
  conversationId: string,
  turn: number,
): string {
  return `conv:${conversationId}:turn:${turn}`;
}

/**
 * 提升时人工只补「期望要点」，统一归一化为判官可读的 `mustMention` 数组。
 * 字符串按单条要点处理；对象必须至少有一个键。空值返回 null，由调用方拒绝。
 */
export function normalizePromotionExpectation(
  expect: unknown,
): Record<string, unknown> | null {
  if (typeof expect === 'string') {
    const text = expect.trim();
    return text ? { mustMention: [text] } : null;
  }
  if (!expect || typeof expect !== 'object' || Array.isArray(expect)) {
    return null;
  }
  return Object.keys(expect as Record<string, unknown>).length > 0
    ? (expect as Record<string, unknown>)
    : null;
}

/**
 * 键顺序无关的序列化：用于判断「同一期望」是否已存在。
 * 只用于服务端比较，不落库。
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortJson(value));
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sortJson(item));
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = sortJson((value as Record<string, unknown>)[key]);
        return acc;
      }, {});
  }
  return value;
}
