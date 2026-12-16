import { diffCaseSets, sortJsonValue } from './eval-case-diff';

function makeCase(overrides: Record<string, any> = {}) {
  return {
    caseId: 'c1',
    caseVersion: 1,
    externalKey: 'k1',
    question: '问题一',
    answer: '答案一',
    expect: {},
    tags: [],
    expected: null,
    expectedAnswer: null,
    metadata: null,
    ...overrides,
  };
}

describe('eval-case-diff', () => {
  it('sortJsonValue 递归排序对象键且保持数组顺序', () => {
    expect(sortJsonValue({ b: 1, a: { d: 2, c: [{ y: 1, x: 2 }] } })).toEqual({
      a: { c: [{ x: 2, y: 1 }], d: 2 },
      b: 1,
    });
  });

  it('首版相对空基线把所有用例列为新增', () => {
    const diff = diffCaseSets(
      [],
      [
        makeCase({ caseId: 'c1' }),
        makeCase({ caseId: 'c2', externalKey: 'k2', question: '问题二' }),
      ],
    );

    expect(diff.added).toEqual([
      {
        caseId: 'c1',
        externalKey: 'k1',
        question: '问题一',
        toVersion: 1,
      },
      {
        caseId: 'c2',
        externalKey: 'k2',
        question: '问题二',
        toVersion: 1,
      },
    ]);
    expect(diff.modified).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(diff.summary).toEqual({
      added: 2,
      modified: 0,
      removed: 0,
      unchanged: 0,
      total: 2,
    });
  });

  it('区分新增、字段级修改、删除与未变化，并稳定比较对象键顺序', () => {
    const diff = diffCaseSets(
      [
        makeCase({ caseId: 'same' }),
        makeCase({ caseId: 'changed' }),
        makeCase({ caseId: 'removed', externalKey: 'kr', question: '删题' }),
      ],
      [
        makeCase({ caseId: 'same' }),
        makeCase({
          caseId: 'changed',
          caseVersion: 2,
          answer: '答案二',
          metadata: { b: 2, a: 1 },
        }),
        makeCase({ caseId: 'added', externalKey: 'ka', question: '新题' }),
      ],
    );

    expect(diff.unchanged).toBe(1);
    expect(diff.modified).toEqual([
      {
        caseId: 'changed',
        externalKey: 'k1',
        question: '问题一',
        changedFields: ['answer', 'metadata'],
        fromVersion: 1,
        toVersion: 2,
      },
    ]);
    expect(diff.added).toEqual([
      {
        caseId: 'added',
        externalKey: 'ka',
        question: '新题',
        toVersion: 1,
      },
    ]);
    expect(diff.removed).toEqual([
      {
        caseId: 'removed',
        externalKey: 'kr',
        question: '删题',
        fromVersion: 1,
      },
    ]);
    expect(diff.summary).toEqual({
      added: 1,
      modified: 1,
      removed: 1,
      unchanged: 1,
      total: 3,
    });
  });

  it('对象键顺序不同但内容一致不算修改', () => {
    const diff = diffCaseSets(
      [makeCase({ metadata: { a: 1, b: { c: 2, d: 3 } } })],
      [makeCase({ metadata: { b: { d: 3, c: 2 }, a: 1 } })],
    );

    expect(diff.modified).toEqual([]);
    expect(diff.unchanged).toBe(1);
  });
});
