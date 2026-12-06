import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  makeUseRequest,
  PageHeaderMock,
  repoUiMock,
} from '../../mocks/view-helpers';

const mockUseRequest = vi.hoisted(() => vi.fn());
const mockGetAll = vi.hoisted(() => vi.fn());

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/api', () => ({
  intentExamplesApi: {
    getAll: (...args: unknown[]) => mockGetAll(...args),
    testClassification: vi.fn(),
    reindexDomain: vi.fn(),
    createDomain: vi.fn(),
    updateDomain: vi.fn(),
  },
}));

vi.mock('@/lib/ai-ops-permissions', () => ({
  useAiOpsRole: () => 'ADMIN',
  canManageIntentExamples: () => true,
}));

vi.mock('@/components/scaffold/PageHeader', () => ({
  PageHeader: PageHeaderMock,
}));

vi.mock('@repo/ui', () => repoUiMock);

import { IntentExamplesClient } from '@/components/intent-examples/IntentExamplesClient';

describe('IntentExamplesClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAll.mockResolvedValue([]);
    const results = [makeUseRequest([]), makeUseRequest(undefined)];
    let index = 0;
    mockUseRequest.mockImplementation(() => {
      const result = results[index % results.length];
      index += 1;
      return result;
    });
  });

  it('页面标签中文化，不残留英文界面文案', () => {
    render(<IntentExamplesClient />);

    expect(screen.getByText('意图例句')).toBeTruthy();
    expect(screen.getByText('意图分类测试')).toBeTruthy();
    expect(screen.getByText('新建意图域')).toBeTruthy();
    expect(screen.getByText('暂无意图域')).toBeTruthy();

    for (const raw of [
      'Intent Examples',
      'Test Classification',
      'Create Domain',
      'Domains',
      'Loading...',
      'No domains found',
      'Primary Intent:',
      'All Labels:',
      'Raw TOP-5 (pgvector):',
    ]) {
      expect(screen.queryByText(raw)).toBeNull();
    }
  });
});
