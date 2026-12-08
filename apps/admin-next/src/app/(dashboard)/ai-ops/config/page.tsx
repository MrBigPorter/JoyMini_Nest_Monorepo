'use client';

import { useMemo, useState } from 'react';
import { useRequest } from 'ahooks';
import { Button } from '@repo/ui';
import { aiConfigApi } from '@/api';
import { PageHeader } from '@/components/scaffold/PageHeader';
import { AiErrorBanner } from '@/components/ai-ops/AiErrorBanner';
import { AiConfigEditDrawer } from '@/components/ai-ops/AiConfigEditDrawer';
import { AiConfigVersionDrawer } from '@/components/ai-ops/AiConfigVersionDrawer';
import { AiSessionAttributeEditor } from '@/components/ai-ops/AiSessionAttributeEditor';
import { AiMemoryKeyEditor } from '@/components/ai-ops/AiMemoryKeyEditor';
import {
  canManageAiConfig,
  canWriteAiConfigKey,
  useAiOpsRole,
} from '@/lib/ai-ops-permissions';
import {
  AI_CONFIG_GROUP_ORDER,
  AI_CONFIG_SOURCE_LABELS,
  aiConfigGroupLabel,
  formatAiConfigValue,
} from '@/lib/ai-config-labels';
import type {
  AiConfigEntry,
  AiConfigGroup,
  AiConfigSchemaItem,
} from '@/type/types';

interface MergedItem {
  schema: AiConfigSchemaItem;
  entry: AiConfigEntry;
}

/**
 * AI 配置中心。
 *
 * 页面只做两件事：展示「现在实际生效的是什么、来自哪里」，以及按注册表
 * 声明的类型/权限/危险级别发起写入。所有校验都在后端，前端禁用态只是
 * 减少无效点击，不能替代后端的 403/400。
 */
export default function AiConfigPage() {
  const [editing, setEditing] = useState<MergedItem | null>(null);
  const [historyKey, setHistoryKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const role = useAiOpsRole();
  const canWrite = canManageAiConfig(role);

  const {
    data: schemaData,
    loading: schemaLoading,
    error: schemaError,
    refresh: refreshSchema,
  } = useRequest(aiConfigApi.getSchema);

  const {
    data: valuesData,
    loading: valuesLoading,
    error: valuesError,
    refresh: refreshValues,
  } = useRequest(aiConfigApi.getValues, { pollingInterval: 30_000 });

  const loading = schemaLoading || valuesLoading;
  const error = schemaError || valuesError;

  const refreshAll = async () => {
    await Promise.all([refreshSchema(), refreshValues()]);
  };

  const merged = useMemo<MergedItem[]>(() => {
    const entryByKey = new Map(
      (valuesData?.items ?? []).map((item) => [item.key, item]),
    );
    const list: MergedItem[] = [];
    for (const schema of schemaData?.items ?? []) {
      const entry = entryByKey.get(schema.key);
      if (entry) list.push({ schema, entry });
    }
    return list;
  }, [schemaData?.items, valuesData?.items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return merged;
    return merged.filter(
      (item) =>
        item.schema.key.toLowerCase().includes(q) ||
        item.schema.label.toLowerCase().includes(q),
    );
  }, [merged, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, MergedItem[]>();
    for (const item of filtered) {
      const group = item.schema.group;
      const list = map.get(group) ?? [];
      list.push(item);
      map.set(group, list);
    }
    const ordered = [
      ...AI_CONFIG_GROUP_ORDER,
      ...[...map.keys()].filter(
        (group) => !AI_CONFIG_GROUP_ORDER.includes(group as AiConfigGroup),
      ),
    ];
    return ordered
      .filter((group) => map.has(group))
      .map((group) => ({ group, items: map.get(group)! }));
  }, [filtered]);

  const overridden = merged.filter((item) => item.entry.source === 'db').length;
  const staleCount = merged.filter((item) => item.entry.stale).length;
  const historyItem = historyKey
    ? merged.find((item) => item.schema.key === historyKey)
    : null;

  return (
    <div className="space-y-5 p-4">
      <PageHeader
        title="配置中心"
        description="开关、阈值、SLA、模型与门禁的生效值都在这里；每次写入有版本与审计，可回滚"
      />

      {error ? (
        <AiErrorBanner
          message="配置加载失败，请重试"
          onRetry={() => void refreshAll()}
        />
      ) : null}

      {staleCount > 0 ? (
        <div
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
        >
          有 {staleCount}{' '}
          项配置最近一次刷新失败，页面展示的是最后一次成功读取的值。
          以服务端实际行为为准，请检查 Redis / 数据库连通性。
        </div>
      ) : null}

      {!canWrite ? (
        <div className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-600 dark:border-white/10 dark:bg-white/5 dark:text-gray-400">
          当前角色只能查看配置；修改、回滚与恢复默认仅管理员可用。
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <input
          type="search"
          aria-label="搜索配置"
          placeholder="按名称或 key 搜索"
          className="w-64 rounded-lg border px-3 py-1.5 dark:border-white/10 dark:bg-gray-800"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <span className="text-xs text-gray-500">
          共 {merged.length} 项 · {overridden} 项由配置中心覆盖
        </span>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void refreshAll()}
          disabled={loading}
        >
          刷新
        </Button>
      </div>

      {loading && merged.length === 0 ? (
        <p className="py-10 text-center text-sm text-gray-400">加载中…</p>
      ) : null}

      {!loading && !error && merged.length === 0 ? (
        <p className="py-10 text-center text-sm text-gray-400">
          没有可展示的配置项（后端注册表为空或版本不匹配）。
        </p>
      ) : null}

      {grouped.map(({ group, items }) => (
        <section key={group} className="space-y-3">
          <h2 className="text-sm font-semibold text-gray-700 dark:text-gray-200">
            {aiConfigGroupLabel(group)}
            <span className="ml-2 text-xs font-normal text-gray-400">
              {items.length} 项
            </span>
          </h2>
          <div className="grid gap-3 lg:grid-cols-2">
            {items.map(({ schema, entry }) => {
              const writable = canWriteAiConfigKey(role, schema.minRole);
              return (
                <div
                  key={schema.key}
                  className="rounded-xl border border-gray-100 p-4 dark:border-white/10"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{schema.label}</span>
                        {entry.highRisk ? (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                            高风险
                          </span>
                        ) : null}
                        {entry.appliesAt === 'restart' ? (
                          <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-600 dark:bg-white/10 dark:text-gray-300">
                            重启生效
                          </span>
                        ) : null}
                        {entry.stale ? (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                            数据可能过期
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-gray-400">
                        {schema.key}
                      </p>
                    </div>
                    <div className="text-right">
                      <div className="text-lg font-semibold">
                        {formatAiConfigValue(entry.value)}
                      </div>
                      <div className="text-xs text-gray-500">
                        {AI_CONFIG_SOURCE_LABELS[entry.source]}
                        {entry.source === 'db' ? ` · v${entry.version}` : ''}
                      </div>
                    </div>
                  </div>

                  <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">
                    {schema.description}
                  </p>

                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-gray-400">
                    <span>
                      默认值 {formatAiConfigValue(schema.defaultValue)}
                    </span>
                    {schema.env ? <span>env {schema.env}</span> : null}
                    {schema.unit ? <span>单位 {schema.unit}</span> : null}
                    {schema.min != null || schema.max != null ? (
                      <span>
                        范围 {schema.min ?? '−∞'} – {schema.max ?? '+∞'}
                      </span>
                    ) : null}
                  </div>

                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!writable}
                      title={
                        writable
                          ? undefined
                          : `需要 ${
                              schema.minRole === 'SUPER_ADMIN'
                                ? '超级管理员'
                                : '管理员'
                            } 权限`
                      }
                      onClick={() => setEditing({ schema, entry })}
                    >
                      修改
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setHistoryKey(schema.key)}
                    >
                      历史
                    </Button>
                    {entry.source === 'db' ? (
                      <span className="self-center text-[11px] text-gray-400">
                        覆盖中，可回滚或恢复默认
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}

      {editing ? (
        editing.schema.key === 'memory.keySchema' ? (
          <AiMemoryKeyEditor
            entry={editing.entry}
            item={editing.schema}
            canWrite={canWriteAiConfigKey(role, editing.schema.minRole)}
            onClose={() => setEditing(null)}
            onSaved={refreshAll}
          />
        ) : editing.schema.type === 'json' ? (
          <AiSessionAttributeEditor
            entry={editing.entry}
            item={editing.schema}
            canWrite={canWriteAiConfigKey(role, editing.schema.minRole)}
            onClose={() => setEditing(null)}
            onSaved={refreshAll}
          />
        ) : (
          <AiConfigEditDrawer
            item={editing.schema}
            entry={editing.entry}
            canWrite={canWriteAiConfigKey(role, editing.schema.minRole)}
            onClose={() => setEditing(null)}
            onSaved={refreshAll}
          />
        )
      ) : null}

      {historyItem ? (
        <AiConfigVersionDrawer
          item={historyItem.schema}
          currentVersion={historyItem.entry.version}
          overridden={historyItem.entry.source === 'db'}
          canWrite={canWriteAiConfigKey(role, historyItem.schema.minRole)}
          onClose={() => setHistoryKey(null)}
          onChanged={refreshAll}
        />
      ) : null}
    </div>
  );
}
