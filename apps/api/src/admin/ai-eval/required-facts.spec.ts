import { hashCanonical } from './eval-canonical-json';
import {
  canonicalRequiredFacts,
  canonicalRequiredFactsV2,
  datasetContractVersionOfSnapshot,
  deriveRequiredFactsContractVersion,
  isExactRequiredFactSourceRef,
  isRequiredFactsV2,
  requiredFactsFingerprintOfSnapshot,
  validateRequiredFacts,
  validateRequiredFactsV2,
} from './required-facts';

const exactRef = {
  documentVersionId: 'ver-1',
  docKey: 'shipping-policy',
  chunkId: 'chunk-1',
  sectionPath: 'Shipping Timeline',
};

const v2Facts = [
  {
    factId: 'f1',
    factText: '2-4 天',
    essentiality: 'must_have',
    sourceRefs: [exactRef],
  },
  {
    factId: 'f2',
    factText: '偏远地区更久',
    essentiality: 'supporting',
    sourceRefs: [{ docKey: 'shipping-policy' }],
  },
];

const v1Facts = [
  {
    factId: 'f1',
    factText: '2-4 天',
    sourceRefs: [{ chunkId: 'chunk-1', sectionPath: 'Shipping Timeline' }],
  },
];

describe('requiredFacts 契约 v2 校验', () => {
  it('合法 v2 通过结构与 exact 来源校验', () => {
    expect(
      validateRequiredFactsV2(v2Facts, 'requiredFacts', {
        expectedDocIds: ['shipping-policy'],
      }),
    ).toEqual([]);
  });

  it('缺 essentiality / 非法 essentiality 被拦截', () => {
    const missing = validateRequiredFactsV2([
      { ...v2Facts[0], essentiality: undefined },
    ]);
    expect(missing).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'requiredFacts[0].essentiality',
          code: 'required',
        }),
      ]),
    );

    const invalid = validateRequiredFacts([
      { ...v2Facts[0], essentiality: 'optional' },
    ]);
    expect(invalid).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'requiredFacts[0].essentiality',
          code: 'enum',
        }),
      ]),
    );
  });

  it('没有 must_have 被拦截', () => {
    const issues = validateRequiredFactsV2(
      [{ ...v2Facts[1], essentiality: 'supporting' }],
      'requiredFacts',
      { expectedDocIds: ['shipping-policy'] },
    );
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'must_have_required' }),
      ]),
    );
  });

  it('must_have 精确来源缺任一字段被拦截，supporting 只需结构来源', () => {
    const missingSection = validateRequiredFactsV2(
      [
        {
          ...v2Facts[0],
          sourceRefs: [{ ...exactRef, sectionPath: undefined }],
        },
      ],
      'requiredFacts',
      { expectedDocIds: ['shipping-policy'] },
    );
    expect(missingSection).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'requiredFacts[0].sourceRefs',
          code: 'exact_source_required',
        }),
      ]),
    );

    expect(
      validateRequiredFactsV2([v2Facts[1]], 'requiredFacts', {
        expectedDocIds: ['shipping-policy'],
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'must_have_required' }),
      ]),
    );

    expect(
      validateRequiredFactsV2(
        [
          {
            ...v2Facts[1],
            essentiality: 'supporting',
          },
          v2Facts[0],
        ],
        'requiredFacts',
        { expectedDocIds: ['shipping-policy'] },
      ),
    ).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'requiredFacts[0].sourceRefs',
          code: 'exact_source_required',
        }),
      ]),
    );
  });

  it('expectedDocIds 为空或来源越界被拦截', () => {
    const emptyExpected = validateRequiredFactsV2(v2Facts, 'requiredFacts', {
      expectedDocIds: [],
    });
    expect(emptyExpected).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'expectedDocIds',
          code: 'required',
        }),
      ]),
    );

    const outside = validateRequiredFactsV2(v2Facts, 'requiredFacts', {
      expectedDocIds: ['refund-policy'],
    });
    expect(outside).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'doc_not_in_expected_doc_ids',
          reason: expect.stringContaining('shipping-policy'),
        }),
      ]),
    );
  });

  it('v2 拒绝未知事实字段，v1 兼容路径不强制等级', () => {
    const unknown = validateRequiredFactsV2([{ ...v2Facts[0], extra: true }]);
    expect(unknown).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'unknown_field' }),
      ]),
    );

    expect(validateRequiredFacts(v1Facts)).toEqual([]);
    expect(validateRequiredFactsV2(v1Facts)[0]).toEqual(
      expect.objectContaining({
        path: 'requiredFacts[0].essentiality',
        code: 'required',
      }),
    );
  });

  it('精确来源判定要求四项非空', () => {
    expect(isExactRequiredFactSourceRef(exactRef)).toBe(true);
    expect(isExactRequiredFactSourceRef({ ...exactRef, chunkId: '  ' })).toBe(
      false,
    );
  });
});

describe('requiredFacts 契约版本与指纹', () => {
  it('派生契约版本：v2 / legacy / 混合', () => {
    expect(isRequiredFactsV2(v2Facts)).toBe(true);
    expect(deriveRequiredFactsContractVersion(v2Facts)).toBe(
      'required_facts_v2',
    );
    expect(deriveRequiredFactsContractVersion(v1Facts)).toBe('legacy_v1');
    expect(deriveRequiredFactsContractVersion([])).toBe('legacy_v1');

    expect(
      datasetContractVersionOfSnapshot({
        cases: [
          { caseId: 'c1', requiredFacts: v2Facts },
          { caseId: 'c2', requiredFacts: v1Facts },
        ],
      }),
    ).toBe('legacy_v1');
    expect(
      datasetContractVersionOfSnapshot({
        cases: [{ caseId: 'c1', requiredFacts: v2Facts }, { caseId: 'c2' }],
      }),
    ).toBe('required_facts_v2');
    expect(datasetContractVersionOfSnapshot({ cases: [] })).toBe('legacy_v1');
  });

  it('v1 canonical 输出不含 essentiality 且历史指纹不变', () => {
    expect(canonicalRequiredFacts(v1Facts)).toEqual([
      {
        factId: 'f1',
        factText: '2-4 天',
        sourceRefs: [{ chunkId: 'chunk-1', sectionPath: 'Shipping Timeline' }],
      },
    ]);

    const snapshot = {
      cases: [{ caseId: 'c1', requiredFacts: v1Facts }],
    };
    const expected = hashCanonical([
      {
        caseId: 'c1',
        requiredFacts: [
          {
            factId: 'f1',
            factText: '2-4 天',
            sourceRefs: [
              { chunkId: 'chunk-1', sectionPath: 'Shipping Timeline' },
            ],
          },
        ],
      },
    ]);
    expect(requiredFactsFingerprintOfSnapshot(snapshot)).toBe(expected);
  });

  it('v2 指纹随等级与来源变化，来源顺序不影响', () => {
    const base = {
      cases: [{ caseId: 'c1', requiredFacts: v2Facts }],
    };
    const fp = requiredFactsFingerprintOfSnapshot(base);
    expect(fp).toBeTruthy();

    const changedEssentiality = {
      cases: [
        {
          caseId: 'c1',
          requiredFacts: [
            { ...v2Facts[0], essentiality: 'supporting' },
            { ...v2Facts[1], essentiality: 'must_have' },
          ],
        },
      ],
    };
    expect(requiredFactsFingerprintOfSnapshot(changedEssentiality)).not.toBe(
      fp,
    );

    const reorderedRefs = {
      cases: [
        {
          caseId: 'c1',
          requiredFacts: [
            {
              ...v2Facts[0],
              sourceRefs: [
                { docKey: 'shipping-policy', chunkId: 'chunk-1' },
                exactRef,
              ],
            },
            v2Facts[1],
          ],
        },
      ],
    };
    expect(requiredFactsFingerprintOfSnapshot(reorderedRefs)).toBe(
      requiredFactsFingerprintOfSnapshot({
        cases: [
          {
            caseId: 'c1',
            requiredFacts: [
              {
                ...v2Facts[0],
                sourceRefs: [
                  exactRef,
                  { docKey: 'shipping-policy', chunkId: 'chunk-1' },
                ],
              },
              v2Facts[1],
            ],
          },
        ],
      }),
    );

    expect(canonicalRequiredFactsV2(v2Facts)?.[0].essentiality).toBe(
      'must_have',
    );
  });
});
