import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { repoUiMock } from '../mocks/view-helpers';

const h = vi.hoisted(() => ({
  getSchema: vi.fn(),
  getValues: vi.fn(),
  getSessionAttributePreview: vi.fn(),
  update: vi.fn(),
  role: { current: 'ADMIN' },
  schemaItems: [] as unknown[],
  valuesItems: [] as unknown[],
}));

vi.mock('ahooks', () => ({
  useRequest: (fn: unknown) => ({
    data:
      fn === h.getSchema
        ? { items: h.schemaItems }
        : { items: h.valuesItems },
    loading: false,
    error: undefined,
    run: vi.fn(),
    runAsync: vi.fn(),
    refresh: vi.fn(),
    mutate: vi.fn(),
    cancel: vi.fn(),
    params: [],
  }),
}));

vi.mock('@/api', () => ({
  aiConfigApi: {
    getSchema: h.getSchema,
    getValues: h.getValues,
    getSessionAttributePreview: h.getSessionAttributePreview,
    update: h.update,
  },
}));

vi.mock('@/lib/ai-ops-permissions', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/ai-ops-permissions')>();
  return { ...actual, useAiOpsRole: () => h.role.current };
});

vi.mock('@/store/useToastStore', () => ({
  useToastStore: (sel: (s: { addToast: () => void }) => unknown) =>
    sel({ addToast: vi.fn() }),
}));

vi.mock('@/components/scaffold/PageHeader', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

vi.mock('@repo/ui', () => repoUiMock);

import AiConfigPage from '@/app/(dashboard)/ai-ops/config/page';

function schemaItem(overrides: Record<string, unknown>) {
  return {
    key: 'x',
    group: 'switches',
    label: 'x',
    description: 'x',
    type: 'boolean',
    defaultValue: false,
    env: null,
    fallback: 'consumer',
    min: null,
    max: null,
    options: null,
    unit: null,
    minRole: 'ADMIN',
    requiresConfirm: false,
    highRisk: false,
    appliesAt: 'runtime',
    ...overrides,
  };
}

function entryItem(overrides: Record<string, unknown>) {
  return {
    key: 'x',
    value: false,
    version: 0,
    source: 'default',
    stale: false,
    highRisk: false,
    appliesAt: 'runtime',
    fetchedAt: 0,
    ...overrides,
  };
}

describe('AI 配置页：json 类型路由', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.role.current = 'ADMIN';
    h.getSessionAttributePreview.mockResolvedValue({
      schema: [],
      prompt: '预览指令',
      source: 'default',
      version: 0,
    });
  });

  it('session.attributeSchema（json）打开结构化编辑器，而不是通用抽屉', () => {
    h.schemaItems = [
      schemaItem({
        key: 'session.attributeSchema',
        group: 'session',
        label: '会话属性 schema',
        type: 'json',
        defaultValue: [],
      }),
    ];
    h.valuesItems = [
      entryItem({
        key: 'session.attributeSchema',
        value: [
          {
            key: 'budget',
            label: '购物预算',
            category: 'recommendation',
            valueType: 'number',
            description: '用户给出的预算',
            examples: ['800 左右'],
            maxChars: 40,
          },
        ],
      }),
    ];

    render(<AiConfigPage />);

    // 卡片上数组显示为「N 项」（分组标题也有一个）
    expect(screen.getAllByText('1 项').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('默认值 0 项')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '修改' }));

    expect(
      screen.getByText('当前生效 schema 的抽取指令（只读预览）'),
    ).toBeTruthy();
    expect(screen.queryByText(/修改配置 ·/)).toBeNull();
  });

  it('标量类型仍走通用编辑抽屉', () => {
    h.schemaItems = [
      schemaItem({ key: 'switches.demo', label: '演示开关', type: 'boolean' }),
    ];
    h.valuesItems = [entryItem({ key: 'switches.demo', value: true })];

    render(<AiConfigPage />);

    fireEvent.click(screen.getByRole('button', { name: '修改' }));

    expect(screen.getByText('修改配置 · 演示开关')).toBeTruthy();
    expect(
      screen.queryByText('当前生效 schema 的抽取指令（只读预览）'),
    ).toBeNull();
  });
});
