import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { repoUiMock } from '../mocks/view-helpers';

const h = vi.hoisted(() => ({
  getSchema: vi.fn(),
  getValues: vi.fn(),
  getSessionAttributePreview: vi.fn(),
  getMemoryKeyPreview: vi.fn(),
  getVersions: vi.fn(),
  update: vi.fn(),
  rollback: vi.fn(),
  reset: vi.fn(),
  role: { current: 'ADMIN' },
  schemaItems: [] as unknown[],
  valuesItems: [] as unknown[],
  versions: [] as unknown[],
}));

vi.mock('ahooks', () => ({
  useRequest: (fn: unknown) => ({
    // 配置页读 items；版本抽屉读 list，这里合并返回，避免按调用方区分。
    data:
      fn === h.getSchema
        ? { items: h.schemaItems }
        : { items: h.valuesItems, list: h.versions, nextCursor: null },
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
    getMemoryKeyPreview: h.getMemoryKeyPreview,
    getVersions: h.getVersions,
    update: h.update,
    rollback: h.rollback,
    reset: h.reset,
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
    h.getMemoryKeyPreview.mockResolvedValue({
      schema: [],
      policy: 'allow',
      prompt: '',
      source: 'default',
      version: 0,
    });
    h.versions = [];
    h.update.mockResolvedValue({ version: 1 });
    h.rollback.mockResolvedValue({ version: 3 });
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

  it('memory.keySchema 打开专用记忆键编辑器，会话属性编辑器不复用', async () => {
    h.schemaItems = [
      schemaItem({
        key: 'memory.keySchema',
        group: 'memory',
        label: '长期记忆键 schema',
        type: 'json',
        defaultValue: [],
      }),
    ];
    h.valuesItems = [
      entryItem({
        key: 'memory.keySchema',
        value: [],
        version: 1,
        source: 'db',
      }),
    ];

    render(<AiConfigPage />);

    fireEvent.click(screen.getByRole('button', { name: '修改' }));

    expect(
      screen.getByRole('heading', { name: '长期记忆键 schema' }),
    ).toBeTruthy();
    expect(screen.getAllByText(/空 = 自由抽取/).length).toBeGreaterThan(0);
    // 记忆键编辑器展示未知键策略；会话属性编辑器的说明文案不出现。
    expect(await screen.findByText(/未知键策略/)).toBeTruthy();
    expect(screen.queryByText(/属性由模型按 schema 抽取/)).toBeNull();
    expect(screen.queryByText(/修改配置 ·/)).toBeNull();
  });

  it('memory.keySchema 保存空数组时携带 CAS 版本', async () => {
    h.schemaItems = [
      schemaItem({
        key: 'memory.keySchema',
        group: 'memory',
        label: '长期记忆键 schema',
        type: 'json',
        defaultValue: [],
      }),
    ];
    h.valuesItems = [
      entryItem({
        key: 'memory.keySchema',
        value: [],
        version: 1,
        source: 'db',
      }),
    ];

    render(<AiConfigPage />);
    fireEvent.click(screen.getByRole('button', { name: '修改' }));

    const save = screen.getByRole('button', { name: /保存/ });
    await waitFor(() =>
      expect((save as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(save);

    await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
    expect(h.update).toHaveBeenCalledWith('memory.keySchema', {
      value: [],
      expectedVersion: 1,
      reason: undefined,
    });
  });

  it('memory.keySchema 保存冲突 409 时提示并刷新当前值', async () => {
    h.schemaItems = [
      schemaItem({
        key: 'memory.keySchema',
        group: 'memory',
        label: '长期记忆键 schema',
        type: 'json',
        defaultValue: [],
      }),
    ];
    h.valuesItems = [
      entryItem({
        key: 'memory.keySchema',
        value: [],
        version: 1,
        source: 'db',
      }),
    ];
    h.update.mockRejectedValue({ response: { status: 409 } });

    render(<AiConfigPage />);
    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    fireEvent.click(screen.getByRole('button', { name: /保存/ }));

    expect(
      await screen.findByText(/配置已被他人修改（版本冲突）/),
    ).toBeTruthy();
  });

  it('memory.keySchema 的「历史」打开版本抽屉并可回滚', async () => {
    h.schemaItems = [
      schemaItem({
        key: 'memory.keySchema',
        group: 'memory',
        label: '长期记忆键 schema',
        type: 'json',
        defaultValue: [],
      }),
    ];
    h.valuesItems = [
      entryItem({
        key: 'memory.keySchema',
        value: [],
        version: 2,
        source: 'db',
      }),
    ];
    h.versions = [
      {
        id: 'v1',
        key: 'memory.keySchema',
        version: 1,
        value: [],
        changeType: 'update',
        restoredFromVersion: null,
        reason: '初始 schema',
        actorId: null,
        actorName: 'porter',
        createdAt: '2026-12-09T10:00:00.000Z',
      },
    ];

    render(<AiConfigPage />);
    fireEvent.click(screen.getByRole('button', { name: '历史' }));

    expect(screen.getByText('版本历史 · 长期记忆键 schema')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /回滚到此版本/ }));
    fireEvent.click(screen.getByRole('button', { name: '确认回滚' }));

    await waitFor(() => expect(h.rollback).toHaveBeenCalledTimes(1));
    expect(h.rollback).toHaveBeenCalledWith('memory.keySchema', {
      version: 1,
      expectedVersion: 2,
      confirm: undefined,
    });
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
