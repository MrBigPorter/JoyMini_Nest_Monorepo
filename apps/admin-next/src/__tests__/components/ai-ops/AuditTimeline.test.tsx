import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('@repo/ui', () => ({
  Button: ({
    children,
    onClick,
  }: React.PropsWithChildren<{ onClick?: () => void }>) => (
    <button onClick={onClick}>{children}</button>
  ),
}));

import { AuditTimeline } from '@/components/ai-ops/AuditTimeline';
import { AuditDetailDrawer } from '@/components/ai-ops/AuditDetailDrawer';

const entry = {
  id: 'log-1',
  createdAt: '2026-12-05T10:00:00.000Z',
  actorName: 'porter',
  actorId: 'admin-1',
  module: 'ai-prompt',
  action: 'rollback',
  target: 'prompt-1',
  from: 3,
  to: 2,
  reason: 'manual-rollback',
  requestId: 'req-1',
  source: 'operation-log',
  details: null,
};

describe('AuditTimeline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('空态给出提示且不渲染列表', () => {
    render(<AuditTimeline entries={[]} onSelect={() => {}} />);

    expect(screen.getByText('暂无审计记录')).toBeTruthy();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('未知 module 回退原始值，不隐藏记录', () => {
    render(
      <AuditTimeline
        entries={[{ ...entry, module: 'ai-unknown-x' }]}
        onSelect={() => {}}
      />,
    );

    expect(screen.getByText('ai-unknown-x')).toBeTruthy();
    expect(screen.getByText('回滚')).toBeTruthy();
  });

  it('点击条目回传所选记录并标记展开', () => {
    const onSelect = vi.fn();
    render(
      <AuditTimeline
        entries={[entry]}
        selectedId="log-1"
        onSelect={onSelect}
      />,
    );

    const button = screen.getByRole('button', { expanded: true });
    expect(button.textContent).toContain('porter');
    expect(button.textContent).toContain('3 → 2');

    fireEvent.click(button);
    expect(onSelect).toHaveBeenCalledWith(entry);
  });
});

describe('AuditDetailDrawer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('未选中记录时不渲染', () => {
    render(<AuditDetailDrawer entry={null} onClose={() => {}} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('展示 actor/action/target/from-to/reason/requestId 与时间', () => {
    render(<AuditDetailDrawer entry={entry} onClose={() => {}} />);

    const dialog = screen.getByRole('dialog', { name: '审计详情' });
    expect(dialog.textContent).toContain('porter');
    expect(dialog.textContent).toContain('admin-1');
    expect(dialog.textContent).toContain('回滚');
    expect(dialog.textContent).toContain('prompt-1');
    expect(dialog.textContent).toContain('3 → 2');
    expect(dialog.textContent).toContain('manual-rollback');
    expect(dialog.textContent).toContain('req-1');
  });

  it('点击关闭按钮或遮罩关闭抽屉', () => {
    const onClose = vi.fn();
    const { container } = render(
      <AuditDetailDrawer entry={entry} onClose={onClose} />,
    );

    fireEvent.click(screen.getByText('关闭'));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(container.firstChild as Element);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
