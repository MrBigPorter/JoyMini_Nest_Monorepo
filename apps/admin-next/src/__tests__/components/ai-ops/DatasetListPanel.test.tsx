import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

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

import { DatasetListPanel } from '@/components/ai-ops/dataset-governance/DatasetListPanel';

const datasets = [
  {
    id: 'ds-kb',
    name: 'golden-kb',
    description: 'RAG 主集',
    createdBy: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-15T08:00:00.000Z',
    activeVersionId: 'dv-2',
    activeVersion: { id: 'dv-2', version: 2, contentHash: 'abc123' },
    hasUnpublishedChanges: true,
    unpublishedCount: 3,
    governance: {
      purpose: 'rag',
      status: 'active',
      owner: 'qa',
      frozen: false,
      system: false,
      canonicalFor: 'rag-e2e',
      category: 'canonical',
    },
    metadata: { canonicalFor: 'rag-e2e' },
    _count: { cases: 195, runs: 4 },
  },
  {
    id: 'ds-holdout',
    name: 'intent-holdout',
    description: '留出集',
    createdBy: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-10T08:00:00.000Z',
    activeVersionId: 'dv-h1',
    activeVersion: { id: 'dv-h1', version: 1 },
    governance: {
      purpose: 'intent',
      status: 'frozen',
      owner: 'qa',
      frozen: true,
      system: false,
      canonicalFor: null,
      category: 'frozen',
    },
    metadata: { frozen: true },
    _count: { cases: 50, runs: 1 },
  },
  {
    id: 'ds-old',
    name: 'legacy-set',
    description: null,
    createdBy: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-02T08:00:00.000Z',
    metadata: { status: 'archived' },
    _count: { cases: 3, runs: 0 },
  },
  {
    id: 'ds-custom',
    name: 'qa-custom',
    description: '临时验收',
    createdBy: null,
    createdAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-03T08:00:00.000Z',
    metadata: { purpose: 'task', owner: 'porter' },
    _count: { cases: 7, runs: 2 },
  },
  {
    id: 'ds-e2e',
    name: 'e2e:abc123',
    description: null,
    createdBy: null,
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T08:00:00.000Z',
    metadata: null,
    _count: { cases: 1, runs: 0 },
  },
] as any[];

describe('DatasetListPanel', () => {
  it('使用内页 Tab 按分类切换，默认主评测集，系统集只在系统 Tab 展示', () => {
    render(<DatasetListPanel datasets={datasets} onSelect={() => {}} />);

    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      '主评测集（1）',
      '冻结集（只读）（1）',
      '普通数据集（1）',
      '归档数据集（1）',
      '系统数据集（1）',
    ]);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('button', { name: /golden-kb/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /intent-holdout/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /e2e:abc123/ })).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: '系统数据集（1）' }));
    expect(
      screen
        .getByRole('tab', { name: '系统数据集（1）' })
        .getAttribute('aria-selected'),
    ).toBe('true');
    expect(screen.getByRole('button', { name: /e2e:abc123/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /golden-kb/ })).toBeNull();
    expect(screen.queryByText('展开系统数据集')).toBeNull();
  });

  it('展示治理状态、版本、草稿与计数信息', () => {
    render(<DatasetListPanel datasets={datasets} onSelect={() => {}} />);

    const kb = screen.getByRole('button', { name: /golden-kb/ });
    expect(kb.textContent).toContain('v2');
    expect(kb.textContent).toContain('195');
    expect(kb.textContent).toContain('草稿未发布 3 条');
    expect(kb.textContent).toContain('主评测集');

    fireEvent.click(screen.getByRole('tab', { name: '冻结集（只读）（1）' }));
    const holdout = screen.getByRole('button', { name: /intent-holdout/ });
    expect(holdout.textContent).toContain('冻结');
    expect(holdout.textContent).toContain('只读');
  });

  it('支持搜索并只在当前 Tab 内过滤', () => {
    render(<DatasetListPanel datasets={datasets} onSelect={() => {}} />);

    fireEvent.change(screen.getByLabelText('搜索数据集'), {
      target: { value: 'golden' },
    });
    expect(screen.getByRole('button', { name: /golden-kb/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /qa-custom/ })).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: '普通数据集（1）' }));
    expect(screen.getByLabelText('搜索数据集')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('搜索数据集'), {
      target: { value: '不存在' },
    });
    expect(screen.queryByRole('button', { name: /qa-custom/ })).toBeNull();
    expect(screen.getByText('没有符合条件的数据集')).toBeTruthy();
  });

  it('点击数据集触发选择', () => {
    const onSelect = vi.fn();
    render(<DatasetListPanel datasets={datasets} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('tab', { name: '普通数据集（1）' }));
    fireEvent.click(screen.getByRole('button', { name: /qa-custom/ }));
    expect(onSelect).toHaveBeenCalledWith('ds-custom');
  });

  function makeActiveDatasets(count: number) {
    return Array.from({ length: count }, (_, index) => ({
      id: `ds-page-${index + 1}`,
      name: `分页数据集 ${String(index + 1).padStart(2, '0')}`,
      description: null,
      createdBy: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-15T08:00:00.000Z',
      metadata: { purpose: 'qa' },
      _count: { cases: 1, runs: 0 },
    })) as any[];
  }

  it('分类内每页 10 条：展示页码总数并支持上一页/下一页', () => {
    render(
      <DatasetListPanel
        datasets={makeActiveDatasets(12)}
        onSelect={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('tab', { name: '普通数据集（12）' }));

    expect(screen.getByText('第 1 / 2 页 · 共 12 个')).toBeTruthy();
    expect(screen.getByRole('button', { name: /分页数据集 01/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /分页数据集 10/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /分页数据集 11/ })).toBeNull();
    expect(
      (
        screen.getByRole('button', {
          name: '数据集上一页',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole('button', {
          name: '数据集下一页',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '数据集下一页' }));

    expect(screen.getByText('第 2 / 2 页 · 共 12 个')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /分页数据集 01/ })).toBeNull();
    expect(screen.getByRole('button', { name: /分页数据集 11/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /分页数据集 12/ })).toBeTruthy();
    expect(
      (
        screen.getByRole('button', {
          name: '数据集下一页',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '数据集上一页' }));
    expect(screen.getByText('第 1 / 2 页 · 共 12 个')).toBeTruthy();
  });

  it('在第 2 页搜索或切换分类时重置回第 1 页', () => {
    render(
      <DatasetListPanel
        datasets={makeActiveDatasets(12)}
        onSelect={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('tab', { name: '普通数据集（12）' }));
    fireEvent.click(screen.getByRole('button', { name: '数据集下一页' }));
    expect(screen.getByText('第 2 / 2 页 · 共 12 个')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('搜索数据集'), {
      target: { value: '01' },
    });
    expect(screen.getByText('第 1 / 1 页 · 共 1 个')).toBeTruthy();
    expect(screen.getByRole('button', { name: /分页数据集 01/ })).toBeTruthy();
  });

  it('数据量减少导致当前页越界时自动回退到最后一个有效页', () => {
    const { rerender } = render(
      <DatasetListPanel
        datasets={makeActiveDatasets(11)}
        onSelect={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('tab', { name: '普通数据集（11）' }));
    fireEvent.click(screen.getByRole('button', { name: '数据集下一页' }));
    expect(screen.getByRole('button', { name: /分页数据集 11/ })).toBeTruthy();

    rerender(
      <DatasetListPanel
        datasets={makeActiveDatasets(10)}
        onSelect={() => {}}
      />,
    );

    expect(screen.getByText('第 1 / 1 页 · 共 10 个')).toBeTruthy();
    expect(screen.getByRole('button', { name: /分页数据集 01/ })).toBeTruthy();
    expect(screen.queryByText('没有符合条件的数据集')).toBeNull();
  });
});
