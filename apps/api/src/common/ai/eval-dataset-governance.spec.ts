import {
  datasetGovernance,
  isDatasetFrozen,
  normalizeDatasetMetadata,
} from './eval-dataset-governance';

describe('eval dataset governance', () => {
  it('旧数据 null 按 active 规范化并保留未知键', () => {
    expect(
      normalizeDatasetMetadata({ custom: 'keep', purpose: ' rag ' }, 'golden-kb'),
    ).toMatchObject({
      custom: 'keep',
      purpose: 'rag',
      status: 'active',
      frozen: false,
      system: false,
    });
    expect(normalizeDatasetMetadata(null)).toMatchObject({
      status: 'active',
      frozen: false,
      system: false,
    });
  });

  it('frozen=true 与 status=frozen 任一命中即冻结', () => {
    expect(isDatasetFrozen({ frozen: true, status: 'active' })).toBe(true);
    expect(isDatasetFrozen({ status: 'frozen' })).toBe(true);
    expect(isDatasetFrozen({ status: 'active', frozen: false })).toBe(false);
    expect(isDatasetFrozen(null)).toBe(false);
  });

  it('e2e 前缀标记为系统数据集并优先分组', () => {
    const governance = datasetGovernance({
      name: 'E2E:abc',
      metadata: { frozen: true },
    });
    expect(governance.system).toBe(true);
    expect(governance.category).toBe('system');
  });

  it('按规范主集/冻结/归档/活跃分类', () => {
    expect(
      datasetGovernance({
        name: 'golden-kb',
        metadata: { canonicalFor: 'rag-e2e' },
      }).category,
    ).toBe('canonical');
    expect(
      datasetGovernance({ name: 'intent-holdout', metadata: { frozen: true } })
        .category,
    ).toBe('frozen');
    expect(
      datasetGovernance({ name: 'old', metadata: { status: 'archived' } })
        .category,
    ).toBe('archived');
    expect(datasetGovernance({ name: 'new', metadata: null }).category).toBe(
      'active',
    );
  });
});
