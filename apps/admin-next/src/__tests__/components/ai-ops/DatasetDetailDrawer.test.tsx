import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DatasetDetailDrawer } from '@/components/ai-ops/dataset-governance/DatasetDetailDrawer';

const tabs = [
  { key: 'overview', label: '概览', content: <div>概览内容</div> },
  { key: 'cases', label: '用例', content: <div>用例内容</div> },
  { key: 'import', label: '导入', content: <div>导入内容</div> },
  { key: 'publish', label: '发布与版本', content: <div>发布内容</div> },
];

describe('DatasetDetailDrawer', () => {
  it('renders nothing while closed', () => {
    render(
      <DatasetDetailDrawer
        open={false}
        title="golden-kb"
        tabs={tabs}
        onClose={vi.fn()}
      />,
    );

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens with overview tab selected and switches tabs on click', () => {
    render(
      <DatasetDetailDrawer
        open
        title="golden-kb"
        tabs={tabs}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByRole('dialog', { name: 'golden-kb' })).toBeTruthy();
    expect(
      screen.getByRole('tab', { name: '概览' }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(screen.getByText('概览内容')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: '用例' }));

    expect(
      screen.getByRole('tab', { name: '用例' }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(
      screen.getByRole('tab', { name: '概览' }).getAttribute('aria-selected'),
    ).toBe('false');
  });

  it('closes on Escape, overlay click, and close button without closing on panel click', () => {
    const onClose = vi.fn();
    render(
      <DatasetDetailDrawer
        open
        title="golden-kb"
        tabs={tabs}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole('dialog'));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '关闭数据集详情' }));
    expect(onClose).toHaveBeenCalledTimes(2);

    const overlay = screen.getByRole('presentation');
    fireEvent.click(overlay);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('resets to overview when reopened or when the dataset changes', () => {
    const { rerender } = render(
      <DatasetDetailDrawer
        open
        title="golden-kb"
        tabs={tabs}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('tab', { name: '用例' }));

    rerender(
      <DatasetDetailDrawer
        open
        title="intent-golden"
        tabs={tabs}
        onClose={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('tab', { name: '概览' }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(
      screen.getByRole('tab', { name: '用例' }).getAttribute('aria-selected'),
    ).toBe('false');
  });
});
