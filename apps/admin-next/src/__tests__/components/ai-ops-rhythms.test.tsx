import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import {
  FLOW_STEPS,
  RHYTHMS,
  RhythmCards,
  flowStepOf,
} from '@/components/ai-ops/rhythm-cards';
import { FlowStepBar } from '@/components/ai-ops/flow-step-bar';

describe('三条节奏常量', () => {
  it('每条节奏都有触发时机与 3 步以上', () => {
    expect(RHYTHMS).toHaveLength(3);
    for (const rhythm of RHYTHMS) {
      expect(rhythm.when).toBeTruthy();
      expect(rhythm.steps.length).toBeGreaterThanOrEqual(3);
    }
  });

  it('六条主路径页面都能在流程里找到步骤', () => {
    const paths = [
      '/ai-ops/quality',
      '/ai-ops/eval',
      '/ai-ops/knowledge-quality',
      '/ai-ops/annotations',
      '/ai-ops/reports',
      '/knowledge',
    ];
    for (const path of paths) {
      expect(flowStepOf(path), `${path} 缺少步骤`).toBeTruthy();
    }
    // 故障排查页不属于任何节奏，不应被套上步骤条。
    expect(flowStepOf('/ai-ops/runtime')).toBeUndefined();
  });

  it('FLOW_STEPS 的序号与总数与所属节奏一致', () => {
    for (const step of FLOW_STEPS) {
      const rhythm = RHYTHMS.find((item) => item.key === step.rhythmKey)!;
      expect(step.total).toBe(rhythm.steps.length);
      expect(rhythm.steps[step.index - 1].href).toBe(step.path);
    }
  });
});

describe('RhythmCards', () => {
  it('渲染三张卡，每张 3 步以上且带直达链接', () => {
    render(<RhythmCards />);

    expect(screen.getByText('每天：值班看异常')).toBeTruthy();
    expect(screen.getByText('每次发版：跑分与放行')).toBeTruthy();
    expect(screen.getByText('知识维护：文档进库')).toBeTruthy();
    expect(screen.getByRole('link', { name: '分诊答错反馈' })).toHaveAttribute(
      'href',
      '/ai-ops/quality',
    );
    expect(screen.getByRole('link', { name: '跑固定题集' })).toHaveAttribute(
      'href',
      '/ai-ops/eval',
    );
  });
});

describe('FlowStepBar', () => {
  it('展示第 N/M 步、上一步与下一步', () => {
    render(<FlowStepBar path="/ai-ops/knowledge-quality" />);

    expect(screen.getByText('第 2/4 步 · 测知识检索')).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: '上一步：跑固定题集' })
        .getAttribute('href'),
    ).toBe('/ai-ops/eval');
    expect(
      screen
        .getByRole('link', { name: '下一步：人工标注校准' })
        .getAttribute('href'),
    ).toBe('/ai-ops/annotations');
  });

  it('首步与末步给出边界文案', () => {
    const first = render(<FlowStepBar path="/ai-ops/quality" />);
    expect(screen.getByText('这是第一步')).toBeTruthy();
    first.unmount();

    render(<FlowStepBar path="/ai-ops/reports" />);
    expect(screen.getByText('走完这条节奏')).toBeTruthy();
  });

  it('未登记路径不渲染', () => {
    const { container } = render(<FlowStepBar path="/ai-ops/runtime" />);
    expect(container.innerHTML).toBe('');
  });
});
