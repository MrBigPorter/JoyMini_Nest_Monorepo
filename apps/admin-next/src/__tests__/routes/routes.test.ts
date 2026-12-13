import { describe, it, expect } from 'vitest';
import { getVisibleRoutes, routes } from '@/routes';

describe('routes 配置', () => {
  it('每条路由都有 path、name、icon、group', () => {
    routes.forEach((r) => {
      expect(r.path, `${r.name} 缺少 path`).toBeTruthy();
      expect(r.name, `${r.path} 缺少 name`).toBeTruthy();
      expect(r.icon, `${r.path} 缺少 icon`).toBeDefined();
      expect(r.group, `${r.path} 缺少 group`).toBeTruthy();
    });
  });

  it('路由 path 不能重复', () => {
    const paths = routes.map((r) => r.path);
    const unique = new Set(paths);
    expect(unique.size).toBe(paths.length);
  });

  it('Dashboard 路由 path 为 /', () => {
    const dashboard = routes.find((r) => r.name === 'dashboard');
    expect(dashboard?.path).toBe('/');
  });

  it('marketing 路由不被隐藏 (优惠券已上线)', () => {
    const marketing = routes.find((r) => r.name === 'marketing');
    expect(marketing?.hidden).toBeFalsy();
  });

  it('orders 路由不被隐藏', () => {
    const orders = routes.find((r) => r.name === 'orders');
    expect(orders?.hidden).toBeFalsy();
  });

  it('analytics 路由已上线，不被隐藏', () => {
    const analytics = routes.find((r) => r.name === 'analytics');
    expect(analytics?.hidden).toBeFalsy();
  });

  /**
   * 三个角色在「质量工作台」各组里能看到的入口。
   *
   * - EDITOR 不是运营角色：除配置中心外整个 AI 工作台隐藏，避免点到必 403 的按钮；
   * - VIEWER 可以读运营与知识类页面，但工程排查页（ENGINEERING_HIDDEN_ROLES）隐藏；
   * - 角色未加载时全部隐藏，避免先闪后消失。
   */
  const qualityPaths = (role?: string) =>
    getVisibleRoutes(role)
      .filter((r) => r.group.startsWith('质量工作台'))
      .map((r) => r.path);

  it('EDITOR 在质量工作台只看到配置中心与知识维护', () => {
    expect(qualityPaths('EDITOR')).toEqual([
      '/knowledge',
      '/knowledge/candidates',
      '/ai-prompt',
      '/intent-examples',
      '/ai-ops/config',
    ]);
    expect(
      getVisibleRoutes('EDITOR').some(
        (r) => r.path.startsWith('/ai-ops') && r.path !== '/ai-ops/config',
      ),
    ).toBe(false);
  });

  it('VIEWER 看得到运营与知识入口，看不到工程排查页', () => {
    const paths = qualityPaths('VIEWER');
    expect(paths).toContain('/ai-ops');
    expect(paths).toContain('/ai-ops/quality');
    expect(paths).toContain('/ai-ops/eval');
    expect(paths).toContain('/knowledge');
    expect(paths).toContain('/ai-ops/config');
    expect(paths).not.toContain('/ai-ops/runtime');
    expect(paths).not.toContain('/ai-ops/reports');
  });

  it('ADMIN 看到全部 22 个质量工作台入口', () => {
    expect(qualityPaths('ADMIN')).toHaveLength(22);
  });

  it('角色未加载时只暴露配置中心，避免工程页先闪后消失', () => {
    const visible = getVisibleRoutes(undefined);

    // 知识维护页不按角色隐藏；ai-ops 入口在角色未知时一律不显示。
    expect(qualityPaths(undefined)).toEqual([
      '/knowledge',
      '/knowledge/candidates',
      '/ai-prompt',
      '/intent-examples',
      '/ai-ops/config',
    ]);
    expect(visible.some((r) => r.path === '/ai-ops')).toBe(false);
    expect(visible.some((r) => r.path === '/')).toBe(true);
  });

  it('故障排查组除配置中心外都标记了 VIEWER / EDITOR 隐藏', () => {
    const troubleshooting = routes.filter(
      (r) => r.group === '质量工作台 · 故障排查',
    );

    expect(troubleshooting).toHaveLength(10);
    const gated = troubleshooting.filter((r) => r.path !== '/ai-ops/config');
    expect(gated).toHaveLength(9);
    gated.forEach((route) => {
      expect(route.hiddenForRoles).toContain('VIEWER');
      expect(route.hiddenForRoles).toContain('EDITOR');
    });
    // 配置中心是显式例外：读对所有角色开放。
    expect(
      troubleshooting.find((r) => r.path === '/ai-ops/config')?.hiddenForRoles,
    ).toBeUndefined();
  });

  it('五个分区按运营节奏排列且数量固定', () => {
    const counts = routes.reduce<Record<string, number>>((acc, r) => {
      if (r.group.startsWith('质量工作台')) {
        acc[r.group] = (acc[r.group] ?? 0) + 1;
      }
      return acc;
    }, {});

    expect(counts).toEqual({
      '质量工作台 · 从这里开始': 1,
      '质量工作台 · 每天': 3,
      '质量工作台 · 每次发版': 4,
      '质量工作台 · 知识维护': 4,
      '质量工作台 · 故障排查': 10,
    });
  });

  it('质量工作台每个入口都有一行说明且互不重复', () => {
    // 页面标题下的说明只在 routes 里写一次，页面按 pathname 读取。
    const entries = routes.filter((r) => r.group.startsWith('质量工作台'));
    const descriptions = entries.map((r) => r.description);

    entries.forEach((r) => {
      expect(r.description, `${r.path} 缺少 description`).toBeTruthy();
      expect(
        r.description!.length,
        `${r.path} 说明超过 30 字`,
      ).toBeLessThanOrEqual(30);
    });
    expect(new Set(descriptions).size).toBe(descriptions.length);
  });

  it('所有 group 值合法', () => {
    const validGroups = [
      'Overview',
      'Users',
      'Catalog',
      'Commerce',
      'Marketing',
      'Customer Service',
      '质量工作台 · 从这里开始',
      '质量工作台 · 每天',
      '质量工作台 · 每次发版',
      '质量工作台 · 知识维护',
      '质量工作台 · 故障排查',
      'Analytics',
      'System',
    ];
    routes.forEach((r) => {
      expect(validGroups, `${r.path} group 非法`).toContain(r.group);
    });
  });
});
