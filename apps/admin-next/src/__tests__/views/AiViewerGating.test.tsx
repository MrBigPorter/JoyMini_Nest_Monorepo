import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  makeUseRequest,
  PageHeaderMock,
  repoUiMock,
} from '../mocks/view-helpers';

// 角色按测试切换；其余导出保留真实实现，避免把被测逻辑一起 mock 掉。
const mockRole = vi.hoisted(() => ({ current: 'VIEWER' }));
const mockUseRequest = vi.hoisted(() => vi.fn());

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/lib/ai-ops-permissions', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/ai-ops-permissions')>();
  return { ...actual, useAiOpsRole: () => mockRole.current };
});

vi.mock('@/api', () => ({
  intentExamplesApi: {
    getAll: vi.fn().mockResolvedValue([]),
    testClassification: vi.fn(),
    reindexDomain: vi.fn(),
    createDomain: vi.fn(),
    updateDomain: vi.fn(),
  },
  supportChannelApi: {
    getList: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    toggle: vi.fn(),
  },
  chatApi: { getUploadToken: vi.fn() },
  adminOperationLogApi: { getList: vi.fn(), getFacets: vi.fn() },
  aiOpsApi: { getFlowAudit: vi.fn() },
  aiQualityApi: { getReleaseGateMode: vi.fn(), setReleaseGateMode: vi.fn() },
}));

vi.mock('@/store/useToastStore', () => ({
  useToastStore: (sel: (s: { addToast: () => void }) => unknown) =>
    sel({ addToast: vi.fn() }),
}));

vi.mock('@/components/scaffold/PageHeader', () => ({
  PageHeader: PageHeaderMock,
}));

vi.mock('@repo/ui', () => repoUiMock);

import {
  canManageIntentExamples,
  canManageKnowledge,
  canManagePrompts,
  canManageSupportChannels,
  canSwitchReleaseGate,
} from '@/lib/ai-ops-permissions';
import { IntentExamplesClient } from '@/components/intent-examples/IntentExamplesClient';
import { SupportChannels } from '@/components/support-channels/SupportChannelsClient';
import AiGovernanceAuditPage from '@/app/(dashboard)/ai-ops/audit/page';

const WRITE_HELPERS = {
  canManageKnowledge,
  canManagePrompts,
  canManageIntentExamples,
  canManageSupportChannels,
  canSwitchReleaseGate,
};

const channelRow = {
  id: 'official_platform_support_v1',
  name: 'Lucky Support',
  description: 'General',
  botUserId: 'bot_1',
  isActive: true,
  createdAt: '',
  updatedAt: '',
  botUser: {
    id: 'bot_1',
    nickname: 'Lucky Support',
    avatar: null,
    isRobot: true,
  },
};

describe('VIEWER 写入口收敛', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRole.current = 'VIEWER';
    mockUseRequest.mockImplementation(() => makeUseRequest(undefined));
  });

  it('五个写权限判断对 VIEWER 全部关闭、对 ADMIN 全部打开', () => {
    for (const [name, canWrite] of Object.entries(WRITE_HELPERS)) {
      expect(canWrite('viewer'), `${name} 应拒绝 viewer`).toBe(false);
      expect(canWrite('VIEWER'), `${name} 应拒绝 VIEWER`).toBe(false);
      expect(canWrite('ADMIN'), `${name} 应允许 ADMIN`).toBe(true);
      expect(canWrite('SUPER_ADMIN'), `${name} 应允许 SUPER_ADMIN`).toBe(true);
    }
    // Prompt 写权限后端也允许 EDITOR；其余仍只认 ADMIN/SUPER_ADMIN。
    expect(canManagePrompts('EDITOR')).toBe(true);
    expect(canManageKnowledge('EDITOR')).toBe(false);
  });

  it('意图例句：VIEWER 看不到新建入口，ADMIN 可见', () => {
    const results = [makeUseRequest([]), makeUseRequest(undefined)];
    let index = 0;
    mockUseRequest.mockImplementation(
      () => results[index++ % results.length],
    );

    const { unmount } = render(<IntentExamplesClient />);
    expect(screen.queryByText('新建意图域')).toBeNull();
    unmount();

    mockRole.current = 'ADMIN';
    index = 0;
    render(<IntentExamplesClient />);
    expect(screen.getByText('新建意图域')).toBeTruthy();
  });

  it('客服渠道：VIEWER 看不到新建/暂停按钮，ADMIN 可见', () => {
    mockUseRequest.mockReturnValue(
      makeUseRequest({ list: [channelRow], total: 1, page: 1, pageSize: 20 }),
    );

    const { unmount } = render(<SupportChannels />);
    expect(screen.getByText('Lucky Support')).toBeTruthy();
    expect(screen.queryByText('+ New Channel')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    unmount();

    mockRole.current = 'ADMIN';
    render(<SupportChannels />);
    expect(screen.getByText('+ New Channel')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
  });

  it('发布门禁：VIEWER 看不到切换按钮，ADMIN 可见', () => {
    const { unmount } = render(<AiGovernanceAuditPage />);
    expect(screen.getByText('仅管理员可查看与切换发布门禁')).toBeTruthy();
    // 两张开关卡都不把「无权读取」显示成「未知」。
    expect(screen.getAllByText('仅管理员可见')).toHaveLength(2);
    expect(screen.queryByText('切到强制拦截')).toBeNull();
    expect(screen.queryByText('切到仅提示')).toBeNull();
    unmount();

    mockRole.current = 'ADMIN';
    render(<AiGovernanceAuditPage />);
    expect(screen.getByText('切到强制拦截')).toBeTruthy();
  });
});
