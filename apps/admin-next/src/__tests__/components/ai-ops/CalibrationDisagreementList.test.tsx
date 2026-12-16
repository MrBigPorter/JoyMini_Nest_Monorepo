import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { RunCalibrationDisagreement } from '@/type/types';
import { CalibrationDisagreementList } from '@/components/ai-ops/CalibrationDisagreementList';

function item(
  overrides: Partial<RunCalibrationDisagreement> = {},
): RunCalibrationDisagreement {
  return {
    caseId: 'case-1',
    conversationId: 'conv-1',
    question: '退货怎么退',
    judgeVerdict: 'partial',
    humanCorrectness: 'solved',
    judgeReason: '判官认为只回答了部分',
    humanComment: '实际解决了',
    labelerId: 'porter',
    ...overrides,
  };
}

describe('CalibrationDisagreementList', () => {
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
  });

  it('折叠行显示中文结论与方向，不显示英文 verdict 代码与长理由', () => {
    render(<CalibrationDisagreementList disagreements={[item()]} />);

    const row = screen.getByRole('listitem');
    expect(within(row).getByText('判官偏严')).toBeTruthy();
    expect(within(row).getByText('conv-1')).toBeTruthy();
    expect(within(row).getByText('判官 部分解决 / 人工 解决')).toBeTruthy();
    const list = screen.getByTestId('calibration-disagreements');
    expect(list.textContent).not.toContain('partial');
    expect(list.textContent).not.toContain('solved');
    expect(list.textContent).not.toContain('判官认为只回答了部分');
    expect(list.textContent).not.toContain('实际解决了');
  });

  it('展开后显示题目、判官理由、人工备注与操作', () => {
    render(<CalibrationDisagreementList disagreements={[item()]} />);

    const toggle = screen.getByRole('button', { name: '分歧详情 conv-1' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);

    expect(
      screen
        .getByRole('button', { name: '分歧详情 conv-1' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
    expect(screen.getByText(/退货怎么退/)).toBeTruthy();
    expect(screen.getByText(/判官认为只回答了部分/)).toBeTruthy();
    expect(screen.getByText(/实际解决了/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '复制标识' })).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '打开会话' }).getAttribute('href'),
    ).toBe('/ai-ops/context?conversationId=conv-1');
  });

  it('字段缺失或只读裁剪时不渲染对应区域且不出现 undefined/null', () => {
    render(
      <CalibrationDisagreementList
        disagreements={[
          item({
            question: null,
            judgeReason: null,
            humanComment: '',
          }),
        ]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '分歧详情 conv-1' }));
    const list = screen.getByTestId('calibration-disagreements');
    expect(list.textContent).not.toContain('题目');
    expect(list.textContent).not.toContain('判官理由');
    expect(list.textContent).not.toContain('人工备注');
    expect(list.textContent).not.toContain('undefined');
    expect(list.textContent).not.toContain('null');
    expect(screen.getByRole('button', { name: '复制标识' })).toBeTruthy();
  });

  it('方向筛选与标识搜索只过滤列表，顶部计数仍基于全量', () => {
    const rows = [
      item({
        conversationId: 'conv-strict',
        caseId: 'case-s',
        judgeVerdict: 'partial',
        humanCorrectness: 'solved',
      }),
      item({
        conversationId: 'conv-lenient',
        caseId: 'case-l',
        judgeVerdict: 'solved',
        humanCorrectness: 'unsolved',
      }),
      item({
        conversationId: 'conv-other',
        caseId: 'case-o',
        judgeVerdict: 'partial',
        humanCorrectness: 'unsolved',
      }),
    ];
    render(<CalibrationDisagreementList disagreements={rows} />);

    expect(screen.getByText('分歧 3 条')).toBeTruthy();
    expect(screen.getByText('判官偏严 1')).toBeTruthy();
    expect(screen.getByText('判官偏宽 1')).toBeTruthy();
    expect(screen.getByText('结论不同 1')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);

    fireEvent.change(screen.getByLabelText('按分歧方向筛选'), {
      target: { value: 'lenient' },
    });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('conv-lenient')).toBeTruthy();
    expect(screen.queryByText('conv-strict')).toBeNull();
    expect(screen.getByText('分歧 3 条')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('按分歧方向筛选'), {
      target: { value: 'all' },
    });
    fireEvent.change(screen.getByLabelText('搜索分歧标识'), {
      target: { value: 'CONV-STRICT' },
    });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('conv-strict')).toBeTruthy();
    expect(screen.getByText('分歧 3 条')).toBeTruthy();
  });

  it('只存在偏严/偏宽时不提供结论不同筛选项', () => {
    render(
      <CalibrationDisagreementList
        disagreements={[item({ conversationId: 'conv-strict' })]}
      />,
    );
    const select = screen.getByLabelText('按分歧方向筛选') as HTMLSelectElement;
    const values = Array.from(select.options).map((option) => option.value);
    expect(values).toEqual(['all', 'strict', 'lenient']);
    expect(screen.queryByText(/结论不同/)).toBeNull();
  });

  it('初始只渲染 10 条，加载更多每次增加 10 条并在展示完后消失', () => {
    const rows = Array.from({ length: 12 }, (_, index) =>
      item({
        conversationId: `conv-${index + 1}`,
        caseId: `case-${index + 1}`,
        labelerId: 'porter',
      }),
    );
    render(<CalibrationDisagreementList disagreements={rows} />);

    expect(screen.getAllByRole('button', { name: /^分歧详情 / })).toHaveLength(
      10,
    );

    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
    expect(screen.getAllByRole('button', { name: /^分歧详情 / })).toHaveLength(
      12,
    );
    expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull();
  });

  it('切换筛选或搜索后重新从 10 条开始展示', () => {
    const rows = Array.from({ length: 15 }, (_, index) =>
      item({
        conversationId: `conv-${index + 1}`,
        caseId: `case-${index + 1}`,
        labelerId: 'porter',
      }),
    );
    render(<CalibrationDisagreementList disagreements={rows} />);

    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
    expect(screen.getAllByRole('button', { name: /^分歧详情 / })).toHaveLength(
      15,
    );

    fireEvent.change(screen.getByLabelText('搜索分歧标识'), {
      target: { value: 'conv-' },
    });
    expect(screen.getAllByRole('button', { name: /^分歧详情 / })).toHaveLength(
      10,
    );
    expect(screen.getByRole('button', { name: '加载更多' })).toBeTruthy();
  });

  it('复制标识使用会话标识，只有用例标识时复制用例标识且不显示打开会话', async () => {
    render(
      <CalibrationDisagreementList
        disagreements={[
          item({ conversationId: 'conv-copy', caseId: 'case-copy' }),
          item({
            conversationId: null,
            caseId: 'case-only',
            labelerId: 'other',
          }),
        ]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '分歧详情 conv-copy' }));
    fireEvent.click(screen.getByRole('button', { name: '复制标识' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('conv-copy'));
    expect(await screen.findByRole('button', { name: '已复制' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '分歧详情 case-only' }));
    expect(screen.getByText('case-only')).toBeTruthy();
    expect(screen.queryByRole('link', { name: '打开会话' })).toBeNull();
    const copyButtons = screen.getAllByRole('button', { name: '复制标识' });
    fireEvent.click(copyButtons[0]);
    expect(writeText).toHaveBeenLastCalledWith('case-only');
  });

  it('切换筛选后收起已展开项', () => {
    const rows = [
      item({ conversationId: 'conv-strict' }),
      item({
        conversationId: 'conv-wide',
        caseId: 'case-w',
        judgeVerdict: 'solved',
        humanCorrectness: 'unsolved',
        labelerId: 'other',
      }),
    ];
    render(<CalibrationDisagreementList disagreements={rows} />);
    fireEvent.click(
      screen.getByRole('button', { name: '分歧详情 conv-strict' }),
    );
    expect(screen.getByRole('button', { name: '复制标识' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('按分歧方向筛选'), {
      target: { value: 'lenient' },
    });
    expect(screen.queryByRole('button', { name: '复制标识' })).toBeNull();
    const rowsEls = screen.getAllByRole('listitem');
    expect(rowsEls).toHaveLength(1);
    expect(within(rowsEls[0]).getByText('conv-wide')).toBeTruthy();
  });

  it('剪贴板不可用时复制静默降级且不抛错', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });
    render(<CalibrationDisagreementList disagreements={[item()]} />);
    fireEvent.click(screen.getByRole('button', { name: '分歧详情 conv-1' }));

    expect(() =>
      fireEvent.click(screen.getByRole('button', { name: '复制标识' })),
    ).not.toThrow();
    expect(screen.getByRole('button', { name: '复制标识' })).toBeTruthy();

    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true,
    });
    fireEvent.click(screen.getByRole('button', { name: '复制标识' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '复制标识' })).toBeTruthy(),
    );
  });

  it('筛选或搜索无匹配时显示空提示且不渲染条目', () => {
    render(<CalibrationDisagreementList disagreements={[item()]} />);

    fireEvent.change(screen.getByLabelText('搜索分歧标识'), {
      target: { value: 'no-such-id' },
    });
    expect(screen.getByText('没有匹配的分歧')).toBeTruthy();
    expect(screen.queryByRole('listitem')).toBeNull();
    expect(screen.getByText('分歧 1 条')).toBeTruthy();
  });
});
