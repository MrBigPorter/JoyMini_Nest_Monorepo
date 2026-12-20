import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';

const mockDraftDiff = vi.hoisted(() => vi.fn());
const mockPublish = vi.hoisted(() => vi.fn());
const mockListVersions = vi.hoisted(() => vi.fn());
const mockActivate = vi.hoisted(() => vi.fn());
const mockChanges = vi.hoisted(() => vi.fn());

vi.mock('@repo/ui', () => {
  const MockButton = React.forwardRef<
    HTMLButtonElement,
    React.PropsWithChildren<
      React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }
    >
  >(({ children, variant: _variant, ...props }, ref) => (
    <button ref={ref} {...props}>
      {children}
    </button>
  ));
  MockButton.displayName = 'MockButton';
  return { Button: MockButton };
});

vi.mock('@/api', () => ({
  aiQualityApi: {
    getDatasetDraftDiff: (...args: unknown[]) => mockDraftDiff(...args),
    publishDatasetVersion: (...args: unknown[]) => mockPublish(...args),
    listDatasetVersions: (...args: unknown[]) => mockListVersions(...args),
    activateDatasetVersion: (...args: unknown[]) => mockActivate(...args),
    getDatasetVersionChanges: (...args: unknown[]) => mockChanges(...args),
  },
}));

import { DatasetPublishPanel } from '@/components/ai-ops/dataset-governance/DatasetPublishPanel';

const diffWithUnpublished = {
  datasetId: 'ds-1',
  activeVersionId: 'dv-1',
  hasUnpublishedChanges: true,
  unpublishedCount: 3,
  added: [
    {
      caseId: 'c-new',
      externalKey: 'new-1',
      question: '新增题目',
    },
  ],
  modified: [
    {
      caseId: 'c-mod',
      externalKey: 'mod-1',
      question: '修改题目',
      changedFields: ['question', 'expect'],
      fromVersion: 1,
      toVersion: 2,
    },
  ],
  removed: [
    {
      caseId: 'c-del',
      externalKey: 'del-1',
      question: '删除题目',
    },
  ],
  unchanged: 5,
  summary: { added: 1, modified: 1, removed: 1, unchanged: 5 },
};

const v2 = {
  id: 'dv-2',
  datasetId: 'ds-1',
  version: 2,
  contentHash: 'hash2222',
  cases: [],
  createdBy: 'admin',
  createdAt: '2026-12-10T00:00:00.000Z',
  publishReason: '补充回归题',
  createdByName: 'alice',
  changeSummary: {
    baseVersion: 1,
    isFirstVersion: false,
    total: 3,
    added: 1,
    modified: 1,
    removed: 1,
    unchanged: 0,
  },
  latestRun: null,
};
const v1 = {
  id: 'dv-1',
  datasetId: 'ds-1',
  version: 1,
  contentHash: 'hash1111',
  cases: [],
  createdBy: 'admin',
  createdAt: '2026-12-09T00:00:00.000Z',
  publishReason: null,
  createdByName: null,
  changeSummary: {
    baseVersion: null,
    isFirstVersion: true,
    total: 2,
    added: 2,
    modified: 0,
    removed: 0,
    unchanged: 0,
  },
  latestRun: null,
};

describe('DatasetPublishPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDraftDiff.mockResolvedValue(diffWithUnpublished);
    mockPublish.mockResolvedValue({ version: v2, created: true });
    mockListVersions.mockResolvedValue([v2, v1]);
    mockActivate.mockResolvedValue({ id: 'ds-1', name: 'ds' });
    mockChanges.mockResolvedValue({
      versionId: 'dv-2',
      version: 2,
      baseVersion: 1,
      isFirstVersion: false,
      summary: { total: 3, added: 1, modified: 1, removed: 1, unchanged: 0 },
      added: [{ caseId: 'c-new', externalKey: 'new-1', question: '新增题目' }],
      modified: [
        {
          caseId: 'c-mod',
          externalKey: 'mod-1',
          question: '修改题目',
          changedFields: ['question'],
          fromVersion: 1,
          toVersion: 2,
        },
      ],
      removed: [
        { caseId: 'c-del', externalKey: 'del-1', question: '删除题目' },
      ],
      unchanged: 0,
    });
  });

  it('加载并展示草稿未发布提示', async () => {
    render(
      <DatasetPublishPanel datasetId="ds-1" activeVersionId="dv-1" canWrite />,
    );
    await waitFor(() =>
      expect(screen.getByText('草稿未发布 3 条修改')).toBeTruthy(),
    );
    expect(mockDraftDiff).toHaveBeenCalledWith('ds-1');
  });

  it('发布弹窗展示差异摘要，原因必填，成功后回调刷新', async () => {
    const onChanged = vi.fn();
    render(
      <DatasetPublishPanel
        datasetId="ds-1"
        activeVersionId="dv-1"
        canWrite
        onChanged={onChanged}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '发布版本' }));
    await waitFor(() =>
      expect(
        screen.getByRole('dialog', { name: '发布数据集版本' }),
      ).toBeTruthy(),
    );
    expect(screen.getByText(/新增 1/)).toBeTruthy();
    expect(screen.getByText(/修改 1/)).toBeTruthy();
    expect(screen.getByText(/删除 1/)).toBeTruthy();
    expect(screen.getByText('新增题目')).toBeTruthy();
    expect(screen.getByText('修改题目')).toBeTruthy();
    expect(screen.getByText('删除题目')).toBeTruthy();
    expect(screen.getByText(/题干/)).toBeTruthy();
    expect(screen.getByText(/判分条件/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '确认发布' }));
    expect(screen.getByText('请填写发布原因')).toBeTruthy();
    expect(mockPublish).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('发布原因'), {
      target: { value: '首版发布' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认发布' }));
    await waitFor(() =>
      expect(mockPublish).toHaveBeenCalledWith('ds-1', {
        reason: '首版发布',
      }),
    );
    await waitFor(() => expect(screen.getByText(/已发布 v2/)).toBeTruthy());
    expect(onChanged).toHaveBeenCalled();
  });

  it('发布被冻结拒绝时展示后端错误并保留原因输入', async () => {
    mockDraftDiff.mockResolvedValue({
      ...diffWithUnpublished,
      activeVersionId: null,
      unpublishedCount: 1,
      summary: { added: 1, modified: 0, removed: 0, unchanged: 0 },
      modified: [],
      removed: [],
    });
    mockPublish.mockRejectedValueOnce(
      new Error('数据集已冻结（只读），请克隆为新数据集后再修改'),
    );
    render(
      <DatasetPublishPanel datasetId="ds-1" activeVersionId={null} canWrite />,
    );
    fireEvent.click(screen.getByRole('button', { name: '发布版本' }));
    await waitFor(() =>
      expect(
        screen.getByRole('dialog', { name: '发布数据集版本' }),
      ).toBeTruthy(),
    );
    fireEvent.change(screen.getByLabelText('发布原因'), {
      target: { value: '尝试发布' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认发布' }));
    await waitFor(() =>
      expect(
        screen.getByText(/数据集已冻结（只读），请克隆为新数据集后再修改/),
      ).toBeTruthy(),
    );
    expect((screen.getByLabelText('发布原因') as HTMLInputElement).value).toBe(
      '尝试发布',
    );
  });

  it('发布校验失败时展示字段级错误（用例/事实/路径/原因/code）', async () => {
    mockPublish.mockRejectedValueOnce({
      response: {
        data: {
          message: '发布校验失败：required_facts_v2_invalid（2 条）',
          issues: [
            {
              caseId: 'case-refund',
              factId: 'fact-1',
              field: 'sourceRefs',
              path: 'requiredFacts[0].sourceRefs[0]',
              code: 'exact_source_incomplete',
              reason: 'must_have 事实精确来源缺少 chunkId',
            },
            {
              caseId: 'case-shipping',
              field: 'requiredFacts',
              path: 'requiredFacts',
              code: 'must_have_required',
              reason: '至少需要一条 essentiality=must_have 的事实',
            },
          ],
        },
      },
    });
    render(
      <DatasetPublishPanel datasetId="ds-1" activeVersionId="dv-1" canWrite />,
    );
    fireEvent.click(screen.getByRole('button', { name: '发布版本' }));
    fireEvent.change(await screen.findByLabelText('发布原因'), {
      target: { value: '校验失败演示' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认发布' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      '发布校验失败：required_facts_v2_invalid（2 条）',
    );
    const list = screen.getByTestId('publish-field-errors');
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('用例 case-refund');
    expect(items[0].textContent).toContain('事实 fact-1');
    expect(items[0].textContent).toContain(
      '字段 requiredFacts[0].sourceRefs[0]',
    );
    expect(items[0].textContent).toContain(
      'must_have 事实精确来源缺少 chunkId',
    );
    expect(items[0].textContent).toContain('exact_source_incomplete');
    expect(items[1].textContent).toContain('用例 case-shipping');
    expect(items[1].textContent).not.toContain(' · 事实 ');
    expect(items[1].textContent).toContain('字段 requiredFacts');
    expect(items[1].textContent).toContain('must_have_required');
    expect((screen.getByLabelText('发布原因') as HTMLInputElement).value).toBe(
      '校验失败演示',
    );
  });

  it('版本历史展示变更、发布信息与运行指标，并可展开明细', async () => {
    const failedRunVersion = {
      ...v2,
      id: 'dv-3',
      version: 3,
      changeSummary: {
        baseVersion: 2,
        isFirstVersion: false,
        total: 4,
        added: 1,
        modified: 1,
        removed: 1,
        unchanged: 1,
      },
      publishReason: null,
      createdByName: null,
      latestRun: {
        id: 'run-1',
        mode: 'EXTERNAL',
        scope: 'full',
        isBaseline: true,
        metricFamily: 'answer_accuracy-v3',
        judgeModel: 'deepseek-chat',
        judgeVendor: 'deepseek',
        judgeSpecVersion: 'judge-v1',
        judgePromptHash: 'abcdef1234567890',
        metricSpecVersion: 'metric-v3',
        codeVersion: 'sha-abc',
        variableMappingVersionId: 'map-1',
        knowledgeFingerprint: 'kp-1',
        startedAt: '2026-12-16T10:00:00.000Z',
        finishedAt: '2026-12-16T10:10:00.000Z',
        metrics: {
          rateKind: 'accuracy',
          rate: 0.8,
          judgedCases: 8,
          coverage: 1,
          correct: 7,
          incorrect: 1,
          judgeError: 0,
        },
      },
    };
    const internalRunVersion = {
      ...v1,
      id: 'dv-0',
      version: 0,
      latestRun: {
        id: 'run-2',
        mode: 'LIVE',
        scope: null,
        isBaseline: false,
        metricFamily: 'verdict3',
        judgeModel: null,
        judgeVendor: null,
        judgeSpecVersion: null,
        judgePromptHash: null,
        metricSpecVersion: null,
        codeVersion: null,
        variableMappingVersionId: null,
        knowledgeFingerprint: null,
        startedAt: '2026-12-15T10:00:00.000Z',
        finishedAt: null,
        metrics: {
          rateKind: 'passRate',
          rate: 0.75,
          validPassRate: 0.8,
          judged: 8,
          total: 10,
          judgeErrorRate: 0.1,
          executionErrorRate: 0,
        },
      },
    };
    mockListVersions.mockResolvedValue([
      failedRunVersion,
      v2,
      v1,
      internalRunVersion,
    ]);
    render(
      <DatasetPublishPanel datasetId="ds-1" activeVersionId="dv-2" canWrite />,
    );
    fireEvent.click(screen.getByRole('button', { name: '数据集版本历史' }));
    await screen.findByText('当前激活版本');

    const externalItem = screen.getByTestId('dataset-version-3');
    expect(within(externalItem).getByText('相对 v2：+1 ~1 -1')).toBeTruthy();
    expect(within(externalItem).getByText('发布原因：未填写')).toBeTruthy();
    expect(within(externalItem).getByText('发布人：未记录')).toBeTruthy();
    expect(within(externalItem).getByText('指标：准确率 80.0%')).toBeTruthy();
    expect(
      within(externalItem).getByText(/判定 8 条 · 覆盖率 100.0%/),
    ).toBeTruthy();
    expect(within(externalItem).getByText(/deepseek-chat/)).toBeTruthy();
    expect(within(externalItem).getByText(/abcdef12/)).toBeTruthy();

    const activeItem = screen.getByTestId('dataset-version-2');
    expect(within(activeItem).getByText('发布原因：补充回归题')).toBeTruthy();
    expect(within(activeItem).getByText('发布人：alice')).toBeTruthy();
    expect(within(activeItem).getByText('未评测')).toBeTruthy();

    const firstItem = screen.getByTestId('dataset-version-1');
    expect(within(firstItem).getByText('首版 · 2 条用例')).toBeTruthy();

    const internalItem = screen.getByTestId('dataset-version-0');
    expect(within(internalItem).getByText('指标：通过率 75.0%')).toBeTruthy();
    expect(within(internalItem).getByText(/判过 8 \/ 共 10 条/)).toBeTruthy();
    expect(within(internalItem).getAllByText(/未记录/).length).toBeGreaterThan(
      0,
    );

    fireEvent.click(
      within(activeItem).getByRole('button', { name: '查看变更明细' }),
    );
    await waitFor(() =>
      expect(mockChanges).toHaveBeenCalledWith('ds-1', 'dv-2'),
    );
    const expanded = await within(activeItem).findByText('新增题目');
    expect(expanded).toBeTruthy();
    expect(within(activeItem).getByText('修改题目')).toBeTruthy();
    expect(within(activeItem).getByText(/字段：题干/)).toBeTruthy();
    expect(within(activeItem).getByText('删除题目')).toBeTruthy();
  });

  it('回滚先确认：展示目标与当前摘要，确认才调用并携带原因', async () => {
    const onChanged = vi.fn();
    render(
      <DatasetPublishPanel
        datasetId="ds-1"
        activeVersionId="dv-2"
        canWrite
        onChanged={onChanged}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '数据集版本历史' }));
    await waitFor(() => expect(mockListVersions).toHaveBeenCalledWith('ds-1'));
    expect(await screen.findByText(/v2/)).toBeTruthy();
    expect(screen.getByText('当前激活版本')).toBeTruthy();
    const rollbackButtons = screen.getAllByRole('button', {
      name: '回滚到此版本',
    });
    expect(rollbackButtons).toHaveLength(1);

    fireEvent.click(rollbackButtons[0]);
    expect(mockActivate).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: '确认回滚数据集版本' });
    expect(within(dialog).getByText('确认回滚到 v1')).toBeTruthy();
    expect(within(dialog).getByText('首版 · 2 条用例')).toBeTruthy();
    expect(within(dialog).getByText('相对 v1：+1 ~1 -1')).toBeTruthy();
    expect(within(dialog).getAllByText('未评测').length).toBeGreaterThan(0);

    fireEvent.change(within(dialog).getByLabelText('回滚原因（可选）'), {
      target: { value: '回滚到稳定版' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认回滚' }));

    await waitFor(() =>
      expect(mockActivate).toHaveBeenCalledWith('ds-1', 'dv-1', {
        reason: '回滚到稳定版',
      }),
    );
    await waitFor(() => expect(screen.getByText(/已回滚到 v1/)).toBeTruthy());
    expect(onChanged).toHaveBeenCalled();
  });

  it('取消回滚不调用激活接口且关闭确认', async () => {
    render(
      <DatasetPublishPanel datasetId="ds-1" activeVersionId="dv-2" canWrite />,
    );
    fireEvent.click(screen.getByRole('button', { name: '数据集版本历史' }));
    await waitFor(() => expect(mockListVersions).toHaveBeenCalled());
    const rollbackButton = await screen.findByRole('button', {
      name: '回滚到此版本',
    });
    fireEvent.click(rollbackButton);
    const dialog = screen.getByRole('dialog', { name: '确认回滚数据集版本' });
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));

    expect(
      screen.queryByRole('dialog', { name: '确认回滚数据集版本' }),
    ).toBeNull();
    expect(mockActivate).not.toHaveBeenCalled();
  });

  it('只读数据集展示冻结提示并隐藏发布与回滚', async () => {
    render(
      <DatasetPublishPanel
        datasetId="ds-1"
        activeVersionId="dv-2"
        canWrite
        readOnly
        readOnlyReason="数据集已冻结（只读），请克隆为新数据集后再修改"
      />,
    );
    expect(
      screen.getByText(/数据集已冻结（只读），请克隆为新数据集后再修改/),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: '发布版本' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '数据集版本历史' }));
    await waitFor(() => expect(mockListVersions).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: '回滚到此版本' })).toBeNull();
  });

  it('面板与发布弹窗使用主题样式类，不含硬编码内联样式', async () => {
    render(
      <DatasetPublishPanel datasetId="ds-1" activeVersionId="dv-1" canWrite />,
    );
    const panel = screen.getByTestId('dataset-publish-panel');
    expect(panel.className).toContain('dark:bg-gray-900');
    expect(panel.className).toContain('dark:border-white/10');
    expect(panel.querySelectorAll('[style]')).toHaveLength(0);

    const unpublished = await screen.findByText('草稿未发布 3 条修改');
    expect(unpublished.className).toContain('amber');
    expect(unpublished.className).toContain('dark:');

    fireEvent.click(screen.getByRole('button', { name: '发布版本' }));
    const dialog = await screen.findByRole('dialog', {
      name: '发布数据集版本',
    });
    expect(dialog.className).toContain('dark:bg-gray-900');
    expect(dialog.className).toContain('dark:border-white/10');
    expect(dialog.querySelectorAll('[style]')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '确认发布' }));
    const error = screen.getByText('请填写发布原因');
    expect(error.getAttribute('role')).toBe('alert');
    expect(error.className).toContain('red');
    expect(error.className).toContain('dark:');

    fireEvent.change(screen.getByLabelText('发布原因'), {
      target: { value: '首版发布' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认发布' }));
    const success = await screen.findByText(/已发布 v2/);
    expect(success.className).toContain('emerald');
    expect(success.className).toContain('dark:');
  });

  it('只读提示与版本历史使用区分主题色与深色变体，不叠加内联边框', async () => {
    render(
      <DatasetPublishPanel
        datasetId="ds-1"
        activeVersionId="dv-2"
        canWrite
        readOnly
        readOnlyReason="数据集已冻结（只读），请克隆为新数据集后再修改"
      />,
    );
    const panel = screen.getByTestId('dataset-publish-panel');
    const reason = screen.getByText(
      /数据集已冻结（只读），请克隆为新数据集后再修改/,
    );
    expect(reason.className).toContain('amber');
    expect(reason.className).toContain('dark:');

    fireEvent.click(screen.getByRole('button', { name: '数据集版本历史' }));
    const history = await screen.findByTestId('dataset-version-history');
    expect(history.className).toContain('dark:border-white/10');
    await screen.findByText('当前激活版本');
    const active = screen.getByText('当前激活版本');
    expect(active.className).toContain('emerald');
    expect(active.className).toContain('dark:');
    expect(panel.querySelectorAll('[style]')).toHaveLength(0);
  });
});
