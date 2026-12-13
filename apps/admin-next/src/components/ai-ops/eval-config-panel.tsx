'use client';

import { useState } from 'react';
import { useRequest } from 'ahooks';
import { Button } from '@repo/ui';
import { aiQualityApi } from '@/api';
import { AiErrorBanner } from '@/components/ai-ops/AiErrorBanner';
import { canManageEvalConfig, useAiOpsRole } from '@/lib/ai-ops-permissions';
import type {
  EvalEvaluator,
  EvalEvaluatorVersion,
  EvalRule,
} from '@/type/types';

/**
 * 评测配置面（I4）。
 *
 * 只以版本操作呈现：激活版本没有原地编辑入口，编辑 = 复制新版本；
 * 回滚 = 切换激活指针；删除 = 软删可恢复。VIEWER 只读，写按钮不渲染。
 */

function mutationErrorMessage(err: any): string {
  const body = err?.response?.data ?? err?.data;
  const message = body?.message ?? body?.error ?? err?.message;
  if (Array.isArray(message)) return message.join('；');
  if (typeof message === 'string' && message.trim()) return message;
  return '保存失败，请重试';
}

function jsonText(value: Record<string, any> | null | undefined): string {
  return JSON.stringify(value ?? {}, null, 2);
}

function parseJsonObject(label: string, value: string): Record<string, any> {
  if (!value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // fall through
  }
  throw new Error(`${label}必须是 JSON 对象`);
}

function scoreTypeOf(version: EvalEvaluatorVersion | null | undefined): string {
  const definition = version?.outputDefinition;
  const type = definition?.scoreType;
  return typeof type === 'string' ? type : '—';
}

function activeLabel(evaluator: EvalEvaluator): string {
  const active = evaluator.activeVersion;
  if (!active) return '当前未激活';
  return `v${active.version} · ${active.model}/${active.vendor} · ${scoreTypeOf(active)}`;
}

function EvaluatorCard({
  evaluator,
  canWrite,
  busy,
  onViewHistory,
  onCopy,
  onDeactivate,
}: {
  evaluator: EvalEvaluator;
  canWrite: boolean;
  busy: string | null;
  onViewHistory: () => void;
  onCopy: () => void;
  onDeactivate: () => void;
}) {
  return (
    <div className="rounded-xl border border-gray-200 p-4 dark:border-gray-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-semibold">{evaluator.name}</span>
            <span className="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600 dark:bg-gray-800 dark:text-gray-300">
              {evaluator.source === 'BUILTIN' ? '内置' : '自定义'}
            </span>
          </div>
          <div className="text-xs text-gray-500">
            {evaluator.key} · {activeLabel(evaluator)}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={onViewHistory}>
            版本历史
          </Button>
          {canWrite ? (
            <>
              {/* 内置判官内容必须与代码常量一致，服务端会拒绝复制；入口也不渲染。 */}
              {evaluator.source !== 'BUILTIN' ? (
                <Button size="sm" onClick={onCopy}>
                  复制为新版本
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                disabled={busy === `deactivate:${evaluator.id}`}
                onClick={onDeactivate}
              >
                停用
              </Button>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function VersionRow({
  version,
  isActive,
  canWrite,
  canDelete,
  busy,
  onActivate,
  onDelete,
  onRestore,
}: {
  version: EvalEvaluatorVersion;
  isActive: boolean;
  canWrite: boolean;
  canDelete: boolean;
  busy: string | null;
  onActivate: () => void;
  onDelete: () => void;
  onRestore: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 py-2 text-sm first:border-t-0 dark:border-gray-800">
      <div>
        <span className="font-medium">v{version.version}</span>
        <span className="ml-2 text-gray-500">
          {version.model}/{version.vendor} · {scoreTypeOf(version)}
        </span>
        {isActive ? (
          <span className="ml-2 rounded bg-green-100 px-1.5 py-0.5 text-xs text-green-700 dark:bg-green-500/10 dark:text-green-300">
            当前激活
          </span>
        ) : null}
        {version.isDeleted ? (
          <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-xs text-red-700 dark:bg-red-500/10 dark:text-red-300">
            已软删
          </span>
        ) : null}
      </div>
      {canWrite || canDelete ? (
        <div className="flex gap-2">
          {version.isDeleted ? (
            canDelete ? (
              <Button size="sm" variant="outline" onClick={onRestore}>
                恢复
              </Button>
            ) : null
          ) : (
            <>
              {canWrite ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isActive || busy === `activate:${version.id}`}
                  onClick={onActivate}
                >
                  激活
                </Button>
              ) : null}
              {canDelete ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isActive || busy === `delete:${version.id}`}
                  onClick={onDelete}
                >
                  删除
                </Button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function EvaluatorTab({
  canWrite,
  evaluators,
  evaluatorsError,
  evaluatorsLoading,
  onRefresh,
}: {
  canWrite: boolean;
  evaluators: EvalEvaluator[] | undefined;
  evaluatorsError: any;
  evaluatorsLoading: boolean;
  onRefresh: () => void;
}) {
  const [selectedId, setSelectedId] = useState('');
  const [copyingId, setCopyingId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [copyForm, setCopyForm] = useState({
    promptTemplate: '',
    model: '',
    vendor: '',
    modelParams: '{}',
    outputDefinition: '{}',
    variableMapping: '{}',
    reason: '',
  });
  const [creating, setCreating] = useState(false);
  const [createForm, setCreateForm] = useState({
    key: '',
    name: '',
    description: '',
    promptTemplate: '',
    model: '',
    vendor: '',
    modelParams: '{}',
    outputDefinition: '{}',
    variableMapping: '{}',
  });

  const {
    data: versions,
    loading: versionsLoading,
    refresh: refreshVersions,
  } = useRequest(
    () =>
      selectedId
        ? aiQualityApi.listEvaluatorVersions(selectedId)
        : Promise.resolve([]),
    { refreshDeps: [selectedId] },
  );

  const list = evaluators ?? [];
  const selected = list.find((row) => row.id === selectedId) ?? null;
  const copying = list.find((row) => row.id === copyingId) ?? null;

  function openHistory(evaluator: EvalEvaluator) {
    setSelectedId(evaluator.id);
    setMessage('');
  }

  function openCopy(evaluator: EvalEvaluator) {
    const base = evaluator.activeVersion;
    setCopyingId(evaluator.id);
    setSelectedId(evaluator.id);
    setMessage('');
    setCopyForm({
      promptTemplate: base?.promptTemplate ?? '',
      model: base?.model ?? '',
      vendor: base?.vendor ?? '',
      modelParams: jsonText(base?.modelParams),
      outputDefinition: jsonText(base?.outputDefinition),
      variableMapping: jsonText(base?.variableMapping),
      reason: '',
    });
  }

  async function submitCopy() {
    if (!copying) return;
    setBusy('copy');
    setMessage('');
    try {
      const result = await aiQualityApi.createEvaluatorVersion(copying.id, {
        promptTemplate: copyForm.promptTemplate,
        model: copyForm.model,
        vendor: copyForm.vendor,
        modelParams: parseJsonObject('模型参数', copyForm.modelParams),
        outputDefinition: parseJsonObject(
          '输出定义',
          copyForm.outputDefinition,
        ),
        variableMapping: parseJsonObject('变量映射', copyForm.variableMapping),
        reason: copyForm.reason || undefined,
        expectedVersion: copying.activeVersion?.version,
      });
      setMessage(
        result?.created === false
          ? `内容与已有版本一致，未新建版本（v${result.version}）`
          : `已复制为 v${result?.version ?? '?'} 并激活`,
      );
      setCopyingId('');
      onRefresh();
      refreshVersions();
    } catch (err) {
      setMessage(mutationErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function submitCreate() {
    if (!createForm.key.trim() || !createForm.name.trim()) {
      setMessage('请填写判官 key 与名称');
      return;
    }
    if (!createForm.promptTemplate.trim()) {
      setMessage('请填写 Prompt 模板');
      return;
    }
    if (!createForm.model.trim() || !createForm.vendor.trim()) {
      setMessage('请填写模型与供应商');
      return;
    }
    setBusy('create');
    setMessage('');
    try {
      const created = await aiQualityApi.createEvaluator({
        key: createForm.key.trim(),
        name: createForm.name.trim(),
        description: createForm.description.trim() || undefined,
        promptTemplate: createForm.promptTemplate,
        model: createForm.model.trim(),
        vendor: createForm.vendor.trim(),
        modelParams: parseJsonObject('模型参数', createForm.modelParams),
        outputDefinition: parseJsonObject(
          '输出定义',
          createForm.outputDefinition,
        ),
        variableMapping: parseJsonObject(
          '变量映射',
          createForm.variableMapping,
        ),
      });
      setMessage(`已新建判官 ${created.name}（v1 已激活）`);
      setCreating(false);
      setCreateForm({
        key: '',
        name: '',
        description: '',
        promptTemplate: '',
        model: '',
        vendor: '',
        modelParams: '{}',
        outputDefinition: '{}',
        variableMapping: '{}',
      });
      onRefresh();
    } catch (err) {
      setMessage(mutationErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function activateVersion(version: EvalEvaluatorVersion) {
    if (!selected) return;
    setBusy(`activate:${version.id}`);
    setMessage('');
    try {
      await aiQualityApi.activateEvaluatorVersion(selected.id, version.id, {
        expectedVersion: selected.activeVersion?.version,
      });
      setMessage(`已激活 v${version.version}`);
      onRefresh();
      refreshVersions();
    } catch (err) {
      setMessage(mutationErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function deactivate(evaluator: EvalEvaluator) {
    setBusy(`deactivate:${evaluator.id}`);
    setMessage('');
    try {
      await aiQualityApi.deactivateEvaluator(evaluator.id, {
        expectedVersion: evaluator.activeVersion?.version,
      });
      setMessage('已停用，历史版本保留');
      onRefresh();
      refreshVersions();
    } catch (err) {
      setMessage(mutationErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function deleteVersion(version: EvalEvaluatorVersion) {
    setBusy(`delete:${version.id}`);
    setMessage('');
    try {
      await aiQualityApi.deleteEvaluatorVersion(version.id);
      setMessage(`已软删 v${version.version}，可恢复`);
      onRefresh();
      refreshVersions();
    } catch (err) {
      setMessage(mutationErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function restoreVersion(version: EvalEvaluatorVersion) {
    setBusy(`delete:${version.id}`);
    setMessage('');
    try {
      await aiQualityApi.restoreEvaluatorVersion(version.id);
      setMessage(`已恢复 v${version.version}`);
      onRefresh();
      refreshVersions();
    } catch (err) {
      setMessage(mutationErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  if (evaluatorsError) {
    return <AiErrorBanner message="判官列表加载失败" onRetry={onRefresh} />;
  }

  return (
    <div className="space-y-3">
      {canWrite ? (
        <div className="flex justify-end">
          <Button
            size="sm"
            variant={creating ? 'outline' : 'primary'}
            onClick={() => {
              setCreating((value) => !value);
              setMessage('');
            }}
          >
            {creating ? '收起新建表单' : '新建判官'}
          </Button>
        </div>
      ) : null}
      {message ? (
        <div
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
        >
          {message}
        </div>
      ) : null}
      {creating ? (
        <div className="space-y-2 rounded-xl border border-blue-200 p-4 dark:border-blue-500/30">
          <div className="font-semibold">新建自定义判官</div>
          <div className="flex flex-wrap gap-3">
            <label className="text-sm">
              Key
              <input
                aria-label="判官 Key"
                className="ml-2 rounded border px-2 py-1 dark:bg-gray-900"
                value={createForm.key}
                onChange={(e) =>
                  setCreateForm((f) => ({ ...f, key: e.target.value }))
                }
              />
            </label>
            <label className="text-sm">
              名称
              <input
                aria-label="判官名称"
                className="ml-2 rounded border px-2 py-1 dark:bg-gray-900"
                value={createForm.name}
                onChange={(e) =>
                  setCreateForm((f) => ({ ...f, name: e.target.value }))
                }
              />
            </label>
          </div>
          <label className="block text-sm">
            描述（可选）
            <input
              aria-label="判官描述"
              className="mt-1 w-full rounded border px-2 py-1 dark:bg-gray-900"
              value={createForm.description}
              onChange={(e) =>
                setCreateForm((f) => ({ ...f, description: e.target.value }))
              }
            />
          </label>
          <label className="block text-sm">
            Prompt 模板
            <textarea
              aria-label="判官 Prompt 模板"
              className="mt-1 w-full rounded border p-2 font-mono text-xs dark:bg-gray-900"
              rows={5}
              value={createForm.promptTemplate}
              onChange={(e) =>
                setCreateForm((f) => ({
                  ...f,
                  promptTemplate: e.target.value,
                }))
              }
            />
          </label>
          <div className="flex flex-wrap gap-3">
            <label className="text-sm">
              模型
              <input
                aria-label="判官模型"
                className="ml-2 rounded border px-2 py-1 dark:bg-gray-900"
                value={createForm.model}
                onChange={(e) =>
                  setCreateForm((f) => ({ ...f, model: e.target.value }))
                }
              />
            </label>
            <label className="text-sm">
              供应商
              <input
                aria-label="判官供应商"
                className="ml-2 rounded border px-2 py-1 dark:bg-gray-900"
                value={createForm.vendor}
                onChange={(e) =>
                  setCreateForm((f) => ({ ...f, vendor: e.target.value }))
                }
              />
            </label>
          </div>
          {(
            [
              ['模型参数', 'modelParams'],
              ['输出定义', 'outputDefinition'],
              ['变量映射', 'variableMapping'],
            ] as const
          ).map(([label, key]) => (
            <label key={key} className="block text-sm">
              {label}
              <textarea
                aria-label={`判官${label}`}
                className="mt-1 w-full rounded border p-2 font-mono text-xs dark:bg-gray-900"
                rows={3}
                value={createForm[key]}
                onChange={(e) =>
                  setCreateForm((f) => ({ ...f, [key]: e.target.value }))
                }
              />
            </label>
          ))}
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={busy === 'create'}
              onClick={submitCreate}
            >
              创建判官
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setCreating(false)}
            >
              取消
            </Button>
          </div>
        </div>
      ) : null}
      {evaluatorsLoading ? (
        <div className="py-6 text-center text-sm text-gray-400">加载判官…</div>
      ) : list.length === 0 ? (
        <div className="py-6 text-center text-sm text-gray-400">
          暂无判官配置
        </div>
      ) : (
        list.map((evaluator) => (
          <EvaluatorCard
            key={evaluator.id}
            evaluator={evaluator}
            canWrite={canWrite}
            busy={busy}
            onViewHistory={() => openHistory(evaluator)}
            onCopy={() => openCopy(evaluator)}
            onDeactivate={() => deactivate(evaluator)}
          />
        ))
      )}

      {copying ? (
        <div className="space-y-2 rounded-xl border border-blue-200 p-4 dark:border-blue-500/30">
          <div className="font-semibold">复制 {copying.name} 为新版本</div>
          <label className="block text-sm">
            Prompt 模板
            <textarea
              aria-label="Prompt 模板"
              className="mt-1 w-full rounded border p-2 font-mono text-xs dark:bg-gray-900"
              rows={5}
              value={copyForm.promptTemplate}
              onChange={(e) =>
                setCopyForm((f) => ({ ...f, promptTemplate: e.target.value }))
              }
            />
          </label>
          <div className="flex flex-wrap gap-3">
            <label className="text-sm">
              模型
              <input
                aria-label="模型"
                className="ml-2 rounded border px-2 py-1 dark:bg-gray-900"
                value={copyForm.model}
                onChange={(e) =>
                  setCopyForm((f) => ({ ...f, model: e.target.value }))
                }
              />
            </label>
            <label className="text-sm">
              供应商
              <input
                aria-label="供应商"
                className="ml-2 rounded border px-2 py-1 dark:bg-gray-900"
                value={copyForm.vendor}
                onChange={(e) =>
                  setCopyForm((f) => ({ ...f, vendor: e.target.value }))
                }
              />
            </label>
          </div>
          {(
            [
              ['模型参数', 'modelParams'],
              ['输出定义', 'outputDefinition'],
              ['变量映射', 'variableMapping'],
            ] as const
          ).map(([label, key]) => (
            <label key={key} className="block text-sm">
              {label}
              <textarea
                aria-label={label}
                className="mt-1 w-full rounded border p-2 font-mono text-xs dark:bg-gray-900"
                rows={3}
                value={copyForm[key]}
                onChange={(e) =>
                  setCopyForm((f) => ({ ...f, [key]: e.target.value }))
                }
              />
            </label>
          ))}
          <label className="block text-sm">
            变更原因
            <input
              aria-label="变更原因"
              className="mt-1 w-full rounded border px-2 py-1 dark:bg-gray-900"
              value={copyForm.reason}
              onChange={(e) =>
                setCopyForm((f) => ({ ...f, reason: e.target.value }))
              }
            />
          </label>
          <div className="flex gap-2">
            <Button size="sm" disabled={busy === 'copy'} onClick={submitCopy}>
              保存为新版本
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setCopyingId('')}
            >
              取消
            </Button>
          </div>
        </div>
      ) : null}

      {selected ? (
        <div className="rounded-xl border border-gray-200 p-4 dark:border-gray-700">
          <div className="mb-2 font-semibold">
            {selected.name} · 版本历史
            {versionsLoading ? (
              <span className="ml-2 text-xs text-gray-400">加载中…</span>
            ) : null}
          </div>
          {(versions ?? []).length === 0 && !versionsLoading ? (
            <div className="py-3 text-sm text-gray-400">暂无版本</div>
          ) : (
            (versions ?? []).map((version) => (
              <VersionRow
                key={version.id}
                version={version}
                isActive={selected.activeVersionId === version.id}
                canWrite={canWrite}
                canDelete={canWrite && selected.source !== 'BUILTIN'}
                busy={busy}
                onActivate={() => activateVersion(version)}
                onDelete={() => deleteVersion(version)}
                onRestore={() => restoreVersion(version)}
              />
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

function RuleCard({
  rule,
  canWrite,
  canManage,
  selected,
  evaluatorOptions,
  onSelect,
  busy,
  message,
  onAppendVersion,
  onAssign,
  onDisable,
}: {
  rule: EvalRule;
  canWrite: boolean;
  canManage: boolean;
  selected: boolean;
  evaluatorOptions: Array<{ value: string; label: string }>;
  onSelect: () => void;
  busy: string | null;
  message: string;
  onAppendVersion: (
    rule: EvalRule,
    payload: { name: string; sampling: number },
  ) => void;
  onAssign: (rule: EvalRule, evaluatorVersionId: string) => void;
  onDisable: (assignment: { id: string }) => void;
}) {
  const assignments = rule.assignments ?? [];
  return (
    <div className="rounded-xl border border-gray-200 p-4 dark:border-gray-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-semibold">{rule.name}</span>
            <span className="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600 dark:bg-gray-800 dark:text-gray-300">
              v{rule.version}
            </span>
            {rule.isCurrent ? (
              <span className="rounded bg-green-100 px-1.5 py-0.5 text-xs text-green-700 dark:bg-green-500/10 dark:text-green-300">
                当前版本
              </span>
            ) : null}
          </div>
          <div className="text-xs text-gray-500">
            {rule.ruleKey} · {rule.targetObject} · 采样 {rule.sampling}
            {rule.delayMs ? ` · 延迟 ${rule.delayMs}ms` : ''}
          </div>
        </div>
        {canManage ? (
          <Button size="sm" variant="outline" onClick={onSelect}>
            {selected ? '收起配置' : '配置'}
          </Button>
        ) : null}
      </div>
      <div className="mt-2 space-y-1">
        {assignments.length === 0 ? (
          <div className="text-xs text-gray-400">尚未指派判官</div>
        ) : (
          assignments.map((assignment) => (
            <div
              key={assignment.id}
              className="flex flex-wrap items-center gap-2 text-sm"
            >
              <span>
                {assignment.evaluatorVersion?.evaluator?.name ?? '判官'}
                {assignment.evaluatorVersion
                  ? ` v${assignment.evaluatorVersion.version}`
                  : ''}
              </span>
              <span
                className={
                  assignment.active
                    ? 'text-green-600 dark:text-green-300'
                    : 'text-gray-400'
                }
              >
                {assignment.active ? '启用中' : '已停用'}
              </span>
              {assignment.disabledAt ? (
                <span className="text-xs text-gray-400">
                  （{new Date(assignment.enabledAt).toLocaleDateString()} –{' '}
                  {new Date(assignment.disabledAt).toLocaleDateString()}）
                </span>
              ) : null}
              {canWrite && assignment.active ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy === `disable:${assignment.id}`}
                  onClick={() => onDisable(assignment)}
                >
                  停用指派
                </Button>
              ) : null}
            </div>
          ))
        )}
      </div>
      {selected ? (
        <div className="mt-3 space-y-3 border-t pt-3">
          {message ? (
            <div className="text-sm text-amber-700">{message}</div>
          ) : null}
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              onAppendVersion(rule, {
                name: String(fd.get('name') ?? '').trim(),
                sampling: Number(fd.get('sampling') ?? 1),
              });
            }}
          >
            <label className="text-sm">
              新版本名称
              <input
                aria-label={`规则名称 ${rule.ruleKey}`}
                name="name"
                className="ml-2 rounded border px-2 py-1 dark:bg-gray-900"
                defaultValue={rule.name}
              />
            </label>
            <label className="text-sm">
              采样
              <input
                aria-label={`规则采样 ${rule.ruleKey}`}
                name="sampling"
                type="number"
                step="0.01"
                min="0"
                max="1"
                defaultValue={rule.sampling}
                className="ml-2 w-20 rounded border px-2 py-1 dark:bg-gray-900"
              />
            </label>
            <Button size="sm" type="submit" disabled={busy === 'append'}>
              追加新版本
            </Button>
          </form>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              onAssign(rule, String(fd.get('evaluatorVersionId') ?? ''));
            }}
          >
            <label className="text-sm">
              指派判官版本
              <select
                aria-label={`指派判官 ${rule.ruleKey}`}
                name="evaluatorVersionId"
                className="ml-2 rounded border px-2 py-1 dark:bg-gray-900"
              >
                {evaluatorOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <Button size="sm" type="submit" disabled={busy === 'assign'}>
              指派
            </Button>
          </form>
        </div>
      ) : null}
    </div>
  );
}

function RulesTab({
  canWrite,
  evaluators,
}: {
  canWrite: boolean;
  evaluators: EvalEvaluator[];
}) {
  const {
    data: rules,
    loading,
    error,
    refresh,
  } = useRequest(aiQualityApi.listRules);
  const [selectedId, setSelectedId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [creatingRule, setCreatingRule] = useState(false);
  const [ruleForm, setRuleForm] = useState<{
    ruleKey: string;
    name: string;
    targetObject: 'EXTERNAL_RUN' | 'INTERNAL_RUN' | 'DATASET_ITEM';
    sampling: number;
  }>({
    ruleKey: '',
    name: '',
    targetObject: 'INTERNAL_RUN',
    sampling: 1,
  });

  const list = rules ?? [];
  const current = list.filter((rule) => rule.isCurrent);
  const history = list.filter((rule) => !rule.isCurrent);
  const evaluatorOptions = evaluators.flatMap((evaluator) =>
    (evaluator.versions ?? [])
      .filter((version) => !version.isDeleted)
      .map((version) => ({
        value: version.id,
        label: `${evaluator.name} v${version.version}`,
      })),
  );

  async function appendVersion(
    rule: EvalRule,
    payload: { name: string; sampling: number },
  ) {
    const { name, sampling } = payload;
    setBusy('append');
    setMessage('');
    try {
      const created = await aiQualityApi.appendRuleVersion({
        ruleKey: rule.ruleKey,
        name: name || rule.name,
        targetObject: rule.targetObject as
          | 'EXTERNAL_RUN'
          | 'INTERNAL_RUN'
          | 'DATASET_ITEM',
        sampling,
        delayMs: rule.delayMs,
        expectedVersion: rule.version,
      });
      setMessage(`已追加 v${created.version}`);
      refresh();
    } catch (err) {
      setMessage(mutationErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function createRule() {
    if (!ruleForm.ruleKey.trim() || !ruleForm.name.trim()) {
      setMessage('请填写规则 key 与名称');
      return;
    }
    setBusy('create-rule');
    setMessage('');
    try {
      const created = await aiQualityApi.appendRuleVersion({
        ruleKey: ruleForm.ruleKey.trim(),
        name: ruleForm.name.trim(),
        targetObject: ruleForm.targetObject,
        sampling: ruleForm.sampling,
        delayMs: 0,
        // 首次创建从 0 开始；同 key 已存在时服务端按当前版本校验并返回 409。
        expectedVersion: 0,
      });
      setMessage(`已新建规则 v${created.version}`);
      setCreatingRule(false);
      setRuleForm({
        ruleKey: '',
        name: '',
        targetObject: 'INTERNAL_RUN',
        sampling: 1,
      });
      refresh();
    } catch (err) {
      setMessage(mutationErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function assign(rule: EvalRule, evaluatorVersionId: string) {
    if (!evaluatorVersionId) return;
    setBusy('assign');
    setMessage('');
    try {
      await aiQualityApi.assignRuleEvaluator(rule.id, {
        evaluatorVersionId,
        expectedVersion: rule.version,
      });
      setMessage('已指派（重复指派幂等）');
      refresh();
    } catch (err) {
      setMessage(mutationErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function disable(assignment: { id: string }) {
    const rule = list.find((row) => row.id === selectedId);
    setBusy(`disable:${assignment.id}`);
    setMessage('');
    try {
      await aiQualityApi.disableRuleAssignment(assignment.id, {
        expectedVersion: rule?.version,
      });
      setMessage('已停用指派，历史分数不变');
      refresh();
    } catch (err) {
      setMessage(mutationErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  if (error) {
    return <AiErrorBanner message="规则列表加载失败" onRetry={refresh} />;
  }
  if (loading) {
    return (
      <div className="py-6 text-center text-sm text-gray-400">加载规则…</div>
    );
  }

  return (
    <div className="space-y-3">
      {canWrite ? (
        <div className="flex justify-end">
          <Button
            size="sm"
            variant={creatingRule ? 'outline' : 'primary'}
            onClick={() => {
              setCreatingRule((value) => !value);
              setMessage('');
            }}
          >
            {creatingRule ? '收起新建表单' : '新建规则'}
          </Button>
        </div>
      ) : null}
      {message ? (
        <div
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
        >
          {message}
        </div>
      ) : null}
      {creatingRule ? (
        <div className="space-y-2 rounded-xl border border-blue-200 p-4 dark:border-blue-500/30">
          <div className="font-semibold">新建评测规则</div>
          <div className="flex flex-wrap gap-3">
            <label className="text-sm">
              规则 Key
              <input
                aria-label="规则 Key"
                className="ml-2 rounded border px-2 py-1 dark:bg-gray-900"
                value={ruleForm.ruleKey}
                onChange={(e) =>
                  setRuleForm((f) => ({ ...f, ruleKey: e.target.value }))
                }
              />
            </label>
            <label className="text-sm">
              名称
              <input
                aria-label="规则名称"
                className="ml-2 rounded border px-2 py-1 dark:bg-gray-900"
                value={ruleForm.name}
                onChange={(e) =>
                  setRuleForm((f) => ({ ...f, name: e.target.value }))
                }
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-sm">
              目标对象
              <select
                aria-label="规则目标对象"
                className="ml-2 rounded border px-2 py-1 dark:bg-gray-900"
                value={ruleForm.targetObject}
                onChange={(e) =>
                  setRuleForm((f) => ({
                    ...f,
                    targetObject: e.target.value as
                      | 'EXTERNAL_RUN'
                      | 'INTERNAL_RUN'
                      | 'DATASET_ITEM',
                  }))
                }
              >
                <option value="INTERNAL_RUN">内部运行</option>
                <option value="EXTERNAL_RUN">外部运行</option>
                <option value="DATASET_ITEM">数据集条目</option>
              </select>
            </label>
            <label className="text-sm">
              采样比例
              <input
                aria-label="规则采样比例"
                type="number"
                min={0}
                max={1}
                step={0.1}
                className="ml-2 w-24 rounded border px-2 py-1 dark:bg-gray-900"
                value={ruleForm.sampling}
                onChange={(e) =>
                  setRuleForm((f) => ({
                    ...f,
                    sampling: Number(e.target.value),
                  }))
                }
              />
            </label>
          </div>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={busy === 'create-rule'}
              onClick={createRule}
            >
              创建规则
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setCreatingRule(false)}
            >
              取消
            </Button>
          </div>
        </div>
      ) : null}
      {current.length === 0 ? (
        <div className="py-6 text-center text-sm text-gray-400">
          暂无评测规则{canWrite ? '，点击「新建规则」开始配置' : ''}
        </div>
      ) : (
        current.map((rule) => (
          <RuleCard
            key={rule.id}
            rule={rule}
            canWrite={canWrite}
            canManage={canWrite}
            selected={selectedId === rule.id}
            onSelect={() =>
              setSelectedId(selectedId === rule.id ? '' : rule.id)
            }
            busy={busy}
            message={message}
            evaluatorOptions={evaluatorOptions}
            onAppendVersion={appendVersion}
            onAssign={assign}
            onDisable={disable}
          />
        ))
      )}
      {history.length > 0 ? (
        <details className="rounded-xl border border-gray-200 p-4 dark:border-gray-700">
          <summary className="cursor-pointer text-sm font-medium">
            历史版本（{history.length}）
          </summary>
          <div className="mt-2 space-y-1">
            {history.map((rule) => (
              <div key={rule.id} className="text-sm text-gray-500">
                {rule.ruleKey} v{rule.version} · {rule.name} · 采样{' '}
                {rule.sampling}
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}

export function EvalConfigPanel() {
  const role = useAiOpsRole();
  const canWrite = canManageEvalConfig(role);
  const [tab, setTab] = useState<'evaluators' | 'rules'>('evaluators');

  const {
    data: evaluators,
    loading: evaluatorsLoading,
    error: evaluatorsError,
    refresh: refreshEvaluators,
  } = useRequest(aiQualityApi.listEvaluators);
  const evaluatorList = evaluators ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant={tab === 'evaluators' ? 'primary' : 'outline'}
          onClick={() => setTab('evaluators')}
        >
          判官
        </Button>
        <Button
          size="sm"
          variant={tab === 'rules' ? 'primary' : 'outline'}
          onClick={() => setTab('rules')}
        >
          规则与指派
        </Button>
        {!canWrite ? (
          <span className="text-xs text-gray-400">
            VIEWER 只读，写操作需 ADMIN / SUPER_ADMIN
          </span>
        ) : null}
      </div>
      {tab === 'evaluators' ? (
        <EvaluatorTab
          canWrite={canWrite}
          evaluators={evaluatorList}
          evaluatorsError={evaluatorsError}
          evaluatorsLoading={evaluatorsLoading}
          onRefresh={refreshEvaluators}
        />
      ) : (
        <RulesTab canWrite={canWrite} evaluators={evaluatorList} />
      )}
    </div>
  );
}
