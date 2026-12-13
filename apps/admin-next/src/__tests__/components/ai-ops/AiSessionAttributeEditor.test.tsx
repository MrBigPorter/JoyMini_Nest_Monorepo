import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({
  preview: vi.fn(),
  update: vi.fn(),
}));

vi.mock('@/api', () => ({
  aiConfigApi: {
    getSessionAttributePreview: api.preview,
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

import { AiSessionAttributeEditor } from '@/components/ai-ops/AiSessionAttributeEditor';
import type { AiConfigEntry, AiConfigSchemaItem } from '@/type/types';

const schemaItem: AiConfigSchemaItem = {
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
  version: 2,
  source: 'db',
  stale: false,
  highRisk: false,
  appliesAt: 'runtime',
  fetchedAt: 0,
};

function renderEditor(
  overrides: Partial<
    React.ComponentProps<typeof AiSessionAttributeEditor>
  > = {},
) {
  const props = {
    item: schemaItem,
    entry,
    canWrite: true,
    onClose: vi.fn(),
    onSaved: vi.fn(),
    ...overrides,
  };
  render(<AiSessionAttributeEditor {...props} />);
  return props;
}

describe('AiSessionAttributeEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.preview.mockResolvedValue({
      schema: entry.value,
      prompt: '抽取以下会话属性：budget',
      source: 'db',
      version: 2,
    });
    api.update.mockResolvedValue({ version: 3 });
  });

  it('渲染当前 schema 并按 kind 展示预览', async () => {
    renderEditor();

    expect(screen.getByDisplayValue('budget')).toBeTruthy();
    expect(screen.getByDisplayValue('购物预算')).toBeTruthy();
    expect(await screen.findByText('抽取以下会话属性：budget')).toBeTruthy();
  });

  it('空 key 触发客户端预检并禁用保存', () => {
    renderEditor();

    fireEvent.change(screen.getByDisplayValue('budget'), {
      target: { value: '' },
    });

    expect(
      screen.getByText(/key 需以字母开头，只含字母数字下划线/),
    ).toBeTruthy();

    const save = screen.getByRole('button', {
      name: /保存/,
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });

  it('保存时拆分示例并携带 CAS 版本号', async () => {
    const props = renderEditor();

    fireEvent.change(screen.getByDisplayValue('800 左右'), {
      target: { value: '800 左右，1000' },
    });
    fireEvent.change(screen.getByPlaceholderText(/例如：新增售后原因属性/), {
      target: { value: '调整预算属性' },
    });

    // 修改后短暂重新计算预检；等按钮可点击再提交
    const save = screen.getByRole('button', { name: /保存/ });
    await waitFor(() =>
      expect((save as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(save);

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update).toHaveBeenCalledWith('session.attributeSchema', {
      value: [
        {
          key: 'budget',
          label: '购物预算',
          category: 'recommendation',
          valueType: 'number',
          description: '用户给出的预算',
          examples: ['800 左右', '1000'],
          maxChars: 40,
        },
      ],
      expectedVersion: 2,
      reason: '调整预算属性',
    });
    await waitFor(() => expect(props.onSaved).toHaveBeenCalled());
    expect(props.onClose).toHaveBeenCalled();
  });

  it('409 时提示版本冲突、刷新页面但不关闭抽屉', async () => {
    api.update.mockRejectedValue({ response: { status: 409 } });
    const props = renderEditor();

    fireEvent.click(screen.getByRole('button', { name: /保存/ }));

    expect(
      await screen.findByText(/配置已被他人修改（版本冲突）/),
    ).toBeTruthy();
    await waitFor(() => expect(props.onSaved).toHaveBeenCalled());
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('只读角色不能保存', () => {
    renderEditor({ canWrite: false });

    const save = screen.getByRole('button', {
      name: /保存/,
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(screen.getByText('当前角色只能查看，不能修改该项。')).toBeTruthy();
  });
});
