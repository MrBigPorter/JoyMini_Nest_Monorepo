import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

const mockPathname = vi.hoisted(() => vi.fn(() => '/ai-ops/eval'));

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname(),
  useRouter: () => ({ back: vi.fn(), push: vi.fn() }),
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('@repo/ui', () => ({
  Button: ({ children, ...rest }: any) => <button {...rest}>{children}</button>,
  cn: (...args: any[]) => args.filter(Boolean).join(' '),
}));

import { PageHeader } from '@/components/scaffold/PageHeader';
import { routes } from '@/routes';

describe('PageHeader 说明文案', () => {
  beforeEach(() => {
    mockPathname.mockReturnValue('/ai-ops/eval');
  });

  it('未显式传 description 时按 pathname 从路由表取', () => {
    render(<PageHeader title="回归测试" />);

    const route = routes.find((item) => item.path === '/ai-ops/eval')!;
    expect(screen.getByText(route.description!)).toBeTruthy();
  });

  it('显式传入 description 时优先使用传入值', () => {
    render(<PageHeader title="自定义" description="页面自己写的说明" />);

    expect(screen.getByText('页面自己写的说明')).toBeTruthy();
  });

  it('路由表没有说明且未传入时不渲染说明行', () => {
    mockPathname.mockReturnValue('/not-a-route');
    const { container } = render(<PageHeader title="未知页" />);

    expect(container.querySelectorAll('p')).toHaveLength(0);
  });
});
