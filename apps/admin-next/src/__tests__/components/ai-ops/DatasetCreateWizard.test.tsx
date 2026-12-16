import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockCreateDataset = vi.hoisted(() => vi.fn());
const mockCloneDataset = vi.hoisted(() => vi.fn());

vi.mock('@repo/ui', () => {
  const MockButton = React.forwardRef<
    HTMLButtonElement,
    React.PropsWithChildren<
      React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }
    >
  >(({ children, variant: _variant, ...props }, ref) => (
    <button ref={ref} {...props}>
      {children}
    </button>
  ));
  MockButton.displayName = 'MockButton';
  return { Button: MockButton };
});

vi.mock('@/api', () => ({
  aiQualityApi: {
    createDataset: (...args: unknown[]) => mockCreateDataset(...args),
    cloneDataset: (...args: unknown[]) => mockCloneDataset(...args),
  },
}));

import { DatasetCreateWizard } from '@/components/ai-ops/dataset-governance/DatasetCreateWizard';
import { DATASET_TEMPLATES } from '@/components/ai-ops/dataset-governance/dataset-governance-lib';

function fillBasic(name = 'my-dataset') {
  fireEvent.change(screen.getByLabelText('数据集名称'), {
    target: { value: name },
  });
  fireEvent.change(screen.getByLabelText('数据集描述'), {
    target: { value: '回归题集' },
  });
  fireEvent.change(screen.getByLabelText('数据集用途'), {
    target: { value: 'rag' },
  });
  fireEvent.change(screen.getByLabelText('数据集负责人'), {
    target: { value: 'qa' },
  });
  fireEvent.click(screen.getByRole('button', { name: '下一步' }));
}

describe('DatasetCreateWizard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateDataset.mockResolvedValue({
      id: 'ds-new',
      name: 'my-dataset',
    });
    mockCloneDataset.mockResolvedValue({
      id: 'ds-clone',
      name: 'cloned-dataset',
    });
  });

  it.each(DATASET_TEMPLATES.map((t) => [t.name, t.id] as const))(
    '用模板「%s」创建数据集并提交模板 schema',
    async (_name, templateId) => {
      const onCreated = vi.fn();
      render(
        <DatasetCreateWizard
          onCancel={() => {}}
          onCreated={onCreated}
          existingDatasets={[]}
        />,
      );

      fillBasic();
      expect(screen.getByText('选择创建方式')).toBeTruthy();
      // 模板卡片按钮
      const template = DATASET_TEMPLATES.find((t) => t.id === templateId)!;
      fireEvent.click(
        screen.getByRole('button', { name: new RegExp(template.name) }),
      );
      fireEvent.click(screen.getByRole('button', { name: '下一步' }));

      // schema 预览显示字段
      expect(screen.getByText('字段预览')).toBeTruthy();
      expect(screen.getByLabelText('字段 question 标题')).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: '确认创建' }));

      await waitFor(() => expect(mockCreateDataset).toHaveBeenCalledTimes(1));
      const payload = mockCreateDataset.mock.calls[0][0];
      expect(payload.name).toBe('my-dataset');
      expect(payload.description).toBe('回归题集');
      expect(payload.metadata).toMatchObject({ purpose: 'rag', owner: 'qa' });
      expect(payload.inputSchema.properties.question).toBeTruthy();
      expect(payload.expectedOutputSchema).toBeTruthy();
      await waitFor(() =>
        expect(onCreated).toHaveBeenCalledWith({
          id: 'ds-new',
          name: 'my-dataset',
        }),
      );
    },
  );

  it('数据集用途是固定下拉选项且默认不指定', () => {
    render(
      <DatasetCreateWizard
        onCancel={() => {}}
        onCreated={() => {}}
        existingDatasets={[]}
      />,
    );
    const select = screen.getByLabelText('数据集用途') as HTMLSelectElement;
    expect(select.tagName).toBe('SELECT');
    expect(select.value).toBe('');
    expect(Array.from(select.options).map((option) => option.value)).toEqual([
      '',
      'rag',
      'intent',
      'task',
      'conversation',
      'other',
    ]);
  });

  it('基本信息必填校验拦截空名称', () => {
    render(
      <DatasetCreateWizard
        onCancel={() => {}}
        onCreated={() => {}}
        existingDatasets={[]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    expect(screen.getByText('请填写数据集名称')).toBeTruthy();
    expect(mockCreateDataset).not.toHaveBeenCalled();
  });

  it('字段预览可编辑中文标题/必填/类型并添加字段', async () => {
    render(
      <DatasetCreateWizard
        onCancel={() => {}}
        onCreated={() => {}}
        existingDatasets={[]}
      />,
    );
    fillBasic();
    fireEvent.click(screen.getByRole('button', { name: /RAG 知识问答/ }));
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));

    fireEvent.change(screen.getByLabelText('字段 question 标题'), {
      target: { value: '问题文本' },
    });
    fireEvent.click(screen.getByLabelText('字段 answer 必填'));
    fireEvent.change(screen.getByLabelText('字段 answer 类型'), {
      target: { value: 'number' },
    });
    fireEvent.click(screen.getByRole('button', { name: '添加字段' }));
    expect(screen.getByLabelText('字段 custom_field_1 标题')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '确认创建' }));
    await waitFor(() => expect(mockCreateDataset).toHaveBeenCalledTimes(1));
    const payload = mockCreateDataset.mock.calls[0][0];
    expect(payload.inputSchema.properties.question.title).toBe('问题文本');
    expect(payload.inputSchema.properties.answer.type).toBe('number');
    expect(payload.inputSchema.required).toContain('answer');
    expect(payload.inputSchema.properties.custom_field_1).toBeTruthy();
  });

  it('高级 JSON 模式非法 schema 报错且不调用创建接口', async () => {
    render(
      <DatasetCreateWizard
        onCancel={() => {}}
        onCreated={() => {}}
        existingDatasets={[]}
      />,
    );
    fillBasic();
    fireEvent.click(screen.getByRole('button', { name: /空白数据集/ }));
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));

    fireEvent.click(screen.getByRole('button', { name: '高级 JSON 模式' }));
    const textarea = screen.getByLabelText('数据集 Schema JSON');
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify({
          inputSchema: {
            type: 'object',
            properties: { question: { type: 'unknown-type' } },
          },
          expectedOutputSchema: {},
        }),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认创建' }));

    expect(screen.getByText(/Schema 校验失败/)).toBeTruthy();
    expect(mockCreateDataset).not.toHaveBeenCalled();
  });

  it('高级 JSON 模式非法 JSON 文案报错', async () => {
    render(
      <DatasetCreateWizard
        onCancel={() => {}}
        onCreated={() => {}}
        existingDatasets={[]}
      />,
    );
    fillBasic();
    fireEvent.click(screen.getByRole('button', { name: /空白数据集/ }));
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    fireEvent.click(screen.getByRole('button', { name: '高级 JSON 模式' }));
    fireEvent.change(screen.getByLabelText('数据集 Schema JSON'), {
      target: { value: '{bad json' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认创建' }));
    expect(screen.getByText(/不是合法 JSON/)).toBeTruthy();
    expect(mockCreateDataset).not.toHaveBeenCalled();
  });

  it('复制已有数据集走克隆接口', async () => {
    const onCreated = vi.fn();
    render(
      <DatasetCreateWizard
        onCancel={() => {}}
        onCreated={onCreated}
        existingDatasets={[
          {
            id: 'ds-src',
            name: 'golden-kb',
            description: '源数据集',
            createdBy: null,
            createdAt: '2026-12-01T00:00:00Z',
            updatedAt: '2026-12-01T00:00:00Z',
          } as any,
        ]}
      />,
    );
    fillBasic('cloned-dataset');
    fireEvent.click(screen.getByRole('button', { name: /复制已有数据集/ }));
    fireEvent.change(screen.getByLabelText('选择要复制的数据集'), {
      target: { value: 'ds-src' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认克隆' }));

    await waitFor(() =>
      expect(mockCloneDataset).toHaveBeenCalledWith('ds-src', {
        name: 'cloned-dataset',
        description: '回归题集',
        purpose: 'rag',
        owner: 'qa',
        metadata: { purpose: 'rag', owner: 'qa' },
      }),
    );
    await waitFor(() =>
      expect(onCreated).toHaveBeenCalledWith({
        id: 'ds-clone',
        name: 'cloned-dataset',
      }),
    );
  });

  it('创建接口失败时展示错误并保留表单', async () => {
    mockCreateDataset.mockRejectedValueOnce(new Error('数据集名称已存在'));
    render(
      <DatasetCreateWizard
        onCancel={() => {}}
        onCreated={() => {}}
        existingDatasets={[]}
      />,
    );
    fillBasic('dup');
    fireEvent.click(screen.getByRole('button', { name: /空白数据集/ }));
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    fireEvent.click(screen.getByRole('button', { name: '确认创建' }));
    await waitFor(() =>
      expect(screen.getByText('数据集名称已存在')).toBeTruthy(),
    );
    expect(screen.getByText(/数据集名称：dup/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '确认创建' })).toBeTruthy();
  });

  it('取消按钮回调 onCancel', () => {
    const onCancel = vi.fn();
    render(
      <DatasetCreateWizard
        onCancel={onCancel}
        onCreated={() => {}}
        existingDatasets={[]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
