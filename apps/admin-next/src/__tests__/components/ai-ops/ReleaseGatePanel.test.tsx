import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { makeUseRequest, repoUiMock } from '../../mocks/view-helpers';

const mockUseRequest = vi.hoisted(() => vi.fn());
const mockGetReleaseGateMode = vi.hoisted(() => vi.fn());
const mockSetReleaseGateMode = vi.hoisted(() => vi.fn());
const mockRole = vi.hoisted(() => ({ current: 'ADMIN' }));

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/api', () => ({
  aiQualityApi: {
    getReleaseGateMode: (...args: unknown[]) => mockGetReleaseGateMode(...args),
    setReleaseGateMode: (...args: unknown[]) => mockSetReleaseGateMode(...args),
  },
}));

vi.mock('@/lib/ai-ops-permissions', () => ({
  useAiOpsRole: () => mockRole.current,
  canSwitchReleaseGate: (role: string) =>
    role === 'ADMIN' || role === 'SUPER_ADMIN',
}));

vi.mock('@repo/ui', () => repoUiMock);

import { ReleaseGatePanel } from '@/components/ai-ops/ReleaseGatePanel';

const gate = { mode: 'advisory', source: 'db', raw: 'advisory' };

function wireRequests() {
  let index = 0;
  mockUseRequest.mockImplementation(
    (
      service: unknown,
      requestOptions?: { manual?: boolean; ready?: boolean },
    ) => {
      const call = index;
      index += 1;
      if (call === 0) {
        return {
          ...makeUseRequest(gate),
          ready: requestOptions?.ready,
          refresh: vi.fn(),
        };
      }
      return {
        ...makeUseRequest(undefined),
        run: vi.fn(async (arg?: unknown) => {
          if (typeof service === 'function') {
            await (service as (a?: unknown) => Promise<unknown>)(arg);
          }
        }),
      };
    },
  );
}

describe('ReleaseGatePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRole.current = 'ADMIN';
    mockGetReleaseGateMode.mockResolvedValue(gate);
    mockSetReleaseGateMode.mockResolvedValue({
      mode: 'enforce',
      previousMode: 'advisory',
    });
    wireRequests();
  });

  it('展示当前模式并支持切换', () => {
    render(<ReleaseGatePanel />);

    expect(screen.getByText('发布门禁')).toBeTruthy();
    expect(screen.getByText('仅提示')).toBeTruthy();
    expect(screen.getByText('来自显式配置')).toBeTruthy();

    fireEvent.click(screen.getByText('切到强制拦截'));
    expect(mockSetReleaseGateMode).toHaveBeenCalledWith('enforce');
  });

  it('VIEWER 不渲染且不发 GET 请求', () => {
    mockRole.current = 'VIEWER';
    render(<ReleaseGatePanel />);

    expect(screen.queryByText('发布门禁')).toBeNull();
    // GET 请求通过 ready:false 关闭。
    const firstCall = mockUseRequest.mock.calls[0];
    expect(firstCall[1]).toMatchObject({ ready: false });
  });

  it('加载失败时展示可重试的错误横幅', () => {
    mockUseRequest.mockImplementation(
      (service: unknown, options?: { manual?: boolean }) => {
        if (!options?.manual) {
          return {
            ...makeUseRequest(undefined),
            error: new Error('boom'),
            refresh: vi.fn(),
          };
        }
        return { ...makeUseRequest(undefined), run: vi.fn() };
      },
    );
    render(<ReleaseGatePanel />);
    expect(screen.getByText('发布开关加载失败，请重试')).toBeTruthy();
  });
});
