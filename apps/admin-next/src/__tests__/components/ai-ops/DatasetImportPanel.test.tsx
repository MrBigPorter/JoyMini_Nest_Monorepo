import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockPrecheck = vi.hoisted(() => vi.fn());
const mockImport = vi.hoisted(() => vi.fn());
const mockReadVersionCases = vi.hoisted(() => vi.fn());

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
    precheckDatasetImport: (...args: unknown[]) => mockPrecheck(...args),
    importDatasetCases: (...args: unknown[]) => mockImport(...args),
    readDatasetVersionCases: (...args: unknown[]) =>
      mockReadVersionCases(...args),
  },
}));

import { DatasetImportPanel } from '@/components/ai-ops/dataset-governance/DatasetImportPanel';

const schema = {
  type: 'object',
  required: ['question', 'answer'],
  properties: {
    question: { type: 'string', title: '题干' },
    answer: { type: 'string', title: '回答' },
    expect: {
      type: 'object',
      title: '判分条件',
      properties: {
        mustMention: {
          type: 'string[]',
          title: '必含关键词',
          items: { type: 'string' },
        },
      },
    },
    tags: { type: 'string[]', title: '标签', items: { type: 'string' } },
  },
} as any;

function renderPanel(extra: Record<string, unknown> = {}) {
  const onImported = vi.fn();
  render(
    <DatasetImportPanel
      datasetId="ds-1"
      schema={schema}
      activeVersionId="dv-1"
      onImported={onImported}
      {...extra}
    />,
  );
  return { onImported };
}

describe('DatasetImportPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn(() => 'blob:test'),
      configurable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: vi.fn(),
      configurable: true,
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    mockPrecheck.mockResolvedValue({
      datasetId: 'ds-1',
      sourceFormat: 'jsonl',
      total: 1,
      validCount: 1,
      errors: [],
      warnings: [],
      summary: { willCreate: 1, willUpdate: 0, willSkip: 0 },
    });
    mockImport.mockResolvedValue({
      datasetId: 'ds-1',
      total: 1,
      created: 1,
      updated: 0,
      skipped: [],
      failed: [],
    });
    mockReadVersionCases.mockResolvedValue({
      cases: [
        {
          id: 'c1',
          datasetId: 'ds-1',
          question: '问',
          answer: '答',
          externalKey: 'k1',
          expectedAnswer: '参考回答',
          requiredFacts: [
            {
              factId: 'fact-1',
              factText: '退款 1-3 个工作日内原路退回',
              sourceRefs: [{ docKey: 'refund-policy' }],
            },
          ],
          expect: {},
          tags: [],
        },
      ],
    });
  });

  it('下载模板与按当前激活版本导出的入口可用', async () => {
    renderPanel();

    fireEvent.click(screen.getByRole('button', { name: '下载 JSONL 模板' }));
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '下载 CSV 模板' }));
    expect(URL.createObjectURL).toHaveBeenCalledTimes(2);

    fireEvent.change(screen.getByLabelText('导出格式'), {
      target: { value: 'csv' },
    });
    fireEvent.click(screen.getByRole('button', { name: '导出当前版本' }));
    await waitFor(() =>
      expect(mockReadVersionCases).toHaveBeenCalledWith('ds-1', 'dv-1', {
        page: 1,
        pageSize: 500,
      }),
    );
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(3));
    const exportedBlob = vi.mocked(URL.createObjectURL).mock.calls[2][0] as Blob;
    const exportedText = await exportedBlob.text();
    expect(exportedText).toContain('requiredFacts');
    expect(exportedText).toContain('fact-1');
  });

  it('上传 CSV 文件并预校验：展示预计新增/更新/跳过、警告与错误，预校验不写入', async () => {
    mockPrecheck.mockResolvedValueOnce({
      datasetId: 'ds-1',
      sourceFormat: 'csv',
      total: 2,
      validCount: 1,
      errors: [
        {
          row: 2,
          externalKey: 'k2',
          path: 'expect.mustMention',
          code: 'type',
          message: '必须是字符串数组',
        },
      ],
      warnings: [
        {
          row: 1,
          code: 'CROSS_DATASET_DUPLICATE',
          severity: 'warning',
          message: '题干与数据集「other」重复',
        },
      ],
      summary: { willCreate: 1, willUpdate: 0, willSkip: 1 },
    });
    renderPanel();

    const file = new File(['question,answer\n问,答\n'], 'cases.csv', {
      type: 'text/csv',
    });
    fireEvent.change(screen.getByLabelText('上传导入文件'), {
      target: { files: [file] },
    });
    await waitFor(() =>
      expect(
        (screen.getByLabelText('导入文本') as HTMLTextAreaElement).value,
      ).toContain('question,answer'),
    );

    fireEvent.click(screen.getByRole('button', { name: '预校验' }));
    await waitFor(() => expect(mockPrecheck).toHaveBeenCalledTimes(1));
    expect(mockPrecheck).toHaveBeenCalledWith('ds-1', {
      rows: [{ question: '问', answer: '答' }],
      sourceFormat: 'csv',
      allowHoldoutLeak: false,
    });
    expect(mockImport).not.toHaveBeenCalled();

    expect(screen.getByText(/预计新增 1 条/)).toBeTruthy();
    expect(screen.getByText(/预计更新 0 条/)).toBeTruthy();
    expect(screen.getByText(/预计跳过 1 条/)).toBeTruthy();
    expect(screen.getByText(/第 2 行/)).toBeTruthy();
    expect(screen.getByText(/判分条件\.必含关键词/)).toBeTruthy();
    expect(screen.getByText(/必须是字符串数组/)).toBeTruthy();
    expect(screen.getByText(/题干与数据集「other」重复/)).toBeTruthy();

    // 有错误时禁止提交；错误清单可下载
    expect(
      (screen.getByRole('button', { name: '确认导入' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '下载错误清单' }));
    expect(URL.createObjectURL).toHaveBeenCalled();
  });

  it('留出集阻断警告需显式勾选确认后才允许导入', async () => {
    mockPrecheck.mockResolvedValueOnce({
      datasetId: 'ds-1',
      sourceFormat: 'jsonl',
      total: 1,
      validCount: 1,
      errors: [],
      warnings: [
        {
          row: 1,
          code: 'HOLDOUT_LEAK',
          severity: 'blocking',
          message: '题干与冻结留出集「intent-holdout」重复，可能泄露留出题',
        },
      ],
      summary: { willCreate: 1, willUpdate: 0, willSkip: 0 },
    });
    renderPanel();

    fireEvent.change(screen.getByLabelText('导入文本'), {
      target: { value: '{"question":"问","answer":"答"}' },
    });
    fireEvent.click(screen.getByRole('button', { name: '预校验' }));
    await waitFor(() =>
      expect(screen.getByText(/可能泄露留出题/)).toBeTruthy(),
    );
    const confirm = screen.getByRole('button', {
      name: '确认导入',
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    fireEvent.click(screen.getByLabelText('我已确认重复与留出集警告'));
    expect(confirm.disabled).toBe(false);
  });

  it('本地解析错误不调用预校验，修正后预校验并确认导入', async () => {
    const { onImported } = renderPanel();

    fireEvent.change(screen.getByLabelText('导入文本'), {
      target: {
        value: '{"question":"q1","answer":"a1"}\n{bad}',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: '预校验' }));
    await waitFor(() => expect(screen.getByText(/第 2 行/)).toBeTruthy());
    expect(mockPrecheck).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('导入文本'), {
      target: { value: '{"question":"q1","answer":"a1"}' },
    });
    fireEvent.click(screen.getByRole('button', { name: '预校验' }));
    await waitFor(() => expect(mockPrecheck).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        (
          screen.getByRole('button', {
            name: '确认导入',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );

    fireEvent.click(screen.getByRole('button', { name: '确认导入' }));
    await waitFor(() =>
      expect(mockImport).toHaveBeenCalledWith('ds-1', {
        cases: [{ question: 'q1', answer: 'a1' }],
      }),
    );
    await waitFor(() =>
      expect(screen.getByText(/导入完成：新增 1 条/)).toBeTruthy(),
    );
    expect(onImported).toHaveBeenCalledTimes(1);
  });

  it('导入失败保留输入与预览，重试后成功', async () => {
    const { onImported } = renderPanel();
    mockImport.mockRejectedValueOnce(new Error('网络中断'));

    fireEvent.change(screen.getByLabelText('导入文本'), {
      target: { value: '{"question":"q1","answer":"a1"}' },
    });
    fireEvent.click(screen.getByRole('button', { name: '预校验' }));
    await waitFor(() => expect(screen.getByText(/预计新增 1 条/)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '确认导入' }));

    await waitFor(() => expect(screen.getByText(/网络中断/)).toBeTruthy());
    expect(
      (screen.getByLabelText('导入文本') as HTMLTextAreaElement).value,
    ).toContain('q1');
    expect(screen.getByText(/预计新增 1 条/)).toBeTruthy();
    expect(onImported).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '重试导入' }));
    await waitFor(() => expect(mockImport).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByText(/导入完成：新增 1 条/)).toBeTruthy(),
    );
    expect(onImported).toHaveBeenCalledTimes(1);
  });

  it('只读/冻结数据集隐藏写入口并展示提示', () => {
    renderPanel({ readOnly: true, readOnlyReason: '数据集已冻结（只读）' });
    expect(screen.getByText(/数据集已冻结（只读）/)).toBeTruthy();
    expect(screen.queryByLabelText('上传导入文件')).toBeNull();
    expect(screen.queryByLabelText('导入文本')).toBeNull();
    expect(screen.queryByRole('button', { name: '预校验' })).toBeNull();
    // 模板下载仍可用
    expect(
      screen.getByRole('button', { name: '下载 JSONL 模板' }),
    ).toBeTruthy();
  });
});
