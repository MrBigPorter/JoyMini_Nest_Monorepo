import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { repoUiMock } from '../../mocks/view-helpers';

const h = vi.hoisted(() => ({
  versions: [] as unknown[],
  getVersions: vi.fn(),
}));

vi.mock('ahooks', () => ({
  useRequest: () => ({
    data: { list: h.versions, nextCursor: null },
    loading: false,
    error: undefined,
    refresh: vi.fn(),
  }),
}));

vi.mock('@/api', () => ({
  aiConfigApi: {
    getVersions: h.getVersions,
    rollback: vi.fn(),
    reset: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock('@/store/useToastStore', () => ({
  useToastStore: (sel: (s: { addToast: () => void }) => unknown) =>
    sel({ addToast: vi.fn() }),
}));

vi.mock('@repo/ui', () => repoUiMock);

import { AiConfigVersionDrawer } from '@/components/ai-ops/AiConfigVersionDrawer';
import { AiConfigEditDrawer } from '@/components/ai-ops/AiConfigEditDrawer';
import type { AiConfigEntry, AiConfigSchemaItem } from '@/type/types';

const jsonSchema: AiConfigSchemaItem = {
  key: 'session.attributeSchema',
  group: 'session',
  label: '会话属性 schema',
  description: '定义可被抽取的会话属性',
  type: 'json',
  defaultValue: [],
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
};

const entry: AiConfigEntry = {
  key: 'session.attributeSchema',
  value: [],
  version: 1,
  source: 'db',
  stale: false,
  highRisk: false,
  appliesAt: 'runtime',
  fetchedAt: 0,
};

describe('AiConfigVersionDrawer：json 值展示', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.versions = [
      {
        id: 'v1',
        key: 'session.attributeSchema',
        version: 1,
        value: [
          {
            key: 'budget',
            label: '购物预算',
            category: 'recommendation',
            valueType: 'number',
            description: '预算',
            examples: [],
            maxChars: 40,
          },
        ],
        changeType: 'update',
        restoredFromVersion: null,
        reason: '初始 schema',
        actorId: null,
        actorName: 'porter',
        createdAt: '2026-12-09T10:00:00.000Z',
      },
    ];
  });

  it('数组值显示「N 项」而不是 [object Object]', () => {
    render(
      <AiConfigVersionDrawer
        item={jsonSchema}
        currentVersion={1}
        overridden
        canWrite
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    expect(screen.getByText('1 项')).toBeTruthy();
    expect(screen.queryByText('[object Object]')).toBeNull();
    expect(screen.getByText('当前版本')).toBeTruthy();
  });
});

describe('AiConfigEditDrawer：json 兜底', () => {
  it('json 类型只显示只读提示，保存按钮禁用', () => {
    render(
      <AiConfigEditDrawer
        item={jsonSchema}
        entry={entry}
        canWrite
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/该项是结构化配置（JSON），不支持在此直接编辑/),
    ).toBeTruthy();
    const save = screen.getByRole('button', {
      name: /保存/,
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });
});
