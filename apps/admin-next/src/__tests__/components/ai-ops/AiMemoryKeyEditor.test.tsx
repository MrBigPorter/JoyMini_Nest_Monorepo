import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({
  preview: vi.fn(),
  update: vi.fn(),
}));

vi.mock('@/api', () => ({
  aiConfigApi: {
    getMemoryKeyPreview: api.preview,
    update: api.update,
  },
}));

vi.mock('@/store/useToastStore', () => ({
  useToastStore: (sel: (s: { addToast: () => void }) => unknown) =>
    sel({ addToast: vi.fn() }),
}));

vi.mock('@repo/ui', () => ({
  Button: ({
    children,
    onClick,
    disabled,
  }: React.PropsWithChildren<{ onClick?: () => void; disabled?: boolean }>) => (
    <button onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
}));

import { AiMemoryKeyEditor } from '@/components/ai-ops/AiMemoryKeyEditor';
import type { AiConfigEntry, AiConfigSchemaItem } from '@/type/types';

const schemaItem: AiConfigSchemaItem = {
  key: 'memory.keySchema',
  group: 'memory',
  label: '长期记忆键 schema',
  description: '定义允许抽取的长期记忆键',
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

function makeEntry(value: unknown, version = 2): AiConfigEntry {
  return {
    key: 'memory.keySchema',
    value: value as AiConfigEntry['value'],
    version,
    source: 'db',
    stale: false,
    highRisk: false,
    appliesAt: 'runtime',
    fetchedAt: 0,
  };
}

const oneKey = [
  {
    kind: 'preference',
    key: 'language',
    label: '语言偏好',
    description: '用户偏好的交流语言。',
    examples: ['中文'],
    core: true,
    enabled: true,
  },
];

function renderEditor(
  overrides: Partial<React.ComponentProps<typeof AiMemoryKeyEditor>> = {},
) {
  const props = {
    item: schemaItem,
    entry: makeEntry(oneKey),
    canWrite: true,
    onClose: vi.fn(),
    onSaved: vi.fn(),
    ...overrides,
  };
  render(<AiMemoryKeyEditor {...props} />);
  return props;
}

describe('AiMemoryKeyEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.preview.mockResolvedValue({
      schema: oneKey,
      policy: 'allow',
      prompt: '可抽取的长期记忆键（只能使用下列 kind.key）',
      source: 'default',
      version: 0,
    });
    api.update.mockResolvedValue({ version: 3 });
  });

  it('渲染已登记记忆键、策略与抽取指令预览', async () => {
    renderEditor();

    expect(screen.getByDisplayValue('language')).toBeTruthy();
    expect(screen.getByDisplayValue('语言偏好')).toBeTruthy();
    expect(await screen.findByText(/可抽取的长期记忆键/)).toBeTruthy();
    expect(screen.getByText(/放行并标注未登记（allow）/)).toBeTruthy();
  });

  it('空 schema 显式说明「空 = 自由抽取」并允许保存空数组', async () => {
    api.preview.mockResolvedValue({
      schema: [],
      policy: 'allow',
      prompt: '',
      source: 'db',
      version: 1,
    });
    const props = renderEditor({ entry: makeEntry([], 1) });

    expect(screen.getAllByText(/空 = 自由抽取/).length).toBeGreaterThan(0);

    const save = screen.getByRole('button', {
      name: /保存/,
    }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update).toHaveBeenCalledWith('memory.keySchema', {
      value: [],
      expectedVersion: 1,
      reason: undefined,
    });
    expect(props.onSaved).toHaveBeenCalled();
    expect(props.onClose).toHaveBeenCalled();
  });

  it('保存时拆分示例并携带 CAS 版本号', async () => {
    const props = renderEditor();

    fireEvent.change(screen.getByDisplayValue('中文'), {
      target: { value: '中文，English' },
    });
    fireEvent.change(
      screen.getByPlaceholderText(/例如：停用不再存入记忆的字段/),
      { target: { value: '调整示例' } },
    );

    const save = screen.getByRole('button', { name: /保存/ });
    await waitFor(() =>
      expect((save as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(save);

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update).toHaveBeenCalledWith('memory.keySchema', {
      value: [
        {
          kind: 'preference',
          key: 'language',
          label: '语言偏好',
          description: '用户偏好的交流语言。',
          examples: ['中文', 'English'],
          core: true,
          enabled: true,
        },
      ],
      expectedVersion: 2,
      reason: '调整示例',
    });
    expect(props.onSaved).toHaveBeenCalled();
    expect(props.onClose).toHaveBeenCalled();
  });

  it('409 时提示版本冲突并刷新，但不关闭抽屉', async () => {
    api.update.mockRejectedValue({ response: { status: 409 } });
    const props = renderEditor();

    fireEvent.click(screen.getByRole('button', { name: /保存/ }));

    expect(
      await screen.findByText(/配置已被他人修改（版本冲突）/),
    ).toBeTruthy();
    expect(props.onSaved).toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('只读角色不能保存', () => {
    renderEditor({ canWrite: false });

    expect(screen.getByRole('button', { name: /保存/ })).toHaveProperty(
      'disabled',
      true,
    );
    expect(screen.getByText('当前角色只能查看，不能修改该项。')).toBeTruthy();
  });
});
