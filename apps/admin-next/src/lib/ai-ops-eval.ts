/**
 * 评测运行展示口径（纯函数，便于单测）。
 *
 * 两族指标，同名 key 不能互相顶替：
 *
 * EXTERNAL run（harness 写入，族 `answer_accuracy-v3`）
 * - `accuracy` = correct / (correct + incorrect)，判官失败不进分母
 *
 * 内部 run（族 `verdict3` / 版本 `verdict3-1`，summary.metricFamily 应为主真源）
 * - `passRate`      = solved / total            任务成功率，语义固定不变
 * - `validPassRate` = solved / judged           judged = solved + partial + unsolved（真正判过的）
 * - `judgeErrorRate` / `executionErrorRate` = 失败数 / total       系统故障单独可见
 * - `judged` / `processed` / `total` 解释为什么判过的条数少于总数
 *
 * 判官失败与执行失败都不是「回答错了」：它们不进 unsolved，也不进
 * passRate 的分子。UI 展示通过率时必须说明分母是 total 还是 judged，
 * 否则「通过率 50%」在两种口径下差一倍。
 */

type EvalSummary = Record<string, any> | null | undefined;

function percentText(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? `${(value * 100).toFixed(1)}%`
    : '-';
}

export function evalPercentText(value: unknown): string {
  return percentText(value);
}

export function evalPassRateText(summary?: EvalSummary): string {
  return percentText(summary?.passRate);
}

export function evalAccuracyText(summary?: EvalSummary): string {
  return percentText(summary?.accuracy);
}

/** 基线差值：正数带 `+`，null/缺失显示 `-`（nullable verdict 时代没有基线值）。 */
export function evalDeltaText(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '-';
  const sign = value > 0 ? '+' : '';
  return `${sign}${(value * 100).toFixed(1)}%`;
}

/**
 * 运行头部的单一口径：EXTERNAL 读准确率，其他读任务通过率。
 * 返回 label 便于 UI 不把两种指标写成同一个名字。
 */
export function evalHeadline(
  run?: {
    mode?: string | null;
    summary?: EvalSummary;
  } | null,
): { label: string; value: string } {
  if (run?.mode === 'EXTERNAL') {
    return { label: '准确率', value: percentText(run.summary?.accuracy) };
  }
  return { label: '通过率', value: percentText(run?.summary?.passRate) };
}

/** 一次运行的单一指标口径：EXTERNAL 读准确率，其他读任务通过率。 */
export function evalRateText(
  run?: { mode?: string | null; summary?: EvalSummary } | null,
): string {
  return run?.mode === 'EXTERNAL'
    ? percentText(run.summary?.accuracy)
    : percentText(run?.summary?.passRate);
}

const EVAL_MODE_LABELS: Record<string, string> = {
  STORED: '历史回答',
  LIVE: '实时跑 AI',
  EXTERNAL: '外部 harness',
};

function formatRunTime(value?: string | Date | null): string {
  if (!value) return '时间未知';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '时间未知';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 基线下拉的单行标签：时间 · 模式 · 用例数 · 指标（含当前基线标记）。
 *
 * 同一个 runId 前缀在两次运行之间可能完全一样，而运营认不出 8 位十六进制；
 * 时间、模式和用例数才是能区分「哪次跑的」的信息。runId 只在时间缺失时兜底。
 */
export function evalRunOptionLabel(
  run?: {
    id?: string | null;
    mode?: string | null;
    startedAt?: string | Date | null;
    summary?: EvalSummary;
    isBaseline?: boolean | null;
  } | null,
): string {
  if (!run) return '';
  const timeText = run.startedAt
    ? formatRunTime(run.startedAt)
    : (run.id?.slice(0, 8) ?? '时间未知');
  const modeText = run.mode
    ? (EVAL_MODE_LABELS[run.mode] ?? run.mode)
    : '模式未知';
  const total =
    typeof run.summary?.total === 'number'
      ? run.summary.total
      : typeof run.summary?.casesTotal === 'number'
        ? run.summary.casesTotal
        : null;
  const casesText = total != null ? `${total} 例` : '例数未知';
  const metricLabel = run.mode === 'EXTERNAL' ? '准确率' : '通过率';
  const parts = [
    timeText,
    modeText,
    casesText,
    `${metricLabel} ${evalRateText(run)}`,
  ];
  if (run.isBaseline) parts.push('当前基线');
  return parts.join(' · ');
}

export type EvalJudgeStatus = 'ok' | 'unavailable' | 'unrecorded';

/**
 * 判官是否整体不可用。三态而不是布尔：
 * - 新运行读 `summary.judgeUnavailable`；
 * - 旧运行没有该字段时，只有「已判 0 条且确有判官失败」才标 `unrecorded`。
 *   当时也可能真不可用，但没有证据，不能替历史运行下「不可用」的结论。
 */
export function evalJudgeStatus(summary?: EvalSummary): EvalJudgeStatus {
  if (!summary) return 'ok';
  if (summary.judgeUnavailable === true) return 'unavailable';
  if (summary.judgeUnavailable === false) return 'ok';

  const judged =
    typeof summary.judgedCases === 'number'
      ? summary.judgedCases
      : typeof summary.judged === 'number'
        ? summary.judged
        : null;
  if (judged === null || judged > 0) return 'ok';

  const judgeFailed =
    summary.mode === 'EXTERNAL'
      ? (Array.isArray(summary.judgeErrorKinds) &&
          summary.judgeErrorKinds.length > 0) ||
        (typeof summary.judgeError === 'number' && summary.judgeError > 0) ||
        (typeof summary.judgeErrors === 'number' && summary.judgeErrors > 0)
      : typeof summary.judgeErrors === 'number' && summary.judgeErrors > 0;
  return judgeFailed ? 'unrecorded' : 'ok';
}

export function evalJudgeStatusText(status: EvalJudgeStatus): string {
  if (status === 'unavailable') return '判官不可用';
  if (status === 'unrecorded') return '判官状态未记录';
  return '判官正常';
}
