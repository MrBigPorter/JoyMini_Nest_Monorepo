import { describe, expect, it } from 'vitest';
import type { RunCalibrationDisagreement } from '@/type/types';
import {
  DIRECTION_LABELS,
  disagreementDirection,
  filterDisagreements,
  summarizeDisagreements,
  verdictLabel,
} from '@/components/ai-ops/calibration-disagreement-lib';

function item(
  overrides: Partial<RunCalibrationDisagreement> = {},
): RunCalibrationDisagreement {
  return {
    caseId: 'case-1',
    conversationId: null,
    question: null,
    judgeVerdict: 'partial',
    humanCorrectness: 'solved',
    judgeReason: null,
    humanComment: '',
    labelerId: 'porter',
    ...overrides,
  };
}

describe('calibration-disagreement-lib', () => {
  describe('verdictLabel', () => {
    it('把已知结论代码映射成中文标签', () => {
      expect(verdictLabel('solved')).toBe('解决');
      expect(verdictLabel('partial')).toBe('部分解决');
      expect(verdictLabel('unsolved')).toBe('未解决');
      expect(verdictLabel('correct')).toBe('正确');
      expect(verdictLabel('complete')).toBe('正确');
      expect(verdictLabel('incomplete')).toBe('不完整');
      expect(verdictLabel('incorrect')).toBe('错误');
      expect(verdictLabel('reference_gap')).toBe('知识库缺口');
      expect(verdictLabel('judge_error')).toBe('判官未判定');
      expect(verdictLabel('unsafe')).toBe('有风险');
      expect(verdictLabel('abstain')).toBe('看不懂');
    });

    it('未知结论代码原样兜底而不是吞掉', () => {
      expect(verdictLabel('brand_new')).toBe('brand_new');
    });
  });

  describe('disagreementDirection', () => {
    it('判官不通过而人工通过为判官偏严', () => {
      expect(disagreementDirection('partial', 'solved')).toBe('strict');
      expect(disagreementDirection('unsolved', 'solved')).toBe('strict');
      expect(disagreementDirection('incorrect', 'solved')).toBe('strict');
    });

    it('判官通过而人工不通过为判官偏宽', () => {
      expect(disagreementDirection('solved', 'unsolved')).toBe('lenient');
      expect(disagreementDirection('correct', 'partial')).toBe('lenient');
      expect(disagreementDirection('complete', 'partial')).toBe('lenient');
    });

    it('incomplete / reference_gap 不算判官通过', () => {
      expect(disagreementDirection('incomplete', 'solved')).toBe('strict');
      expect(disagreementDirection('reference_gap', 'solved')).toBe('strict');
    });

    it('两侧通过性相同但结论代码不同为结论不同', () => {
      expect(disagreementDirection('partial', 'unsolved')).toBe('other');
      expect(disagreementDirection('solved', 'correct')).toBe('other');
    });

    it('方向标签', () => {
      expect(DIRECTION_LABELS).toEqual({
        strict: '判官偏严',
        lenient: '判官偏宽',
        other: '结论不同',
      });
    });
  });

  describe('summarizeDisagreements', () => {
    it('基于全量条目统计总数与方向分布', () => {
      const summary = summarizeDisagreements([
        item({ judgeVerdict: 'partial', humanCorrectness: 'solved' }),
        item({ judgeVerdict: 'partial', humanCorrectness: 'solved' }),
        item({ judgeVerdict: 'solved', humanCorrectness: 'unsolved' }),
        item({ judgeVerdict: 'partial', humanCorrectness: 'unsolved' }),
      ]);
      expect(summary).toEqual({
        total: 4,
        strict: 2,
        lenient: 1,
        other: 1,
      });
    });

    it('空列表统计为零', () => {
      expect(summarizeDisagreements([])).toEqual({
        total: 0,
        strict: 0,
        lenient: 0,
        other: 0,
      });
    });
  });

  describe('filterDisagreements', () => {
    const rows = [
      item({
        conversationId: 'Conv-Alpha',
        caseId: 'case-a',
        judgeVerdict: 'partial',
        humanCorrectness: 'solved',
      }),
      item({
        conversationId: null,
        caseId: 'case-beta',
        judgeVerdict: 'solved',
        humanCorrectness: 'unsolved',
      }),
      item({
        conversationId: 'conv-gamma',
        caseId: 'case-g',
        judgeVerdict: 'partial',
        humanCorrectness: 'unsolved',
      }),
    ];

    it('按方向筛选', () => {
      expect(filterDisagreements(rows, { direction: 'strict' })).toHaveLength(
        1,
      );
      expect(filterDisagreements(rows, { direction: 'lenient' })).toHaveLength(
        1,
      );
      expect(filterDisagreements(rows, { direction: 'other' })).toHaveLength(1);
      expect(filterDisagreements(rows, { direction: 'all' })).toHaveLength(3);
    });

    it('按标识搜索时大小写不敏感且同时匹配会话与用例标识', () => {
      expect(
        filterDisagreements(rows, { direction: 'all', keyword: 'ALPHA' }),
      ).toHaveLength(1);
      expect(
        filterDisagreements(rows, { direction: 'all', keyword: 'case-beta' }),
      ).toHaveLength(1);
      expect(
        filterDisagreements(rows, { direction: 'all', keyword: '  conv-' }),
      ).toHaveLength(2);
    });

    it('方向与搜索同时生效', () => {
      expect(
        filterDisagreements(rows, { direction: 'strict', keyword: 'gamma' }),
      ).toHaveLength(0);
      expect(
        filterDisagreements(rows, { direction: 'other', keyword: 'gamma' }),
      ).toHaveLength(1);
    });
  });
});
