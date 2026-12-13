'use client';

import React from 'react';
import { useRequest } from 'ahooks';
import { FileJson, X } from 'lucide-react';
import { aiOpsApi } from '@/api';

const DEFINITION_STATUS_LABELS: Record<string, string> = {
  ACTIVE: '生效中',
  DRAFT: '草稿',
  DEPRECATED: '已弃用',
  ARCHIVED: '已归档',
};

const TASK_TYPE_LABELS: Record<string, string> = {
  form: '表单流程（slot filling）',
  query: '单次查询',
};

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

interface PayloadChange {
  label: string;
  from: string;
  to: string;
}

interface Props {
  versionId: string;
  /** 会话当前绑定的版本 id；与目标不同时展示差异 */
  compareVersionId?: string | null;
  onClose: () => void;
}

/**
 * 流程定义版本只读详情抽屉。
 *
 * 展示 payload 摘要（流程名、任务类型、允许状态、写工具、提示词版本）；
 * 传入 compareVersionId（会话当前绑定版本）时，额外对比写工具与关键字段，
 * 让运营在切换前就能判断「这版是什么、切过去会变什么」。
 */
export function FlowVersionDetailDrawer({
  versionId,
  compareVersionId,
  onClose,
}: Props) {
  const { data, loading, error } = useRequest(
    async () => {
      const target = await aiOpsApi.getFlowDefinition(versionId);
      const compare =
        compareVersionId && compareVersionId !== versionId
          ? await aiOpsApi.getFlowDefinition(compareVersionId)
          : null;
      return { target, compare };
    },
    { refreshDeps: [versionId, compareVersionId] },
  );

  const target = data?.target ?? null;
  const compare = data?.compare ?? null;
  const payload = (target?.payload ?? {}) as Record<string, unknown>;
  const comparePayload = (compare?.payload ?? {}) as Record<string, unknown>;

  const targetTools = asStringArray(payload.writeTools);
  const compareTools = asStringArray(comparePayload.writeTools);
  const addedTools = targetTools.filter((tool) => !compareTools.includes(tool));
  const removedTools = compareTools.filter(
    (tool) => !targetTools.includes(tool),
  );

  const scalarChanges: PayloadChange[] = compare
    ? [
        {
          label: '流程名',
          from: asString(comparePayload.label) ?? '-',
          to: asString(payload.label) ?? '-',
        },
        {
          label: '任务类型',
          from: asString(comparePayload.taskType) ?? '-',
          to: asString(payload.taskType) ?? '-',
        },
        {
          label: '提示词版本',
          from: asString(comparePayload.promptVersion) ?? '-',
          to: asString(payload.promptVersion) ?? '-',
        },
      ].filter((change) => change.from !== change.to)
    : [];

  const hasDiff =
    addedTools.length > 0 ||
    removedTools.length > 0 ||
    scalarChanges.length > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/30"
      role="presentation"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="流程版本详情"
        className="h-full w-full max-w-xl overflow-y-auto bg-white p-5 shadow-xl dark:bg-gray-900"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-1.5 text-base font-semibold">
              <FileJson size={16} />
              流程版本详情
            </h2>
            <p className="mt-1 text-xs text-gray-500">
              只读快照，用于切换前确认目标版本内容
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 dark:hover:bg-white/5"
            aria-label="关闭"
          >
            <X size={18} />
          </button>
        </div>

        <div className="mt-4">
          {error ? (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
              版本详情加载失败：
              {error instanceof Error ? error.message : String(error)}
            </div>
          ) : loading || !target ? (
            <p className="py-6 text-center text-sm text-gray-400">加载中…</p>
          ) : (
            <div className="space-y-4">
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                <dt className="text-gray-500">版本</dt>
                <dd>
                  v{target.version} ·{' '}
                  {DEFINITION_STATUS_LABELS[target.status] ?? target.status}
                </dd>
                <dt className="text-gray-500">流程类型</dt>
                <dd title={target.flowType}>
                  {asString(payload.label) ?? target.flowType}（
                  {target.flowType}）
                </dd>
                <dt className="text-gray-500">任务类型</dt>
                <dd>
                  {TASK_TYPE_LABELS[asString(payload.taskType) ?? ''] ??
                    asString(payload.taskType) ??
                    '-'}
                </dd>
                <dt className="text-gray-500">提示词版本</dt>
                <dd className="font-mono text-xs">
                  {asString(payload.promptVersion) ?? '-'}
                </dd>
                <dt className="text-gray-500">登记人 / 时间</dt>
                <dd>
                  {target.createdBy ?? '未记录'} ·{' '}
                  {new Date(target.createdAt).toLocaleString()}
                </dd>
                <dt className="text-gray-500">定义指纹</dt>
                <dd
                  className="font-mono text-xs break-all"
                  title={target.definitionHash}
                >
                  {target.definitionHash.slice(0, 12)}…
                </dd>
              </dl>

              <section>
                <h3 className="mb-1.5 text-xs font-medium text-gray-500">
                  写工具（决定确认链路）
                </h3>
                {targetTools.length === 0 ? (
                  <p className="text-sm text-gray-400">无写工具（只读流程）</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {targetTools.map((tool) => (
                      <span
                        key={tool}
                        className="rounded bg-gray-100 px-2 py-0.5 font-mono text-xs text-gray-700 dark:bg-white/10 dark:text-gray-200"
                      >
                        {tool}
                      </span>
                    ))}
                  </div>
                )}
              </section>

              {asStringArray(payload.allowedStatuses).length > 0 ? (
                <section>
                  <h3 className="mb-1.5 text-xs font-medium text-gray-500">
                    允许状态
                  </h3>
                  <div className="flex flex-wrap gap-1.5">
                    {asStringArray(payload.allowedStatuses).map((status) => (
                      <span
                        key={status}
                        className="rounded bg-gray-100 px-2 py-0.5 font-mono text-xs text-gray-700 dark:bg-white/10 dark:text-gray-200"
                      >
                        {status}
                      </span>
                    ))}
                  </div>
                </section>
              ) : null}

              {compare ? (
                <section className="rounded-lg border border-gray-100 p-3 dark:border-white/10">
                  <h3 className="mb-2 text-xs font-medium text-gray-500">
                    与当前绑定版本对比（v{compare.version} → v{target.version}）
                  </h3>
                  {!hasDiff ? (
                    <p className="text-sm text-gray-400">
                      目标版本与当前绑定版本内容一致。
                    </p>
                  ) : (
                    <div className="space-y-2 text-sm">
                      {addedTools.length > 0 ? (
                        <div>
                          <span className="text-gray-500">
                            目标新增写工具：
                          </span>
                          {addedTools.join('、')}
                        </div>
                      ) : null}
                      {removedTools.length > 0 ? (
                        <div>
                          <span className="text-gray-500">
                            目标移除写工具：
                          </span>
                          {removedTools.join('、')}
                        </div>
                      ) : null}
                      {scalarChanges.map((change) => (
                        <div key={change.label}>
                          <span className="text-gray-500">
                            {change.label}：
                          </span>
                          {change.from} → {change.to}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              ) : null}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
