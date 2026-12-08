import React from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('next/image', () => ({
  default: (props: React.ImgHTMLAttributes<HTMLImageElement>) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img {...props} alt={props.alt ?? ''} />
  ),
}));

import { Sidebar } from '@/components/layout/Sidebar';
import { useAuthStore } from '@/store/useAuthStore';

function setRole(role: string) {
  useAuthStore.setState({
    userInfo: {
      id: 'admin-1',
      userId: 'admin-1',
      username: 'tester',
      realName: 'Tester',
      role,
    } as never,
  });
}

function renderSidebar() {
  return render(
    <Sidebar mobileOpen={false} onMobileCloseAction={() => undefined} />,
  );
}

describe('Sidebar 角色可见性', () => {
  afterEach(() => {
    cleanup();
    useAuthStore.setState({ userInfo: null });
  });

  it('VIEWER 的工程组只剩配置中心', () => {
    setRole('VIEWER');
    renderSidebar();

    // 配置中心读权限对所有角色开放，因此组头仍在，但组内只有它。
    expect(screen.getByText('AI Operations · 工程')).toBeInTheDocument();
    expect(
      document.querySelector('a[href="/ai-ops/config"]'),
    ).toBeInTheDocument();
    expect(document.querySelector('a[href="/ai-ops/memory"]')).toBeNull();
    expect(document.querySelector('a[href="/ai-ops/runtime"]')).toBeNull();
    expect(screen.getByText('AI Operations · 业务')).toBeInTheDocument();
    expect(screen.getByText('AI Operations · 今日')).toBeInTheDocument();
  });

  it('EDITOR 看不到 AI Operations 业务页，但保留配置中心', () => {
    setRole('EDITOR');
    renderSidebar();

    expect(screen.getByText('AI Operations · 工程')).toBeInTheDocument();
    expect(
      document.querySelector('a[href="/ai-ops/config"]'),
    ).toBeInTheDocument();
    expect(screen.queryByText('AI Operations · 业务')).toBeNull();
    expect(screen.queryByText('AI Operations · 今日')).toBeNull();
  });

  it('ADMIN 可以看到工程组', () => {
    setRole('ADMIN');
    renderSidebar();

    expect(screen.getByText('AI Operations · 工程')).toBeInTheDocument();
  });

  it('角色未加载时只显示配置中心，不闪现工程页', () => {
    useAuthStore.setState({ userInfo: null });
    renderSidebar();

    expect(screen.getByText('AI Operations · 工程')).toBeInTheDocument();
    expect(
      document.querySelector('a[href="/ai-ops/config"]'),
    ).toBeInTheDocument();
    expect(document.querySelector('a[href="/ai-ops/memory"]')).toBeNull();
  });
});
