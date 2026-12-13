import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('@repo/ui', () => {
  const MockButton = React.forwardRef<
    HTMLButtonElement,
    React.PropsWithChildren<{ onClick?: () => void }>
  >(({ children, onClick }, ref) => (
    <button ref={ref} onClick={onClick}>
      {children}
    </button>
  ));
  MockButton.displayName = 'MockButton';
  return { Button: MockButton };
});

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

  it('有筛选的空态区分文案并给出清除入口', () => {
    const onClearFilters = vi.fn();
    render(
      <AuditTimeline
        entries={[]}
        onSelect={() => {}}
        emptyText="没有符合筛选条件的记录"
        onClearFilters={onClearFilters}
      />,
    );

    expect(screen.getByText('没有符合筛选条件的记录')).toBeTruthy();
    fireEvent.click(screen.getByText('清除筛选'));
    expect(onClearFilters).toHaveBeenCalledTimes(1);
  });

  it('首次加载展示加载文案', () => {
    render(<AuditTimeline entries={[]} loading onSelect={() => {}} />);
    expect(screen.getByText('正在加载审计记录…')).toBeTruthy();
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

  it('版本类模块的裸数字显示为 vN', () => {
    render(<AuditTimeline entries={[entry]} onSelect={() => {}} />);
    expect(screen.getByText('v3 → v2')).toBeTruthy();
  });

  it('原值相同显示无变更', () => {
    render(
      <AuditTimeline
        entries={[
          {
            ...entry,
            module: 'ai-support-chat',
            action: 'close',
            from: 'status=2',
            to: 'status=2',
          },
        ]}
        onSelect={() => {}}
      />,
    );
    expect(screen.getByText('无变更')).toBeTruthy();
  });

  it('整份配置 JSON 显示为摘要而不是原文', () => {
    const from = JSON.stringify([{ key: 'budget' }, { key: 'recipient' }]);
    const to = JSON.stringify([
      { key: 'budget' },
      { key: 'recipient' },
      { key: 'deadline' },
    ]);
    render(
      <AuditTimeline
        entries={[{ ...entry, module: 'ai-config', from, to }]}
        onSelect={() => {}}
      />,
    );

    expect(screen.getByText('数组(2 项) → 数组(3 项)')).toBeTruthy();
    expect(screen.queryByText(from)).toBeNull();
  });

  it('对象 JSON 与超长文本同样收敛为摘要', () => {
    const obj = JSON.stringify({ a: 1, b: 2 });
    const longText = 'x'.repeat(120);
    render(
      <AuditTimeline
        entries={[
          {
            ...entry,
            id: 'log-obj',
            module: 'ai-config',
            from: obj,
            to: longText,
          },
        ]}
        onSelect={() => {}}
      />,
    );

    expect(screen.getByText(`对象(2 键) → ${'x'.repeat(80)}…`)).toBeTruthy();
    expect(screen.queryByText(obj)).toBeNull();
  });

  it('原因命中测试规则时加测试 badge，但不过滤记录', () => {
    render(
      <AuditTimeline
        entries={[{ ...entry, reason: 'e2e: rotate conversation' }]}
        onSelect={() => {}}
      />,
    );

    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('测试')).toBeTruthy();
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
    expect(button.textContent).toContain('v3 → v2');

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

  it('展示 actor/action/target/from-to/reason/requestId 与来源', () => {
    render(<AuditDetailDrawer entry={entry} onClose={() => {}} />);

    const dialog = screen.getByRole('dialog', { name: '审计详情' });
    expect(dialog.textContent).toContain('porter');
    expect(dialog.textContent).toContain('admin-1');
    expect(dialog.textContent).toContain('回滚');
    expect(dialog.textContent).toContain('prompt-1');
    expect(dialog.textContent).toContain('v3 → v2');
    expect(dialog.textContent).toContain('3 → 2');
    expect(dialog.textContent).toContain('manual-rollback');
    expect(dialog.textContent).toContain('req-1');
    expect(dialog.textContent).toContain('操作日志');
  });

  it('测试原因在标题旁加测试 badge', () => {
    render(
      <AuditDetailDrawer
        entry={{ ...entry, reason: 'local smoke cleanup' }}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText('测试')).toBeTruthy();
  });

  it('点击关闭按钮、遮罩或按 Esc 关闭抽屉', () => {
    const onClose = vi.fn();
    const { container } = render(
      <AuditDetailDrawer entry={entry} onClose={onClose} />,
    );

    fireEvent.click(screen.getByText('关闭'));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(container.firstChild as Element);
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
