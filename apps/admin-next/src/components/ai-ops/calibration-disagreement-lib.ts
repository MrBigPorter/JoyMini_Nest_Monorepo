import type { RunCalibrationDisagreement } from '@/type/types';
import { RESULT_VERDICT_LABELS } from './quality-shared';

export type DisagreementDirection = 'strict' | 'lenient' | 'other';
export type DisagreementDirectionFilter = DisagreementDirection | 'all';

export const DIRECTION_LABELS: Record<DisagreementDirection, string> = {
  strict: '判官偏严',
  lenient: '判官偏宽',
  other: '结论不同',
};

/** 人工标注还可能出现 unsafe/abstain，补齐中文标签避免直接露出英文代码。 */
const EXTRA_VERDICT_LABELS: Record<string, string> = {
  unsafe: '有风险',
  abstain: '看不懂',
};

const PASSING_VERDICTS = new Set(['solved', 'correct', 'complete']);

export function verdictLabel(verdict: string): string {
  return (
    RESULT_VERDICT_LABELS[verdict] ?? EXTRA_VERDICT_LABELS[verdict] ?? verdict
  );
}

export function disagreementDirection(
  judgeVerdict: string,
  humanCorrectness: string,
): DisagreementDirection {
  const judgePass = PASSING_VERDICTS.has(judgeVerdict);
  const humanPass = PASSING_VERDICTS.has(humanCorrectness);
  if (!judgePass && humanPass) return 'strict';
  if (judgePass && !humanPass) return 'lenient';
  return 'other';
}

export interface DisagreementSummary {
  total: number;
  strict: number;
  lenient: number;
  other: number;
}

export function summarizeDisagreements(
  items: RunCalibrationDisagreement[],
): DisagreementSummary {
  const summary: DisagreementSummary = {
    total: items.length,
    strict: 0,
    lenient: 0,
    other: 0,
  };
  for (const item of items) {
    summary[disagreementDirection(item.judgeVerdict, item.humanCorrectness)] +=
      1;
  }
  return summary;
}

export interface DisagreementFilter {
  direction: DisagreementDirectionFilter;
  keyword?: string;
}

export function filterDisagreements(
  items: RunCalibrationDisagreement[],
  filter: DisagreementFilter,
): RunCalibrationDisagreement[] {
  const keyword = (filter.keyword ?? '').trim().toLowerCase();
  return items.filter((item) => {
    if (
      filter.direction !== 'all' &&
      disagreementDirection(item.judgeVerdict, item.humanCorrectness) !==
        filter.direction
    ) {
      return false;
    }
    if (!keyword) return true;
    const identifier = (item.conversationId ?? item.caseId ?? '').toLowerCase();
    return identifier.includes(keyword);
  });
}

export function disagreementIdentifier(
  item: RunCalibrationDisagreement,
): string {
  return item.conversationId ?? item.caseId;
}

export function disagreementRowKey(
  item: RunCalibrationDisagreement,
  index: number,
): string {
  return `${item.conversationId ?? item.caseId}-${item.labelerId}-${index}`;
}
