'use client';

import { useEffect, useMemo, useState } from 'react';
import { useDebounce, useRequest } from 'ahooks';
import { Button } from '@repo/ui';
import { adminOperationLogApi, aiOpsApi } from '@/api';
import { PageHeader } from '@/components/scaffold/PageHeader';
import { Pagination } from '@/components/scaffold/Pagination';
import { AiErrorBanner } from '@/components/ai-ops/AiErrorBanner';
import {
  AuditTimeline,
  type AuditTimelineEntry,
} from '@/components/ai-ops/AuditTimeline';
import { AuditDetailDrawer } from '@/components/ai-ops/AuditDetailDrawer';
import {
  actionsForModules,
  buildActionOptions,
  buildModuleOptions,
} from '@/lib/audit-options';
import type { AdminOperationLog, AiFlowAudit, AuditFacets } from '@/type/types';

const PAGE_SIZE = 20;

type TabKey = 'operation-log' | 'flow-binding';

/** 流程类型没有独立枚举接口，这里给出常见值提示，仍允许自由输入。 */
const FLOW_TYPE_SUGGESTIONS = [
  'DEPOSIT',
  'WITHDRAWAL',
  'COUPON_CLAIM',
  'BALANCE_QUERY',
  'ORDER_QUERY',
  'COUPON_QUERY',
  'POLICY',
  'GENERAL',
];

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'operation-log', label: '操作日志' },
  { key: 'flow-binding', label: '流程绑定' },
];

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
  const [tab, setTab] = useState<TabKey>('operation-log');

  // 治理操作（operation-log 来源）
  const [selectedModules, setSelectedModules] = useState<string[]>([]);
  const [showAllModules, setShowAllModules] = useState(false);
  const [action, setAction] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [selectedEntry, setSelectedEntry] = useState<AuditTimelineEntry | null>(
    null,
  );

  // 流程绑定（flow-binding 来源）
  const [conversationIdInput, setConversationIdInput] = useState('');
  const [flowTypeInput, setFlowTypeInput] = useState('');
  const conversationId = useDebounce(conversationIdInput, { wait: 300 });
  const flowType = useDebounce(flowTypeInput, { wait: 300 });

  // 分面是近 7 天滚动窗口，进入页面拉一次即可；刷新按钮会一并刷新。
  const { data: facets, refresh: refreshFacets } = useRequest(() =>
    adminOperationLogApi.getFacets(),
  );

  const moduleGroups = useMemo(
    () => buildModuleOptions(facets, selectedModules),
    [facets, selectedModules],
  );
  const moduleOptions = showAllModules
    ? [...moduleGroups.visible, ...moduleGroups.hidden]
    : moduleGroups.visible;
  const actionScope = useMemo(
    () => actionsForModules(facets, selectedModules),
    [facets, selectedModules],
  );
  const actionOptions = useMemo(
    () => buildActionOptions(actionScope.values, action),
    [actionScope.values, action],
  );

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
    {
      refreshDeps: [conversationId, flowType],
      ready: tab === 'flow-binding',
    },
  );

  // 切换来源、翻页或改筛选后，旧的详情抽屉不再对应当前列表。
  useEffect(() => {
    setSelectedEntry(null);
  }, [
    tab,
    page,
    selectedModules,
    action,
    from,
    to,
    conversationId,
    flowType,
  ]);

  const logs = (logData?.list ?? []) as AdminOperationLog[];
  const total = logData?.total ?? 0;
  const flows = (flowData ?? []) as AiFlowAudit[];
  const logEntries = logs.map(toLogEntry);
  const flowEntries = flows.map(toFlowEntry);

  const resetPage = () => setPage(1);
  const hasFilters =
    selectedModules.length > 0 || action !== '' || from !== '' || to !== '';
  const hasFlowFilters = conversationIdInput !== '' || flowTypeInput !== '';

  const toggleModule = (value: string) => {
    const next = selectedModules.includes(value)
      ? selectedModules.filter((entry) => entry !== value)
      : [...selectedModules, value];
    setSelectedModules(next);
    // action 与 module 联动：切走后不可用的动作立即清空。
    const scope = actionsForModules(facets, next);
    if (scope.narrowed && action && !scope.values.includes(action)) {
      setAction('');
    }
    resetPage();
  };

  const clearModules = () => {
    setSelectedModules([]);
    resetPage();
  };

  const clearFilters = () => {
    setSelectedModules([]);
    setAction('');
    setFrom('');
    setTo('');
    resetPage();
  };

  const clearFlowFilters = () => {
    setConversationIdInput('');
    setFlowTypeInput('');
  };

  const refreshLogsAndFacets = () => {
    void refreshLogs();
    void refreshFacets();
  };

  return (
    <div className="space-y-5 p-4">
      <PageHeader
        title="治理审计"
        description="查看 AI 治理与流程绑定的写操作留痕；按来源分开浏览，点击任意记录查看完整变更。此页面只读，不会修改配置。"
      />

      <div
        className="inline-flex rounded-xl border border-gray-100 bg-white p-1 dark:border-white/10 dark:bg-gray-900"
        role="tablist"
        aria-label="审计来源"
      >
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => setTab(item.key)}
            className={`rounded-lg px-4 py-1.5 text-sm font-medium transition-colors ${
              tab === item.key
                ? 'bg-primary-500 text-white'
                : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-white/10'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'operation-log' ? (
        <section className="space-y-3">
          <div className="rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-gray-500">
                模块（可多选）
                {facets?.days ? `；计数为近 ${facets.days} 天（缓存 60 秒）` : ''}
              </div>
              {hasFilters ? (
                <Button size="sm" variant="outline" onClick={clearFilters}>
                  清除筛选
                </Button>
              ) : null}
            </div>

            <div className="mt-2 flex flex-wrap gap-2">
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
              {moduleGroups.hidden.length > 0 ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setShowAllModules((value) => !value)}
                >
                  {showAllModules
                    ? '收起更多模块'
                    : `更多模块（${moduleGroups.hidden.length}）`}
                </Button>
              ) : null}
            </div>

            <div className="mt-3 flex flex-wrap items-end gap-3">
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
              <Button size="sm" variant="outline" onClick={refreshLogsAndFacets}>
                刷新
              </Button>
            </div>

            {!actionScope.narrowed ? (
              <p className="mt-2 text-xs text-amber-600 dark:text-amber-300">
                该模块近 7 天没有动作分面，动作未收窄。
              </p>
            ) : null}
          </div>

          {logError ? (
            <AiErrorBanner
              message="治理审计加载失败，请重试"
              onRetry={refreshLogsAndFacets}
            />
          ) : null}

          {!(logLoading && logs.length === 0) ? (
            <div className="flex items-center justify-between text-xs text-gray-500">
              <span>共 {total} 条（当前筛选）</span>
            </div>
          ) : null}

          {!logError ? (
            <AuditTimeline
              entries={logEntries}
              selectedId={selectedEntry?.id}
              onSelect={setSelectedEntry}
              loading={logLoading && logs.length === 0}
              refreshing={logLoading && logs.length > 0}
              emptyText={
                hasFilters ? '没有符合筛选条件的记录' : '还没有审计记录'
              }
              onClearFilters={hasFilters ? clearFilters : undefined}
            />
          ) : null}

          {total > 0 ? (
            <Pagination
              current={page}
              pageSize={PAGE_SIZE}
              total={total}
              onChange={(nextPage) => setPage(nextPage)}
            />
          ) : null}
        </section>
      ) : (
        <section className="space-y-3">
          <div className="rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900">
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-xs text-gray-500">
                会话 ID
                <input
                  className="mt-1 block rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-sm dark:border-white/10"
                  value={conversationIdInput}
                  onChange={(e) => setConversationIdInput(e.target.value)}
                />
              </label>
              <label className="text-xs text-gray-500">
                流程类型
                <input
                  list="flow-type-suggestions"
                  className="mt-1 block rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-sm dark:border-white/10"
                  value={flowTypeInput}
                  onChange={(e) => setFlowTypeInput(e.target.value)}
                />
                <datalist id="flow-type-suggestions">
                  {FLOW_TYPE_SUGGESTIONS.map((value) => (
                    <option key={value} value={value} />
                  ))}
                </datalist>
              </label>
              <Button size="sm" variant="outline" onClick={refreshFlows}>
                刷新
              </Button>
              {hasFlowFilters ? (
                <Button size="sm" variant="outline" onClick={clearFlowFilters}>
                  清除筛选
                </Button>
              ) : null}
            </div>
            <p className="mt-2 text-xs text-gray-500">
              最近 {flows.length} 条 · 接口不返回总数（最多 100 条）
            </p>
          </div>

          {flowError ? (
            <AiErrorBanner
              message="流程绑定审计加载失败，请重试"
              onRetry={refreshFlows}
            />
          ) : null}

          {!flowError ? (
            <AuditTimeline
              entries={flowEntries}
              selectedId={selectedEntry?.id}
              onSelect={setSelectedEntry}
              loading={flowLoading && flows.length === 0}
              refreshing={flowLoading && flows.length > 0}
              emptyText={
                hasFlowFilters
                  ? '没有符合筛选条件的流程绑定记录'
                  : '还没有流程绑定记录'
              }
              onClearFilters={hasFlowFilters ? clearFlowFilters : undefined}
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
