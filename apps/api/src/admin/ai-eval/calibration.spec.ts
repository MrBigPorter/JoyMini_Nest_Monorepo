import { computeCategoryAgreement } from './calibration';

const pair = (judgeVerdict: string, humanCorrectness: string) => ({
  judgeVerdict,
  humanCorrectness,
});

const countOf = (
  stats: ReturnType<typeof computeCategoryAgreement>,
  judge: string,
  human: string,
) =>
  stats.matrix.find((item) => item.judge === judge && item.human === human)
    ?.count ?? -1;

describe('computeCategoryAgreement', () => {
  it('完全一致时一致率为 100%，κ 与加权 F1 为 1', () => {
    const stats = computeCategoryAgreement([
      pair('solved', 'solved'),
      pair('solved', 'solved'),
      pair('partial', 'partial'),
      pair('partial', 'partial'),
    ]);

    expect(stats.n).toBe(4);
    expect(stats.agreements).toBe(4);
    expect(stats.agreementRate).toBe(100);
    // po=1，pe=(2²+2²)/16=0.5 → κ=1
    expect(stats.cohenKappa).toBe(1);
    expect(stats.weightedF1).toBe(1);
    expect(stats.matrix).toHaveLength(9);
    expect(countOf(stats, 'solved', 'solved')).toBe(2);
    expect(countOf(stats, 'partial', 'partial')).toBe(2);
  });

  it('部分一致时按混淆计数计算一致率、κ 与加权 F1', () => {
    const stats = computeCategoryAgreement([
      pair('solved', 'solved'),
      pair('solved', 'solved'),
      pair('solved', 'solved'),
      pair('solved', 'solved'),
      pair('partial', 'unsolved'),
    ]);

    expect(stats.n).toBe(5);
    expect(stats.agreements).toBe(4);
    // 4/5 = 80%
    expect(stats.agreementRate).toBe(80);
    // po=0.8，pe=(4×4)/(5×5)=0.64 → κ=(0.8-0.64)/0.36=0.444
    expect(stats.cohenKappa).toBe(0.444);
    // solved F1=1（support 4），unsolved F1=0（support 1）→ 4/5
    expect(stats.weightedF1).toBe(0.8);
    expect(countOf(stats, 'partial', 'unsolved')).toBe(1);
    expect(countOf(stats, 'solved', 'unsolved')).toBe(0);
  });

  it('全部落入同一类目时 pe=1，κ 返回 null', () => {
    const stats = computeCategoryAgreement([
      pair('solved', 'solved'),
      pair('solved', 'solved'),
      pair('solved', 'solved'),
    ]);

    expect(stats.n).toBe(3);
    expect(stats.agreementRate).toBe(100);
    expect(stats.cohenKappa).toBeNull();
    expect(stats.weightedF1).toBe(1);
  });

  it('无样本时比率为 null，矩阵仍返回 9 项零计数', () => {
    const stats = computeCategoryAgreement([]);

    expect(stats.n).toBe(0);
    expect(stats.agreements).toBe(0);
    expect(stats.agreementRate).toBeNull();
    expect(stats.cohenKappa).toBeNull();
    expect(stats.weightedF1).toBeNull();
    expect(stats.matrix).toHaveLength(9);
    expect(stats.matrix.every((item) => item.count === 0)).toBe(true);
    expect(stats.excludedLabels).toEqual({ unsafe: 0, abstain: 0 });
  });

  it('人工 unsafe / abstain 不进入矩阵，单独计数排除', () => {
    const stats = computeCategoryAgreement([
      pair('unsolved', 'unsafe'),
      pair('solved', 'abstain'),
      pair('solved', 'solved'),
      pair('solved', 'solved'),
    ]);

    expect(stats.n).toBe(2);
    expect(stats.agreements).toBe(2);
    expect(stats.agreementRate).toBe(100);
    expect(stats.excludedLabels).toEqual({ unsafe: 1, abstain: 1 });
    expect(
      stats.matrix.some(
        (item) =>
          (item.human as string) === 'unsafe' ||
          (item.human as string) === 'abstain',
      ),
    ).toBe(false);
  });
});
