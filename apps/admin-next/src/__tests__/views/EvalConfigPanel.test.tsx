import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { makeUseRequest, repoUiMock } from '../mocks/view-helpers';

const mockUseRequest = vi.hoisted(() => vi.fn());
const mockRole = vi.hoisted(() => ({ current: 'ADMIN' }));

const mockListEvaluators = vi.hoisted(() => vi.fn());
const mockListEvaluatorVersions = vi.hoisted(() => vi.fn());
const mockCreateEvaluatorVersion = vi.hoisted(() => vi.fn());
const mockActivateEvaluatorVersion = vi.hoisted(() => vi.fn());
const mockDeactivateEvaluator = vi.hoisted(() => vi.fn());
const mockDeleteEvaluatorVersion = vi.hoisted(() => vi.fn());
const mockRestoreEvaluatorVersion = vi.hoisted(() => vi.fn());
const mockListRules = vi.hoisted(() => vi.fn());
const mockAppendRuleVersion = vi.hoisted(() => vi.fn());
const mockAssignRuleEvaluator = vi.hoisted(() => vi.fn());
const mockDisableRuleAssignment = vi.hoisted(() => vi.fn());

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/api', () => ({
  aiQualityApi: {
    listEvaluators: mockListEvaluators,
    listEvaluatorVersions: mockListEvaluatorVersions,
    createEvaluatorVersion: mockCreateEvaluatorVersion,
    activateEvaluatorVersion: mockActivateEvaluatorVersion,
    deactivateEvaluator: mockDeactivateEvaluator,
    deleteEvaluatorVersion: mockDeleteEvaluatorVersion,
    restoreEvaluatorVersion: mockRestoreEvaluatorVersion,
    listRules: mockListRules,
    appendRuleVersion: mockAppendRuleVersion,
    assignRuleEvaluator: mockAssignRuleEvaluator,
    disableRuleAssignment: mockDisableRuleAssignment,
  },
}));

// 权限函数本体由 eval-config-api.test.ts 覆盖；这里只切换角色。
vi.mock('@/lib/ai-ops-permissions', () => ({
  useAiOpsRole: () => mockRole.current,
  canManageEvalConfig: (role: string) =>
    role === 'SUPER_ADMIN' || role === 'ADMIN',
}));

vi.mock('@repo/ui', () => repoUiMock);

import { EvalConfigPanel } from '@/components/ai-ops/eval-config-panel';

const activeVersion = {
  id: 'ver-2',
  evaluatorId: 'eval-1',
  version: 2,
  promptTemplate: '你是评测判官',
  promptHash: 'hash-2',
  model: 'deepseek-chat',
  vendor: 'deepseek',
  modelParams: { temperature: 0 },
  outputDefinition: { scoreType: 'BOOLEAN' },
  variableMapping: { answer: 'ANSWER' },
  isDeleted: false,
};

const previousVersion = {
  ...activeVersion,
  id: 'ver-1',
  version: 1,
  model: 'deepseek-r1',
  outputDefinition: { scoreType: 'NUMERIC' },
};

function makeEvaluator(overrides: Record<string, unknown> = {}) {
  return {
    id: 'eval-1',
    key: 'rag-faithfulness',
    name: '忠实度判官',
    source: 'BUILTIN',
    activeVersionId: 'ver-2',
    activeVersion,
    versions: [activeVersion, previousVersion],
    ...overrides,
  };
}

function makeRule(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rule-2',
    ruleKey: 'rag-quality',
    name: 'RAG 质量规则',
    version: 2,
    targetObject: 'EXTERNAL_RUN',
    sampling: 1,
    delayMs: 0,
    isCurrent: true,
    assignments: [
      {
        id: 'assign-1',
        ruleId: 'rule-2',
        evaluatorVersionId: 'ver-2',
        enabledAt: '2026-12-01T00:00:00.000Z',
        disabledAt: null,
        active: true,
        evaluatorVersion: {
          id: 'ver-2',
          version: 2,
          model: 'deepseek-chat',
          vendor: 'deepseek',
          evaluator: { key: 'rag-faithfulness', name: '忠实度判官' },
        },
      },
    ],
    ...overrides,
  };
}

type PanelOptions = {
  evaluators?: unknown[];
  evaluatorsLoading?: boolean;
  evaluatorsError?: unknown;
  versions?: unknown[];
  versionsLoading?: boolean;
  rules?: unknown[];
  rulesLoading?: boolean;
  rulesError?: unknown;
};

function setup(options: PanelOptions = {}) {
  mockUseRequest.mockImplementation((service: unknown, opts?: any) => {
    if (service === mockListEvaluators) {
      return {
        ...makeUseRequest(
          options.evaluators ?? [makeEvaluator()],
          options.evaluatorsLoading ?? false,
        ),
        ...(options.evaluatorsError ? { error: options.evaluatorsError } : {}),
        refresh: vi.fn(),
      };
    }
    // 版本历史 hook 是本面板唯一带 refreshDeps 的请求；真正执行 service
    // 以便断言选中判官后按 id 拉取版本。
    if (opts && Array.isArray(opts.refreshDeps)) {
      if (typeof service === 'function') void (service as () => unknown)();
      return {
        ...makeUseRequest(
          options.versions ?? [activeVersion, previousVersion],
          options.versionsLoading ?? false,
        ),
        refresh: vi.fn(),
      };
    }
    if (service === mockListRules) {
      return {
        ...makeUseRequest(options.rules ?? [], options.rulesLoading ?? false),
        ...(options.rulesError ? { error: options.rulesError } : {}),
        refresh: vi.fn(),
      };
    }
    return makeUseRequest(undefined);
  });
  return render(<EvalConfigPanel />);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRole.current = 'ADMIN';
  mockCreateEvaluatorVersion.mockResolvedValue({ id: 'ver-3', version: 3 });
  mockActivateEvaluatorVersion.mockResolvedValue({});
  mockDeactivateEvaluator.mockResolvedValue({});
  mockDeleteEvaluatorVersion.mockResolvedValue({});
  mockRestoreEvaluatorVersion.mockResolvedValue({});
  mockAppendRuleVersion.mockResolvedValue({ version: 3 });
  mockAssignRuleEvaluator.mockResolvedValue({});
  mockDisableRuleAssignment.mockResolvedValue({});
});

describe('EvalConfigPanel · Evaluator', () => {
  it('复制为新版本预填激活版本，提交携带 expectedVersion', async () => {
    setup({ evaluators: [makeEvaluator({ source: 'CUSTOM' })] });
    fireEvent.click(
      await screen.findByRole('button', { name: '复制为新版本' }),
    );

    const prompt = screen.getByLabelText('Prompt 模板') as HTMLTextAreaElement;
    expect(prompt.value).toBe('你是评测判官');

    fireEvent.click(screen.getByRole('button', { name: '保存为新版本' }));

    await waitFor(() => {
      expect(mockCreateEvaluatorVersion).toHaveBeenCalledWith(
        'eval-1',
        expect.objectContaining({
          promptTemplate: '你是评测判官',
          model: 'deepseek-chat',
          vendor: 'deepseek',
          expectedVersion: 2,
        }),
      );
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      '已复制为 v3 并激活',
    );
    // 激活版本没有原地编辑入口：只有「复制为新版本」。
    expect(screen.queryByRole('button', { name: /编辑/ })).toBeNull();
  });

  it('版本历史展示历史版本，激活旧版本即回滚', async () => {
    setup();
    fireEvent.click(await screen.findByRole('button', { name: '版本历史' }));

    await waitFor(() => {
      expect(mockListEvaluatorVersions).toHaveBeenCalledWith('eval-1');
    });
    expect(await screen.findByText('版本历史')).toBeInTheDocument();
    const rows = screen.getAllByText(/^v[12]$/);
    expect(rows).toHaveLength(2);
    expect(screen.getByText('当前激活')).toBeInTheDocument();
    expect(screen.getByText(/deepseek-r1/)).toBeInTheDocument();

    const activateButtons = screen.getAllByRole('button', { name: '激活' });
    const rollback = activateButtons.find(
      (button) => !(button as HTMLButtonElement).disabled,
    );
    expect(rollback).toBeDefined();
    fireEvent.click(rollback!);

    await waitFor(() => {
      expect(mockActivateEvaluatorVersion).toHaveBeenCalledWith(
        'eval-1',
        'ver-1',
        { expectedVersion: 2 },
      );
    });
    expect(await screen.findByRole('status')).toHaveTextContent('已激活 v1');
  });

  it('VIEWER 只读：隐藏写按钮并提示权限', async () => {
    mockRole.current = 'VIEWER';
    setup();

    expect(
      await screen.findByText('VIEWER 只读，写操作需 ADMIN / SUPER_ADMIN'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '复制为新版本' })).toBeNull();
    expect(screen.queryByRole('button', { name: '停用' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '版本历史' }));
    await screen.findByText(/deepseek-r1/);
    expect(screen.queryByRole('button', { name: '激活' })).toBeNull();
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull();
  });

  it('加载、空列表与列表错误都有可读状态', async () => {
    const { unmount } = setup({ evaluators: [], evaluatorsLoading: true });
    expect(await screen.findByText('加载判官…')).toBeInTheDocument();
    unmount();

    const empty = setup({ evaluators: [] });
    expect(await empty.findByText('暂无判官配置')).toBeInTheDocument();
    empty.unmount();

    setup({ evaluatorsError: new Error('boom') });
    expect(await screen.findByText('判官列表加载失败')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });

  it('接口 403 时显示后端可读提示', async () => {
    mockCreateEvaluatorVersion.mockRejectedValue({
      response: { data: { message: '无权限执行该操作' } },
    });
    setup({ evaluators: [makeEvaluator({ source: 'CUSTOM' })] });

    fireEvent.click(
      await screen.findByRole('button', { name: '复制为新版本' }),
    );
    fireEvent.click(screen.getByRole('button', { name: '保存为新版本' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      '无权限执行该操作',
    );
  });
});

describe('EvalConfigPanel · 规则与指派', () => {
  async function openRules(rules: unknown[]) {
    setup({ rules });
    fireEvent.click(await screen.findByRole('button', { name: '规则与指派' }));
    return screen.findByText('RAG 质量规则');
  }

  it('展示当前/历史版本与指派状态，停用指派调用接口', async () => {
    const disabledAssignment = {
      id: 'assign-0',
      ruleId: 'rule-2',
      evaluatorVersionId: 'ver-1',
      enabledAt: '2026-11-01T00:00:00.000Z',
      disabledAt: '2026-11-20T00:00:00.000Z',
      active: false,
      evaluatorVersion: {
        id: 'ver-1',
        version: 1,
        model: 'deepseek-r1',
        vendor: 'deepseek',
        evaluator: { key: 'rag-faithfulness', name: '忠实度判官' },
      },
    };
    await openRules([
      makeRule({
        assignments: [...makeRule().assignments, disabledAssignment],
      }),
      makeRule({
        id: 'rule-1',
        version: 1,
        name: '旧规则',
        isCurrent: false,
        assignments: [],
      }),
    ]);

    expect(screen.getByText('当前版本')).toBeInTheDocument();
    expect(screen.getByText('启用中')).toBeInTheDocument();
    // 停用的指派保留生效区间，且不再提供停用按钮。
    expect(screen.getByText('已停用')).toBeInTheDocument();
    expect(screen.getByText(/–/)).toBeInTheDocument();
    expect(screen.getByText('历史版本（1）')).toBeInTheDocument();
    expect(screen.getByText(/旧规则/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '配置' }));
    const disableButtons = await screen.findAllByRole('button', {
      name: '停用指派',
    });
    expect(disableButtons).toHaveLength(1);
    fireEvent.click(disableButtons[0]);

    await waitFor(() => {
      expect(mockDisableRuleAssignment).toHaveBeenCalledWith('assign-1', {
        expectedVersion: 2,
      });
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      '已停用指派，历史分数不变',
    );
  });

  it('追加规则版本与指派携带 expectedVersion', async () => {
    await openRules([makeRule()]);
    fireEvent.click(screen.getByRole('button', { name: '配置' }));

    fireEvent.click(screen.getByRole('button', { name: '追加新版本' }));
    await waitFor(() => {
      expect(mockAppendRuleVersion).toHaveBeenCalledWith(
        expect.objectContaining({
          ruleKey: 'rag-quality',
          name: 'RAG 质量规则',
          targetObject: 'EXTERNAL_RUN',
          sampling: 1,
          expectedVersion: 2,
        }),
      );
    });
    expect(await screen.findByRole('status')).toHaveTextContent('已追加 v3');

    const select = screen.getByLabelText('指派判官 rag-quality');
    expect(within(select).getByText('忠实度判官 v2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '指派' }));

    await waitFor(() => {
      expect(mockAssignRuleEvaluator).toHaveBeenCalledWith('rule-2', {
        evaluatorVersionId: 'ver-2',
        expectedVersion: 2,
      });
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      '已指派（重复指派幂等）',
    );
  });
});
