'use client';

import { useMemo, useState } from 'react';
import { useRequest } from 'ahooks';
import { Button } from '@repo/ui';
import { adminOperationLogApi, aiOpsApi, aiQualityApi } from '@/api';
import { PageHeader } from '@/components/scaffold/PageHeader';
import { AiErrorBanner } from '@/components/ai-ops/AiErrorBanner';
import {
  AuditTimeline,
  type AuditTimelineEntry,
} from '@/components/ai-ops/AuditTimeline';
import { AuditDetailDrawer } from '@/components/ai-ops/AuditDetailDrawer';
import { errorMessage } from '@/lib/ai-ops-render-state';
import { canSwitchReleaseGate, useAiOpsRole } from '@/lib/ai-ops-permissions';
import {
  AUDIT_ACTION_LABELS,
  AUDIT_MODULE_OPTIONS,
  auditActionLabel,
} from '@/lib/audit-labels';
import type {
  AdminOperationLog,
  AiFlowAudit,
  AuditFacets,
  ReleaseGateMode,
} from '@/type/types';

const PAGE_SIZE = 20;

/** 发布门禁模式：页面只展示中文语义，原始枚举留在 title/接口里。 */
const GATE_MODE_LABELS: Record<ReleaseGateMode, string> = {
  advisory: '仅提示',
  enforce: '强制拦截',
};

function gateModeLabel(mode?: string | null): string {
  if (!mode) return '未知';
  return GATE_MODE_LABELS[mode as ReleaseGateMode] ?? mode;
}

type TabKey = 'operation-log' | 'flow-binding';

const ALL_ACTION_VALUES = Object.keys(AUDIT_ACTION_LABELS);

/** 已知 module 与分面里出现的未知 module 的并集；未知 module 不隐藏。 */
function buildModuleOptions(facets?: AuditFacets) {
  const counts = new Map<string, number>();
  for (const entry of facets?.modules ?? []) {
    counts.set(entry.value, entry.count);
  }

  const known = AUDIT_MODULE_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
    count: counts.get(option.value),
  }));
  const knownValues = new Set(known.map((option) => option.value));
  const unknown = (facets?.modules ?? [])
    .filter((entry) => !knownValues.has(entry.value))
    .map((entry) => ({
      value: entry.value,
      label: entry.value,
      count: entry.count,
    }));

  return [...known, ...unknown];
}

/** 选定 module 后可用的 action：来自 facets 的 module+action 组合。 */
function actionsForModules(
  facets: AuditFacets | undefined,
  modules: string[],
): string[] {
  if (modules.length === 0) return ALL_ACTION_VALUES;
  const actions = new Set<string>();
  for (const pair of facets?.pairs ?? []) {
    if (modules.includes(pair.module)) actions.add(pair.action);
  }
  // 刚上线的 module 可能还没有分面数据，回退到全部动作，避免筛不出东西。
  return actions.size > 0 ? [...actions].sort() : ALL_ACTION_VALUES;
}

function toLogEntry(row: AdminOperationLog): AuditTimelineEntry {
  return {
    id: row.id,
    createdAt: row.createdAt,
    actorName: row.actor?.name ?? row.adminName,
    actorId: row.actor?.id ?? row.adminId,
    module: row.module,
    action: row.action,
    target: row.target ?? null,
    from: row.from ?? null,
    to: row.to ?? null,
    reason: row.reason ?? null,
    requestId: row.requestId ?? null,
    source: row.source ?? 'operation-log',
    details: row.details,
  };
}

function toFlowEntry(row: AiFlowAudit): AuditTimelineEntry {
  return {
    id: row.id,
    createdAt: row.createdAt,
    actorName: row.actorId ?? '—',
    actorId: row.actorId ?? null,
    module: 'ai-flows',
    action: row.action,
    target: row.conversationId,
    from: row.fromVersionId ?? null,
    to: row.toVersionId ?? null,
    reason: row.reason ?? null,
    requestId: null,
    source: 'flow-binding',
    details: null,
  };
}

export default function AiGovernanceAuditPage() {
  const role = useAiOpsRole();
  const canSwitchGate = canSwitchReleaseGate(role);
  const [tab, setTab] = useState<TabKey>('operation-log');

  // 治理操作（operation-log 来源）
  const [selectedModules, setSelectedModules] = useState<string[]>([]);
  const [action, setAction] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [selectedEntry, setSelectedEntry] = useState<AuditTimelineEntry | null>(
    null,
  );

  // 流程绑定（flow-binding 来源）
  const [conversationId, setConversationId] = useState('');
  const [flowType, setFlowType] = useState('');

  const { data: facets } = useRequest(() => adminOperationLogApi.getFacets(), {
    refreshDeps: [tab],
  });

  const moduleOptions = useMemo(() => buildModuleOptions(facets), [facets]);
  const actionValues = useMemo(
    () => actionsForModules(facets, selectedModules),
    [facets, selectedModules],
  );
  const actionOptions = useMemo(() => {
    const values = [...actionValues];
    if (action && !values.includes(action)) values.unshift(action);
    return values.map((value) => ({
      value,
      label: auditActionLabel(value),
    }));
  }, [actionValues, action]);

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
        ...(selectedModules.length > 0 ? { module: selectedModules } : {}),
        ...(action ? { action } : {}),
        ...(from ? { startDate: from } : {}),
        ...(to ? { endDate: to } : {}),
      }),
    { refreshDeps: [page, selectedModules, action, from, to] },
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
  } = useRequest(() => aiQualityApi.getReleaseGateMode(), {
    // 后端 GET 只允许 ADMIN/SUPER_ADMIN；VIEWER 不发请求，避免把 403 显示成「加载失败」。
    ready: canSwitchGate,
  });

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
  const logEntries = logs.map(toLogEntry);
  const flowEntries = flows.map(toFlowEntry);

  const resetPage = () => setPage(1);

  const toggleModule = (value: string) => {
    const next = selectedModules.includes(value)
      ? selectedModules.filter((entry) => entry !== value)
      : [...selectedModules, value];
    setSelectedModules(next);
    // action 与 module 联动：切走后不可用的动作立即清空。
    if (action && !actionsForModules(facets, next).includes(action)) {
      setAction('');
    }
    resetPage();
  };

  const clearModules = () => {
    setSelectedModules([]);
    resetPage();
  };

  return (
    <div className="space-y-5 p-4">
      <PageHeader
        title="治理审计"
        description="全部 AI 治理写操作留痕；模块与动作来自后端分面，未知模块不隐藏；按来源分开展示，不跨表合并分页"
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
            <div className="mt-1 text-sm" title={gateData?.mode ?? undefined}>
              {!canSwitchGate
                ? '仅管理员可见'
                : gateLoading
                  ? '加载中…'
                  : gateModeLabel(gateData?.mode)}
            </div>
            <div className="text-[11px] text-gray-400">
              {!canSwitchGate
                ? '仅管理员可查看与切换发布门禁'
                : gateData?.source === 'db'
                  ? '来自显式配置'
                  : '缺失/非法/读取失败，按「仅提示」回落'}
            </div>
          </div>
          <div className="rounded-lg bg-gray-50 p-3 dark:bg-white/5">
            <div className="text-xs text-gray-500">
              部署开关（发布时生效值）
            </div>
            <div className="mt-1 text-sm" title={gateData?.mode ?? undefined}>
              {!canSwitchGate
                ? '仅管理员可见'
                : gateLoading
                  ? '加载中…'
                  : gateModeLabel(gateData?.mode)}
            </div>
            <div className="text-[11px] text-gray-400">
              证据不可达时才回落到发布输入 / 仓库变量，应用无法直接读取 CI 变量
            </div>
          </div>
        </div>

        {canSwitchGate && (
          <div className="mt-3 flex flex-wrap gap-2">
            {(['advisory', 'enforce'] as const).map((mode) => (
              <Button
                key={mode}
                size="sm"
                variant={gateData?.mode === mode ? 'primary' : 'outline'}
                disabled={gateSaving || gateLoading || gateData?.mode === mode}
                onClick={() => applyGateMode(mode)}
              >
                切到{GATE_MODE_LABELS[mode]}
              </Button>
            ))}
          </div>
        )}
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
          <div className="space-y-2">
            <div className="text-xs text-gray-500">模块（可多选）</div>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant={selectedModules.length === 0 ? 'primary' : 'outline'}
                aria-pressed={selectedModules.length === 0}
                onClick={clearModules}
              >
                全部
              </Button>
              {moduleOptions.map((option) => (
                <Button
                  key={option.value}
                  size="sm"
                  variant={
                    selectedModules.includes(option.value)
                      ? 'primary'
                      : 'outline'
                  }
                  aria-pressed={selectedModules.includes(option.value)}
                  onClick={() => toggleModule(option.value)}
                >
                  {option.label}
                  {option.count !== undefined ? `（${option.count}）` : ''}
                </Button>
              ))}
            </div>
          </div>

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
                {actionOptions.map((option) => (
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

          {!logLoading && !logError ? (
            <AuditTimeline
              entries={logEntries}
              selectedId={selectedEntry?.id}
              onSelect={setSelectedEntry}
            />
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

          {!flowLoading && !flowError ? (
            <AuditTimeline
              entries={flowEntries}
              selectedId={selectedEntry?.id}
              onSelect={setSelectedEntry}
            />
          ) : null}
        </section>
      )}

      <AuditDetailDrawer
        entry={selectedEntry}
        onClose={() => setSelectedEntry(null)}
      />
    </div>
  );
}
