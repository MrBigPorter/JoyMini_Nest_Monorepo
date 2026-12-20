import React, { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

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

import { SchemaCaseForm } from '@/components/ai-ops/dataset-governance/SchemaCaseForm';

const schema = {
  type: 'object',
  required: ['question'],
  properties: {
    question: { type: 'string', title: '题干', maxLength: 5 },
    answer: { type: 'string', title: '回答' },
    metadata: {
      type: 'object',
      title: '扩展信息',
      properties: {
        score: { type: 'number', title: '分值' },
        enabled: { type: 'boolean', title: '启用标记' },
        turns: {
          type: 'array',
          title: '轮次',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', title: '文本' },
            },
          },
        },
      },
    },
    tags: { type: 'string[]', title: '标签', maxItems: 1 },
  },
} as any;

function Harness({
  initial,
  onSubmit,
}: {
  initial: Record<string, any>;
  onSubmit?: (value: any) => void;
}) {
  const [value, setValue] = useState<Record<string, any>>(initial);
  return (
    <SchemaCaseForm
      schema={schema}
      value={value}
      onChange={setValue}
      onSubmit={onSubmit}
      submitLabel="保存新用例"
    />
  );
}

describe('SchemaCaseForm', () => {
  it('按 schema 递归渲染文本/数字/布尔/标签/对象/数组', () => {
    const onChangeSpy = vi.fn();
    function SpyHarness() {
      const [value, setValue] = useState<Record<string, any>>({
        question: 'ok',
        metadata: { score: 3, enabled: true, turns: [{ text: '你好' }] },
        tags: ['a'],
      });
      return (
        <SchemaCaseForm
          schema={schema}
          value={value}
          onChange={(next) => {
            onChangeSpy(next);
            setValue(next);
          }}
          submitLabel="保存新用例"
        />
      );
    }
    render(<SpyHarness />);

    expect((screen.getByLabelText('题干') as HTMLInputElement).value).toBe(
      'ok',
    );
    expect((screen.getByLabelText('分值') as HTMLInputElement).value).toBe('3');
    expect(
      (screen.getByLabelText('启用标记') as HTMLInputElement).checked,
    ).toBe(true);
    expect((screen.getByLabelText('标签') as HTMLTextAreaElement).value).toBe(
      'a',
    );
    expect((screen.getByLabelText('文本') as HTMLInputElement).value).toBe(
      '你好',
    );

    fireEvent.change(screen.getByLabelText('题干'), {
      target: { value: 'ok2' },
    });
    expect(onChangeSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ question: 'ok2' }),
    );

    fireEvent.change(screen.getByLabelText('分值'), {
      target: { value: '5' },
    });
    expect(onChangeSpy.mock.calls.at(-1)?.[0].metadata.score).toBe(5);

    fireEvent.click(screen.getByLabelText('启用标记'));
    expect(onChangeSpy.mock.calls.at(-1)?.[0].metadata.enabled).toBe(false);

    fireEvent.change(screen.getByLabelText('标签'), {
      target: { value: 'x, y' },
    });
    expect(onChangeSpy.mock.calls.at(-1)?.[0].tags).toEqual(['x', 'y']);

    fireEvent.change(screen.getByLabelText('文本'), {
      target: { value: '改过了' },
    });
    expect(onChangeSpy.mock.calls.at(-1)?.[0].metadata.turns[0].text).toBe(
      '改过了',
    );

    fireEvent.click(screen.getByRole('button', { name: '添加轮次' }));
    expect(onChangeSpy.mock.calls.at(-1)?.[0].metadata.turns).toHaveLength(2);
    expect(screen.getAllByLabelText('文本')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: '删除轮次 第 2 项' }));
    expect(onChangeSpy.mock.calls.at(-1)?.[0].metadata.turns).toHaveLength(1);
  });

  it('即时校验并定位到中文字段与路径', () => {
    render(<Harness initial={{ question: '123456' }} />);

    expect(screen.getByText('长度 6 超过上限 5')).toBeTruthy();
    expect(screen.getByText(/题干（question）/)).toBeTruthy();
  });

  it('原始 JSON 模式解析失败时报错并保留输入，校验通过才提交', () => {
    const onSubmit = vi.fn();
    render(<Harness initial={{ question: 'ok' }} onSubmit={onSubmit} />);

    fireEvent.click(screen.getByRole('button', { name: '原始 JSON 模式' }));
    const textarea = screen.getByLabelText('用例 JSON') as HTMLTextAreaElement;
    expect(JSON.parse(textarea.value).question).toBe('ok');

    fireEvent.change(textarea, { target: { value: '{bad' } });
    fireEvent.click(screen.getByRole('button', { name: '保存新用例' }));

    expect(screen.getByText(/JSON 解析失败/)).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(textarea.value).toBe('{bad');

    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify({
          question: 'ok',
          metadata: { score: 'not-number' },
        }),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存新用例' }));
    expect(screen.getByText('必须是数字')).toBeTruthy();
    expect(screen.getByText(/扩展信息\.分值（metadata\.score）/)).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify({ question: 'ok', metadata: { score: 2 } }),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存新用例' }));
    expect(onSubmit).toHaveBeenCalledWith({
      question: 'ok',
      metadata: { score: 2 },
    });
  });

  it('校验失败时不提交且保留未提交字段', () => {
    const onSubmit = vi.fn();
    render(
      <Harness
        initial={{ question: 'ok', answer: '保留的回答' }}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.change(screen.getByLabelText('题干'), {
      target: { value: '超过五个字符' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存新用例' }));
    expect(screen.getByText('长度 6 超过上限 5')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
    expect((screen.getByLabelText('题干') as HTMLInputElement).value).toBe(
      '超过五个字符',
    );
    expect((screen.getByLabelText('回答') as HTMLInputElement).value).toBe(
      '保留的回答',
    );

    fireEvent.change(screen.getByLabelText('题干'), {
      target: { value: 'ok' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存新用例' }));
    expect(onSubmit).toHaveBeenCalledWith({
      question: 'ok',
      answer: '保留的回答',
    });
  });

  it('包含外部键可选字段', () => {
    render(<Harness initial={{ question: 'ok' }} />);
    const input = screen.getByLabelText('外部键（可选）');
    expect(input).toBeTruthy();
  });

  it('schema 未声明 requiredFacts 时仍渲染并编辑契约 v2 事实，保留 expectedAnswer', () => {
    const onChangeSpy = vi.fn();
    function FactsHarness() {
      const [value, setValue] = useState<Record<string, any>>({
        question: 'ok',
        expectedAnswer: '参考答案',
        requiredFacts: [
          {
            factId: 'fact-1',
            factText: '原事实',
            essentiality: 'must_have',
            sourceRefs: [
              {
                documentVersionId: 'dv-1',
                docKey: 'doc-1',
                chunkId: 'chunk-1',
                sectionPath: '退款政策 > 到账时间',
              },
            ],
          },
        ],
      });
      return (
        <SchemaCaseForm
          schema={schema}
          value={value}
          onChange={(next) => {
            onChangeSpy(next);
            setValue(next);
          }}
        />
      );
    }
    render(<FactsHarness />);

    expect(
      screen.getByTestId('required-facts-contract-hint').textContent,
    ).toContain('must_have');
    expect((screen.getByLabelText('事实等级') as HTMLSelectElement).value).toBe(
      'must_have',
    );
    expect((screen.getByLabelText('事实 ID') as HTMLInputElement).value).toBe(
      'fact-1',
    );
    expect((screen.getByLabelText('事实文本') as HTMLInputElement).value).toBe(
      '原事实',
    );
    expect(
      (screen.getByLabelText('文档版本 ID') as HTMLInputElement).value,
    ).toBe('dv-1');
    expect((screen.getByLabelText('文档 Key') as HTMLInputElement).value).toBe(
      'doc-1',
    );
    expect((screen.getByLabelText('分块 ID') as HTMLInputElement).value).toBe(
      'chunk-1',
    );
    expect((screen.getByLabelText('章节路径') as HTMLInputElement).value).toBe(
      '退款政策 > 到账时间',
    );

    fireEvent.change(screen.getByLabelText('事实文本'), {
      target: { value: '新事实' },
    });
    const next = onChangeSpy.mock.calls.at(-1)?.[0];
    expect(next.expectedAnswer).toBe('参考答案');
    expect(next.requiredFacts).toEqual([
      {
        factId: 'fact-1',
        factText: '新事实',
        essentiality: 'must_have',
        sourceRefs: [
          {
            documentVersionId: 'dv-1',
            docKey: 'doc-1',
            chunkId: 'chunk-1',
            sectionPath: '退款政策 > 到账时间',
          },
        ],
      },
    ]);

    fireEvent.change(screen.getByLabelText('事实等级'), {
      target: { value: 'supporting' },
    });
    expect(
      onChangeSpy.mock.calls.at(-1)?.[0].requiredFacts[0].essentiality,
    ).toBe('supporting');
  });

  it('表单校验 must_have 精确来源与至少一条 must_have 并展示字段级错误', () => {
    const onSubmit = vi.fn();
    function ValidationHarness() {
      const [value, setValue] = useState<Record<string, any>>({
        question: 'ok',
        requiredFacts: [
          {
            factId: 'fact-1',
            factText: '退款 1-3 个工作日',
            essentiality: 'must_have',
            sourceRefs: [{ docKey: 'doc-1' }],
          },
        ],
      });
      return (
        <SchemaCaseForm
          schema={schema}
          value={value}
          onChange={setValue}
          onSubmit={onSubmit}
          submitLabel="保存新用例"
        />
      );
    }
    render(<ValidationHarness />);

    expect(screen.getByText(/must_have 事实至少需要一条同时包含/)).toBeTruthy();
    expect(
      screen.getByText(/来源引用（requiredFacts\[0\]\.sourceRefs）/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '保存新用例' }));
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('事实等级'), {
      target: { value: 'supporting' },
    });
    expect(
      screen.getByText('至少需要一条 essentiality=must_have 的事实'),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText('事实等级'), {
      target: { value: 'must_have' },
    });

    fireEvent.change(screen.getByLabelText('文档版本 ID'), {
      target: { value: 'dv-1' },
    });
    expect(
      screen.getByText(/精确来源必须同时填写 documentVersionId/),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText('分块 ID'), {
      target: { value: 'chunk-1' },
    });
    fireEvent.change(screen.getByLabelText('章节路径'), {
      target: { value: '退款政策 > 到账时间' },
    });
    expect(screen.queryByTestId('case-validation-errors')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '保存新用例' }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        requiredFacts: [
          {
            factId: 'fact-1',
            factText: '退款 1-3 个工作日',
            essentiality: 'must_have',
            sourceRefs: [
              {
                docKey: 'doc-1',
                documentVersionId: 'dv-1',
                chunkId: 'chunk-1',
                sectionPath: '退款政策 > 到账时间',
              },
            ],
          },
        ],
      }),
    );
  });

  it('legacy_v1 用例只读展示，显式逐条确认迁移且不自动填入 must_have', () => {
    const onSubmit = vi.fn();
    function LegacyHarness() {
      const [value, setValue] = useState<Record<string, any>>({
        question: 'ok',
        requiredFacts: [
          {
            factId: 'fact-legacy',
            factText: '历史事实',
            sourceRefs: [{ docKey: 'doc-legacy' }],
          },
        ],
      });
      return (
        <SchemaCaseForm
          schema={schema}
          value={value}
          onChange={setValue}
          onSubmit={onSubmit}
          submitLabel="保存迁移"
        />
      );
    }
    render(<LegacyHarness />);

    const readonly = screen.getByTestId('legacy-required-facts-readonly');
    expect(readonly.textContent).toContain('历史契约 v1');
    expect(readonly.textContent).toContain('fact-legacy');
    expect(readonly.textContent).toContain('docKey=doc-legacy');
    expect(readonly.textContent).toContain('documentVersionId=—');
    expect(screen.queryByLabelText('事实文本')).toBeNull();
    expect(screen.queryByLabelText('事实等级')).toBeNull();
    expect(screen.queryByRole('button', { name: '保存迁移' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '开始逐条确认迁移' }));
    expect((screen.getByLabelText('事实等级') as HTMLSelectElement).value).toBe(
      '',
    );
    expect(
      screen.getByTestId('legacy-migration-confirm').textContent,
    ).toContain('不会自动填入 must_have');

    fireEvent.change(screen.getByLabelText('事实文本'), {
      target: { value: '迁移后事实' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存迁移' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(
      screen.getByText(/请逐条确认第 1 条事实的等级与来源后再保存迁移/),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText('事实等级'), {
      target: { value: 'supporting' },
    });
    expect(
      screen.getByText('至少需要一条 essentiality=must_have 的事实'),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText('事实等级'), {
      target: { value: 'must_have' },
    });
    expect(screen.getByText(/must_have 事实至少需要一条同时包含/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('文档版本 ID'), {
      target: { value: 'dv-1' },
    });
    fireEvent.change(screen.getByLabelText('分块 ID'), {
      target: { value: 'chunk-1' },
    });
    fireEvent.change(screen.getByLabelText('章节路径'), {
      target: { value: '退款政策 > 到账时间' },
    });
    fireEvent.click(screen.getByLabelText('确认第 1 条事实等级与来源'));
    fireEvent.click(screen.getByRole('button', { name: '保存迁移' }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        requiredFacts: [
          {
            factId: 'fact-legacy',
            factText: '迁移后事实',
            essentiality: 'must_have',
            sourceRefs: [
              {
                docKey: 'doc-legacy',
                documentVersionId: 'dv-1',
                chunkId: 'chunk-1',
                sectionPath: '退款政策 > 到账时间',
              },
            ],
          },
        ],
      }),
    );
  });
});
