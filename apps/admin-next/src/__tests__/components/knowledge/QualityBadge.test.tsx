import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';

import { QualityBadge } from '@/components/knowledge/QualityBadge';

describe('QualityBadge 解析质量三档', () => {
  it('有检查明细时显示解析分数', () => {
    render(<QualityBadge score={100} hasChecks />);
    expect(screen.getByText(/100/)).toBeTruthy();
  });

  it('有明细但分数较低时仍显示分数，不显示未采集', () => {
    render(<QualityBadge score={25} hasChecks />);
    expect(screen.getByText(/25/)).toBeTruthy();
    expect(screen.queryByText('未采集')).toBeNull();
  });

  it('parseChecks 为空时显示「未采集」，即使分数非空也不冒充分数', () => {
    render(<QualityBadge score={100} hasChecks={false} />);
    expect(screen.getByText('未采集')).toBeTruthy();
    expect(screen.queryByText(/100/)).toBeNull();
  });

  it('分数字段缺失时显示「未采集」', () => {
    render(<QualityBadge score={null} hasChecks />);
    expect(screen.getByText('未采集')).toBeTruthy();
  });
});
