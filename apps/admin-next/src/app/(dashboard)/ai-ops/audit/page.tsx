'use client';

import { useState } from 'react';
import { useRequest } from 'ahooks';
import { Button } from '@repo/ui';
import { adminOperationLogApi, aiOpsApi, aiQualityApi } from '@/api';
import { PageHeader } from '@/components/scaffold/PageHeader';
import { AiErrorBanner } from '@/components/ai-ops/AiErrorBanner';
import { errorMessage } from '@/lib/ai-ops-render-state';
import type {
  AdminOperationLog,
  AiFlowAudit,
  ReleaseGateMode,
} from '@/type/types';

const PAGE_SIZE = 20;

/** 治理操作的四类来源；查询时作为模块白名单一次带出。 */
const GOVERNANCE_MODULES = [
  'ai-ops-clusters',
  'ai-ops-alerts',
  'ai-eval',
  'ai-prompt',
] as const;

const MODULE_LABELS: Record<string, string> = {
  'ai-ops-clusters': '问题簇',
  'ai-ops-alerts': '告警',
  'ai-eval': '评测',
  'ai-prompt': '提示词',
};

const ACTION_LABELS: Record<string, string> = {
  'update-status': '更新状态',
  'assign-owner': '指派负责人',
  'set-fix-type': '设置修复类型',
  'create-regression': '创建回归',
  ack: '确认告警',
  promote: '晋升基线',
  cancel: '取消评测',
  'set-release-gate-mode': '切换发布开关',
  activate: '激活提示词',
  rollback: '回滚提示词',
};

const ACTION_OPTIONS = Object.entries(ACTION_LABELS).map(([value, label]) => ({
  value,
  label,
}));

const FLOW_ACTION_LABELS: Record<string, string> = {
  BIND: '绑定',
  SWITCH: '切换',
  ROLLBACK_DEFINITION: '回滚定义',
  ROLLBACK_STATE: '回滚状态',
};

type TabKey = 'operation-log' | 'flow-binding';

function labelOf(map: Record<string, string>, raw: string): string {
  return map[raw] ?? raw;
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

function formatChange(
  from: string | number | null | undefined,
  to: string | number | null | undefined,
): string {
  if (from === null || from === undefined) {
    if (to === null || to === undefined) return '—';
    return `— → ${to}`;
  }
  if (to === null || to === undefined) return `${from} → —`;
  return `${from} → ${to}`;
}

export default function AiGovernanceAuditPage() {
  const [tab, setTab] = useState<TabKey>('operation-log');

  // 治理操作（operation-log 来源）
  const [action, setAction] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);

  // 流程绑定（flow-binding 来源）
  const [conversationId, setConversationId] = useState('');
  const [flowType, setFlowType] = useState('');

  const {
    data: logData,
    loading: logLoading,
    error: logError,
    refresh: refreshLogs,
  } = useRequest(
    () =>
      adminOperationLogApi.getList({
        page,
        pageSize: PAGE_SIZE,
        module: [...GOVERNANCE_MODULES],
        ...(action ? { action } : {}),
        ...(from ? { startDate: from } : {}),
        ...(to ? { endDate: to } : {}),
      }),
    { refreshDeps: [page, action, from, to] },
  );

  const {
    data: flowData,
    loading: flowLoading,
    error: flowError,
    refresh: refreshFlows,
  } = useRequest(
    () =>
      aiOpsApi.getFlowAudit({
        ...(conversationId ? { conversationId } : {}),
        ...(flowType ? { flowType } : {}),
        limit: 100,
      }),
    { refreshDeps: [conversationId, flowType], ready: tab === 'flow-binding' },
  );

  const {
    data: gateData,
    loading: gateLoading,
    error: gateError,
    refresh: refreshGate,
  } = useRequest(() => aiQualityApi.getReleaseGateMode());

  const [gateActionError, setGateActionError] = useState<string | null>(null);

  const { run: applyGateMode, loading: gateSaving } = useRequest(
    async (mode: ReleaseGateMode) => {
      setGateActionError(null);
      try {
        await aiQualityApi.setReleaseGateMode(mode);
        // 切换会写一条审计；同时刷新开关与治理审计列表。
        await Promise.all([refreshGate(), refreshLogs()]);
      } catch (error) {
        setGateActionError(errorMessage(error));
      }
    },
    { manual: true },
  );

  const logs = (logData?.list ?? []) as AdminOperationLog[];
  const total = logData?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const flows = (flowData ?? []) as AiFlowAudit[];

  const resetPage = () => setPage(1);

  return (
    <div className="space-y-5 p-4">
      <PageHeader
        title="治理审计"
        description="簇/告警、评测、提示词与流程绑定操作留痕；按来源分开展示，不跨表合并分页"
      />

      <section className="rounded-xl border p-4 dark:border-white/10">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">发布门禁开关</h3>
            <p className="mt-1 text-xs text-gray-500">
              应用侧是单一真源；部署侧读取顺序：证据 releaseGateMode →
              本次部署输入 → 仓库变量 EVAL_GATE_MODE → advisory
            </p>
          </div>
        </div>

        {gateError ? (
          <div className="mt-3">
            <AiErrorBanner
              message="发布开关加载失败，请重试"
              onRetry={refreshGate}
            />
          </div>
        ) : null}
        {gateActionError ? (
          <div className="mt-3">
            <AiErrorBanner message={gateActionError} />
          </div>
        ) : null}

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg bg-gray-50 p-3 dark:bg-white/5">
            <div className="text-xs text-gray-500">应用开关（DB）</div>
            <div className="mt-1 font-mono text-sm">
              {gateLoading ? '加载中…' : (gateData?.mode ?? '未知')}
            </div>
            <div className="text-[11px] text-gray-400">
              {gateData?.source === 'db'
                ? '来自显式配置'
                : '缺失/非法/读取失败，按 advisory 回落'}
            </div>
          </div>
          <div className="rounded-lg bg-gray-50 p-3 dark:bg-white/5">
            <div className="text-xs text-gray-500">
              部署开关（发布时生效值）
            </div>
            <div className="mt-1 font-mono text-sm">
              {gateLoading ? '加载中…' : (gateData?.mode ?? '未知')}
            </div>
            <div className="text-[11px] text-gray-400">
              证据不可达时才回落到发布输入 / 仓库变量，应用无法直接读取 CI 变量
            </div>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          {(['advisory', 'enforce'] as const).map((mode) => (
            <Button
              key={mode}
              size="sm"
              variant={gateData?.mode === mode ? 'primary' : 'outline'}
              disabled={gateSaving || gateLoading || gateData?.mode === mode}
              onClick={() => applyGateMode(mode)}
            >
              切到 {mode}
            </Button>
          ))}
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant={tab === 'operation-log' ? 'primary' : 'outline'}
          aria-pressed={tab === 'operation-log'}
          onClick={() => setTab('operation-log')}
        >
          治理操作（{total}）
        </Button>
        <Button
          size="sm"
          variant={tab === 'flow-binding' ? 'primary' : 'outline'}
          aria-pressed={tab === 'flow-binding'}
          onClick={() => setTab('flow-binding')}
        >
          流程绑定（{flows.length}）
        </Button>
      </div>

      {tab === 'operation-log' ? (
        <section className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs text-gray-500">
              操作类型
              <select
                className="mt-1 block rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-sm dark:border-white/10"
                value={action}
                onChange={(e) => {
                  setAction(e.target.value);
                  resetPage();
                }}
              >
                <option value="">全部</option>
                {ACTION_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-gray-500">
              开始日期
              <input
                type="date"
                className="mt-1 block rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-sm dark:border-white/10"
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value);
                  resetPage();
                }}
              />
            </label>
            <label className="text-xs text-gray-500">
              结束日期
              <input
                type="date"
                className="mt-1 block rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-sm dark:border-white/10"
                value={to}
                onChange={(e) => {
                  setTo(e.target.value);
                  resetPage();
                }}
              />
            </label>
            <Button size="sm" variant="outline" onClick={refreshLogs}>
              刷新
            </Button>
          </div>

          {logError ? (
            <AiErrorBanner
              message="治理审计加载失败，请重试"
              onRetry={refreshLogs}
            />
          ) : null}

          {logLoading && logs.length === 0 ? (
            <p className="text-sm text-gray-500">加载中…</p>
          ) : null}

          {!logLoading && !logError && logs.length === 0 ? (
            <p className="rounded-xl border border-dashed p-6 text-center text-sm text-gray-500 dark:border-white/10">
              暂无审计记录
            </p>
          ) : null}

          {logs.length > 0 ? (
            <div className="overflow-x-auto rounded-xl border dark:border-white/10">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-gray-50 text-left text-xs text-gray-500 dark:border-white/10 dark:bg-white/5">
                    <th className="px-3 py-2 font-medium">时间</th>
                    <th className="px-3 py-2 font-medium">操作者</th>
                    <th className="px-3 py-2 font-medium">模块</th>
                    <th className="px-3 py-2 font-medium">动作</th>
                    <th className="px-3 py-2 font-medium">目标</th>
                    <th className="px-3 py-2 font-medium">变更</th>
                    <th className="px-3 py-2 font-medium">原因</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((row) => (
                    <tr
                      key={row.id}
                      className="border-b last:border-b-0 dark:border-white/5"
                    >
                      <td className="px-3 py-2 whitespace-nowrap text-xs text-gray-500">
                        {formatTime(row.createdAt)}
                      </td>
                      <td className="px-3 py-2">
                        {row.actor?.name ?? row.adminName}
                      </td>
                      <td className="px-3 py-2">
                        {labelOf(MODULE_LABELS, row.module)}
                      </td>
                      <td className="px-3 py-2">
                        {labelOf(ACTION_LABELS, row.action)}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs">
                        {row.target ?? '—'}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs">
                        {formatChange(row.from, row.to)}
                      </td>
                      <td className="px-3 py-2 text-xs text-gray-500">
                        {row.reason ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {total > 0 ? (
            <div className="flex items-center justify-between text-xs text-gray-500">
              <span>
                第 {page} / {totalPages} 页，共 {total} 条
              </span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  上一页
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  下一页
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      ) : (
        <section className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs text-gray-500">
              会话 ID
              <input
                className="mt-1 block rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-sm dark:border-white/10"
                value={conversationId}
                onChange={(e) => setConversationId(e.target.value)}
              />
            </label>
            <label className="text-xs text-gray-500">
              流程类型
              <input
                className="mt-1 block rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-sm dark:border-white/10"
                value={flowType}
                onChange={(e) => setFlowType(e.target.value)}
              />
            </label>
            <Button size="sm" variant="outline" onClick={refreshFlows}>
              刷新
            </Button>
          </div>

          {flowError ? (
            <AiErrorBanner
              message="流程绑定审计加载失败，请重试"
              onRetry={refreshFlows}
            />
          ) : null}

          {flowLoading && flows.length === 0 ? (
            <p className="text-sm text-gray-500">加载中…</p>
          ) : null}

          {!flowLoading && !flowError && flows.length === 0 ? (
            <p className="rounded-xl border border-dashed p-6 text-center text-sm text-gray-500 dark:border-white/10">
              暂无审计记录
            </p>
          ) : null}

          {flows.length > 0 ? (
            <div className="overflow-x-auto rounded-xl border dark:border-white/10">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-gray-50 text-left text-xs text-gray-500 dark:border-white/10 dark:bg-white/5">
                    <th className="px-3 py-2 font-medium">时间</th>
                    <th className="px-3 py-2 font-medium">动作</th>
                    <th className="px-3 py-2 font-medium">会话</th>
                    <th className="px-3 py-2 font-medium">流程类型</th>
                    <th className="px-3 py-2 font-medium">版本变化</th>
                    <th className="px-3 py-2 font-medium">原因</th>
                  </tr>
                </thead>
                <tbody>
                  {flows.map((row) => (
                    <tr
                      key={row.id}
                      className="border-b last:border-b-0 dark:border-white/5"
                    >
                      <td className="px-3 py-2 whitespace-nowrap text-xs text-gray-500">
                        {formatTime(row.createdAt)}
                      </td>
                      <td className="px-3 py-2">
                        {labelOf(FLOW_ACTION_LABELS, row.action)}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs">
                        {row.conversationId}
                      </td>
                      <td className="px-3 py-2">{row.flowType}</td>
                      <td className="px-3 py-2 font-mono text-xs">
                        {formatChange(row.fromVersionId, row.toVersionId)}
                      </td>
                      <td className="px-3 py-2 text-xs text-gray-500">
                        {row.reason ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      )}
    </div>
  );
}
