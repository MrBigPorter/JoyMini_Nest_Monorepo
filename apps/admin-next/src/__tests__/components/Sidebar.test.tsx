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

  it('VIEWER 的故障排查组只剩配置中心，运营组仍在', () => {
    setRole('VIEWER');
    renderSidebar();

    // 配置中心读权限对所有角色开放，因此组头仍在，但组内只有它。
    expect(screen.getByText('质量工作台 · 故障排查')).toBeInTheDocument();
    expect(
      document.querySelector('a[href="/ai-ops/config"]'),
    ).toBeInTheDocument();
    expect(document.querySelector('a[href="/ai-ops/memory"]')).toBeNull();
    expect(document.querySelector('a[href="/ai-ops/runtime"]')).toBeNull();
    expect(screen.getByText('质量工作台 · 每天')).toBeInTheDocument();
    expect(screen.getByText('质量工作台 · 从这里开始')).toBeInTheDocument();
  });

  it('EDITOR 看不到运营与发版页，但保留配置中心与知识维护', () => {
    setRole('EDITOR');
    renderSidebar();

    expect(screen.getByText('质量工作台 · 故障排查')).toBeInTheDocument();
    expect(
      document.querySelector('a[href="/ai-ops/config"]'),
    ).toBeInTheDocument();
    expect(screen.queryByText('质量工作台 · 每天')).toBeNull();
    expect(screen.queryByText('质量工作台 · 每次发版')).toBeNull();
    expect(screen.queryByText('质量工作台 · 从这里开始')).toBeNull();
    expect(screen.getByText('质量工作台 · 知识维护')).toBeInTheDocument();
  });

  it('ADMIN 可以看到全部五个分区', () => {
    setRole('ADMIN');
    renderSidebar();

    expect(screen.getByText('质量工作台 · 从这里开始')).toBeInTheDocument();
    expect(screen.getByText('质量工作台 · 每天')).toBeInTheDocument();
    expect(screen.getByText('质量工作台 · 每次发版')).toBeInTheDocument();
    expect(screen.getByText('质量工作台 · 知识维护')).toBeInTheDocument();
    expect(screen.getByText('质量工作台 · 故障排查')).toBeInTheDocument();
  });

  it('角色未加载时只显示配置中心，不闪现工程页', () => {
    useAuthStore.setState({ userInfo: null });
    renderSidebar();

    expect(screen.getByText('质量工作台 · 故障排查')).toBeInTheDocument();
    expect(
      document.querySelector('a[href="/ai-ops/config"]'),
    ).toBeInTheDocument();
    expect(document.querySelector('a[href="/ai-ops/memory"]')).toBeNull();
  });
});
