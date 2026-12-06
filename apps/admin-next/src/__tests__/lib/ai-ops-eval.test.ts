import { describe, expect, it } from 'vitest';
import {
  evalAccuracyText,
  evalDeltaText,
  evalHeadline,
  evalJudgeStatus,
  evalJudgeStatusText,
  evalPassRateText,
  evalPercentText,
  evalRateText,
  evalRunOptionLabel,
} from '@/lib/ai-ops-eval';

describe('ai-ops-eval 展示口径', () => {
  it('EXTERNAL run 读准确率，不拿 passRate 冒充', () => {
    const headline = evalHeadline({
      mode: 'EXTERNAL',
      summary: { accuracy: 0.843, passRate: 0.1 },
    });
    expect(headline).toEqual({ label: '准确率', value: '84.3%' });
  });

  it('内部 run 读任务通过率；passRate 为 null 时显示 -', () => {
    expect(
      evalHeadline({ mode: 'STORED', summary: { passRate: 0.667 } }),
    ).toEqual({ label: '通过率', value: '66.7%' });
    // verdict / score 改 nullable 后，老 run 可能没有可算的 passRate
    expect(evalHeadline({ mode: 'LIVE', summary: { passRate: null } })).toEqual(
      {
        label: '通过率',
        value: '-',
      },
    );
  });

  it('evalRateText 按运行来源取指标，0 与缺失分开', () => {
    expect(
      evalRateText({
        mode: 'EXTERNAL',
        summary: { accuracy: 0, passRate: 0.1 },
      }),
    ).toBe('0.0%');
    expect(
      evalRateText({
        mode: 'STORED',
        summary: { accuracy: 0.9, passRate: 0.667 },
      }),
    ).toBe('66.7%');
    expect(evalRateText({ mode: 'EXTERNAL', summary: {} })).toBe('-');
    expect(evalRateText(null)).toBe('-');
  });

  it('准确率 0 是有效值，不能被当成缺失', () => {
    expect(evalAccuracyText({ accuracy: 0 })).toBe('0.0%');
    expect(evalPassRateText({ passRate: 0 })).toBe('0.0%');
  });

  it('判官错误率与基线差值：null/缺失统一显示 -', () => {
    expect(evalPercentText(0.02)).toBe('2.0%');
    expect(evalPercentText(null)).toBe('-');
    expect(evalPercentText(undefined)).toBe('-');
    expect(evalPercentText(Number.NaN)).toBe('-');

    expect(evalDeltaText(0.05)).toBe('+5.0%');
    expect(evalDeltaText(-0.02)).toBe('-2.0%');
    expect(evalDeltaText(null)).toBe('-');
  });

  it('判官状态：新运行读标志位，正常与不可用不混淆', () => {
    expect(evalJudgeStatus({ judgeUnavailable: true })).toBe('unavailable');
    expect(evalJudgeStatus({ judgeUnavailable: false })).toBe('ok');
    expect(evalJudgeStatus({ judgeUnavailable: false, judged: 0 })).toBe('ok');
    expect(evalJudgeStatusText('unavailable')).toBe('判官不可用');
    expect(evalJudgeStatusText('ok')).toBe('判官正常');
  });

  it('判官状态：旧运行没有标志位时按计数推断「未记录」', () => {
    // 外部旧运行：一条都没判成，且确实有判官失败。
    expect(
      evalJudgeStatus({
        mode: 'EXTERNAL',
        judgedCases: 0,
        judgeErrorKinds: [{ kind: 'output_format', count: 250 }],
      }),
    ).toBe('unrecorded');
    // 全部 harness / not_applicable 不进判官失败，不能误报。
    expect(
      evalJudgeStatus({
        mode: 'EXTERNAL',
        judgedCases: 0,
        judgeErrorKinds: [],
      }),
    ).toBe('ok');
    // 历史形状：只有 judgeError 计数、judgeErrorKinds 缺失/为空。
    expect(
      evalJudgeStatus({
        mode: 'EXTERNAL',
        judgedCases: 0,
        judgeErrorKinds: [],
        judgeError: 1,
      }),
    ).toBe('unrecorded');
    expect(
      evalJudgeStatus({ mode: 'EXTERNAL', judged: 0, judgeError: 2 }),
    ).toBe('unrecorded');
    // 部分判分成功仍是正常，不因少量失败改判。
    expect(
      evalJudgeStatus({
        mode: 'EXTERNAL',
        judgedCases: 3,
        judgeErrorKinds: [],
        judgeError: 1,
      }),
    ).toBe('ok');
    // 内部旧运行：judged=0 且有 judgeErrors。
    expect(evalJudgeStatus({ judged: 0, judgeErrors: 2 })).toBe('unrecorded');
    expect(evalJudgeStatus({ judged: 0, judgeErrors: 0 })).toBe('ok');
    expect(evalJudgeStatus({ judged: 3, judgeErrors: 1 })).toBe('ok');
    expect(evalJudgeStatusText('unrecorded')).toBe('判官状态未记录');
  });
});

describe('evalRunOptionLabel 基线下拉可读标签', () => {
  it('时间 · 模式 · 用例数 · 指标，默认不出现 runId', () => {
    const label = evalRunOptionLabel({
      id: 'internal-run-1',
      mode: 'STORED',
      startedAt: '2026-01-01T00:00:00.000Z',
      summary: { passRate: 0.5, total: 2, solved: 1 },
    });

    expect(label).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} · 历史回答/);
    expect(label).toContain('2 例');
    expect(label).toContain('通过率 50.0%');
    expect(label).not.toContain('internal');
  });

  it('EXTERNAL 运行读准确率，并在当前基线后追加标记', () => {
    const label = evalRunOptionLabel({
      id: 'ext-run-1',
      mode: 'EXTERNAL',
      startedAt: '2026-01-02T00:00:00.000Z',
      summary: { accuracy: 0.9565, total: 23 },
      isBaseline: true,
    });

    expect(label).toContain('外部 harness');
    expect(label).toContain('23 例');
    expect(label).toContain('准确率 95.7%');
    expect(label.endsWith('当前基线')).toBe(true);
  });

  it('缺时间/用例数时给出明确兜底，不显示 NaN 或 undefined', () => {
    const label = evalRunOptionLabel({
      id: 'abcdef123456',
      mode: 'LIVE',
      summary: {},
    });

    expect(label).toContain('abcdef12');
    expect(label).toContain('实时跑 AI');
    expect(label).toContain('例数未知');
    expect(label).toContain('通过率 -');
    expect(label).not.toContain('undefined');
    expect(label).not.toContain('NaN');
  });
});
