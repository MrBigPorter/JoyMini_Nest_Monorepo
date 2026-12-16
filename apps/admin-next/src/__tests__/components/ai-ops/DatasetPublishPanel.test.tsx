import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockDraftDiff = vi.hoisted(() => vi.fn());
const mockPublish = vi.hoisted(() => vi.fn());
const mockListVersions = vi.hoisted(() => vi.fn());
const mockActivate = vi.hoisted(() => vi.fn());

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
};
const v1 = {
  id: 'dv-1',
  datasetId: 'ds-1',
  version: 1,
  contentHash: 'hash1111',
  cases: [],
  createdBy: 'admin',
  createdAt: '2026-12-09T00:00:00.000Z',
};

describe('DatasetPublishPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDraftDiff.mockResolvedValue(diffWithUnpublished);
    mockPublish.mockResolvedValue({ version: v2, created: true });
    mockListVersions.mockResolvedValue([v2, v1]);
    mockActivate.mockResolvedValue({ id: 'ds-1', name: 'ds' });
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

  it('版本历史展示并支持回滚', async () => {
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
    await waitFor(() =>
      expect(mockActivate).toHaveBeenCalledWith('ds-1', 'dv-1'),
    );
    await waitFor(() => expect(screen.getByText(/已回滚到 v1/)).toBeTruthy());
    expect(onChanged).toHaveBeenCalled();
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
