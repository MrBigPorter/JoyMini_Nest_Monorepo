import {
  computeModelAgreement,
  EvalScoreAgreementRow,
  notComputableAgreement,
} from './eval-model-agreement';

function booleanRow(
  caseId: string,
  evaluatorVersionId: string,
  booleanValue: boolean,
): EvalScoreAgreementRow {
  return {
    caseId,
    evaluatorVersionId,
    scoreType: 'BOOLEAN',
    value: null,
    booleanValue,
    category: null,
  };
}

describe('computeModelAgreement', () => {
  it('两模型结论一同一异时一致率为 0.5，样本量为 2', () => {
    const agreement = computeModelAgreement([
      booleanRow('case-1', 'ver-a', true),
      booleanRow('case-1', 'ver-b', true),
      booleanRow('case-2', 'ver-a', true),
      booleanRow('case-2', 'ver-b', false),
    ]);

    expect(agreement).toEqual({
      status: 'measured',
      value: 0.5,
      sampleSize: 2,
      evaluators: ['ver-a', 'ver-b'],
    });
  });

  it('两模型全部一致时一致率为 1', () => {
    const agreement = computeModelAgreement([
      booleanRow('case-1', 'ver-a', true),
      booleanRow('case-1', 'ver-b', true),
    ]);
    expect(agreement.value).toBe(1);
    expect(agreement.sampleSize).toBe(1);
  });

  it('只有一路判官时不可计算，不输出 0 或 1', () => {
    const agreement = computeModelAgreement([
      booleanRow('case-1', 'ver-a', true),
      booleanRow('case-2', 'ver-a', false),
    ]);
    expect(agreement).toEqual({
      status: 'not_computable',
      value: null,
      sampleSize: 0,
      evaluators: ['ver-a'],
    });
  });

  it('同一判官版本被两条指派选中时只算一路', () => {
    const agreement = computeModelAgreement([
      booleanRow('case-1', 'ver-a', true),
      booleanRow('case-1', 'ver-a', false),
    ]);
    expect(agreement.status).toBe('not_computable');
  });

  it('数值按输出定义精度归一，避免浮点尾差造成假分歧', () => {
    const rows: EvalScoreAgreementRow[] = [
      {
        caseId: 'case-1',
        evaluatorVersionId: 'ver-a',
        scoreType: 'NUMERIC',
        value: 0.90001,
        booleanValue: null,
        category: null,
        outputDefinition: { type: 'NUMERIC', min: 0, max: 1, precision: 2 },
      },
      {
        caseId: 'case-1',
        evaluatorVersionId: 'ver-b',
        scoreType: 'NUMERIC',
        value: 0.8999,
        booleanValue: null,
        category: null,
        outputDefinition: { type: 'NUMERIC', min: 0, max: 1, precision: 2 },
      },
    ];
    const agreement = computeModelAgreement(rows);
    expect(agreement).toMatchObject({ status: 'measured', value: 1 });
  });

  it('分类分数按分类名比较', () => {
    const rows: EvalScoreAgreementRow[] = [
      {
        caseId: 'case-1',
        evaluatorVersionId: 'ver-a',
        scoreType: 'CATEGORICAL',
        value: null,
        booleanValue: null,
        category: 'good',
      },
      {
        caseId: 'case-1',
        evaluatorVersionId: 'ver-b',
        scoreType: 'CATEGORICAL',
        value: null,
        booleanValue: null,
        category: 'bad',
      },
    ];
    expect(computeModelAgreement(rows).value).toBe(0);
  });

  it('空输入返回不可计算', () => {
    expect(computeModelAgreement([])).toEqual(notComputableAgreement());
  });
});
