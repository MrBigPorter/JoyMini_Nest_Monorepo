'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@repo/ui';
import { aiQualityApi } from '@/api';
import type {
  EvalDatasetDraftDiff,
  EvalDatasetVersion,
  EvalDraftDiffCase,
} from '@/type/types';
import { errorMessage, fieldLabel } from './dataset-governance-lib';

interface DatasetPublishPanelProps {
  datasetId: string;
  activeVersionId?: string | null;
  canWrite?: boolean;
  readOnly?: boolean;
  readOnlyReason?: string;
  onChanged?: () => void;
}

function changedFieldLabels(fields?: string[]): string {
  if (!fields?.length) return '';
  return fields.map((name) => fieldLabel(name)).join('、');
}

function DiffCaseRow({
  item,
  kind,
}: {
  item: EvalDraftDiffCase;
  kind: 'added' | 'modified' | 'removed';
}) {
  const labels =
    kind === 'modified' ? changedFieldLabels(item.changedFields) : '';
  return (
    <li className="flex flex-wrap items-center gap-2">
      <span className="text-gray-700 dark:text-gray-200">
        {item.question || item.externalKey || item.caseId}
      </span>
      {item.externalKey ? (
        <span className="font-mono text-gray-400 dark:text-gray-500">
          {item.externalKey}
        </span>
      ) : null}
      {labels ? (
        <span className="text-gray-500 dark:text-gray-400">字段：{labels}</span>
      ) : null}
    </li>
  );
}

export function DatasetPublishPanel({
  datasetId,
  activeVersionId,
  canWrite,
  readOnly,
  readOnlyReason,
  onChanged,
}: DatasetPublishPanelProps) {
  const [diff, setDiff] = useState<EvalDatasetDraftDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const [localActiveVersionId, setLocalActiveVersionId] = useState<
    string | null
  >(activeVersionId ?? null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [versions, setVersions] = useState<EvalDatasetVersion[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [activatingId, setActivatingId] = useState<string | null>(null);

  useEffect(() => {
    setLocalActiveVersionId(activeVersionId ?? null);
  }, [activeVersionId]);

  const loadDiff = useCallback(async () => {
    if (typeof aiQualityApi.getDatasetDraftDiff !== 'function') return;
    setDiffLoading(true);
    setDiffError(null);
    try {
      const result = await aiQualityApi.getDatasetDraftDiff(datasetId);
      setDiff(result);
    } catch (err) {
      setDiffError(errorMessage(err, '草稿差异加载失败'));
    } finally {
      setDiffLoading(false);
    }
  }, [datasetId]);

  useEffect(() => {
    setDiff(null);
    setDiffError(null);
    setHistoryOpen(false);
    setVersions(null);
    setHistoryError(null);
    setDialogOpen(false);
    setDialogError(null);
    setReason('');
    setMessage(null);
    void loadDiff();
  }, [datasetId, loadDiff]);

  const openPublishDialog = async () => {
    setDialogError(null);
    setMessage(null);
    setDialogOpen(true);
    await loadDiff();
  };

  const closePublishDialog = () => {
    if (publishing) return;
    setDialogOpen(false);
    setDialogError(null);
  };

  const confirmPublish = async () => {
    const trimmed = reason.trim();
    if (!trimmed) {
      setDialogError('请填写发布原因');
      return;
    }
    if (typeof aiQualityApi.publishDatasetVersion !== 'function') return;
    setPublishing(true);
    setDialogError(null);
    try {
      const result = await aiQualityApi.publishDatasetVersion(datasetId, {
        reason: trimmed,
      });
      setLocalActiveVersionId(result.version.id);
      setMessage(
        result.created
          ? `已发布 v${result.version.version}`
          : `内容未变化，已指向已有版本 v${result.version.version}`,
      );
      setDialogOpen(false);
      setReason('');
      setVersions(null);
      if (historyOpen) {
        await loadVersions();
      }
      await loadDiff();
      onChanged?.();
    } catch (err) {
      setDialogError(errorMessage(err, '发布失败'));
    } finally {
      setPublishing(false);
    }
  };

  const loadVersions = useCallback(async () => {
    if (typeof aiQualityApi.listDatasetVersions !== 'function') return;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const rows = await aiQualityApi.listDatasetVersions(datasetId);
      setVersions(Array.isArray(rows) ? rows : []);
    } catch (err) {
      setHistoryError(errorMessage(err, '版本历史加载失败'));
    } finally {
      setHistoryLoading(false);
    }
  }, [datasetId]);

  const toggleHistory = async () => {
    if (historyOpen) {
      setHistoryOpen(false);
      return;
    }
    setHistoryOpen(true);
    await loadVersions();
  };

  const rollbackTo = async (version: EvalDatasetVersion) => {
    if (typeof aiQualityApi.activateDatasetVersion !== 'function') return;
    setActivatingId(version.id);
    setHistoryError(null);
    setMessage(null);
    try {
      await aiQualityApi.activateDatasetVersion(datasetId, version.id);
      setLocalActiveVersionId(version.id);
      setMessage(`已回滚到 v${version.version}`);
      await loadVersions();
      await loadDiff();
      onChanged?.();
    } catch (err) {
      setHistoryError(errorMessage(err, '回滚失败'));
    } finally {
      setActivatingId(null);
    }
  };

  const unpublishedCount =
    diff?.unpublishedCount ??
    (diff
      ? diff.summary.added + diff.summary.modified + diff.summary.removed
      : 0);


  return (
    <div
      data-testid="dataset-publish-panel"
      className="mt-3 rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900"
    >
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-sm font-semibold">版本与发布</strong>
        {diff?.hasUnpublishedChanges ? (
          <span className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            草稿未发布 {unpublishedCount} 条修改
          </span>
        ) : null}
        {diff && !diff.hasUnpublishedChanges ? (
          <span className="text-xs text-gray-500 dark:text-gray-400">
            {localActiveVersionId
              ? '草稿与当前激活版本一致'
              : '当前数据集暂无用例可发布'}
          </span>
        ) : null}
        {diffLoading ? (
          <span className="text-xs text-gray-500 dark:text-gray-400">
            差异加载中...
          </span>
        ) : null}
        {diffError ? (
          <span className="text-xs text-red-600 dark:text-red-300">
            {diffError}
          </span>
        ) : null}
      </div>

      {readOnly ? (
        <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          {readOnlyReason || '数据集只读，无法发布或回滚版本'}
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        {canWrite && !readOnly ? (
          <Button type="button" onClick={openPublishDialog}>
            发布版本
          </Button>
        ) : null}
        <Button type="button" onClick={toggleHistory}>
          数据集版本历史
        </Button>
      </div>

      {message ? (
        <div className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          {message}
        </div>
      ) : null}

      {dialogOpen ? (
        <div
          role="dialog"
          aria-label="发布数据集版本"
          className="mt-3 rounded-xl border border-gray-200 bg-gray-50 p-4 dark:border-white/10 dark:bg-gray-900"
        >
          <h4 className="mb-2 text-sm font-semibold">发布数据集版本</h4>
          {!diff || diffLoading ? (
            <div className="text-xs text-gray-500 dark:text-gray-400">
              正在加载差异...
            </div>
          ) : (
            <>
              <div className="mb-2 text-xs text-gray-600 dark:text-gray-300">
                新增 {diff.summary.added} 条，修改 {diff.summary.modified}{' '}
                条，删除 {diff.summary.removed} 条，未变化 {diff.unchanged} 条
              </div>
              {!diff.hasUnpublishedChanges ? (
                <div className="mb-2 text-xs text-gray-500 dark:text-gray-400">
                  {localActiveVersionId
                    ? '草稿与当前激活版本一致，无需发布'
                    : '当前没有可发布的用例'}
                </div>
              ) : null}
              {diff.summary.added > 0 ? (
                <div className="mb-2">
                  <strong className="text-xs font-semibold">新增</strong>
                  <ul className="mt-1 space-y-1 text-xs">
                    {diff.added.map((item) => (
                      <DiffCaseRow key={item.caseId} item={item} kind="added" />
                    ))}
                  </ul>
                </div>
              ) : null}
              {diff.summary.modified > 0 ? (
                <div className="mb-2">
                  <strong className="text-xs font-semibold">修改</strong>
                  <ul className="mt-1 space-y-1 text-xs">
                    {diff.modified.map((item) => (
                      <DiffCaseRow
                        key={item.caseId}
                        item={item}
                        kind="modified"
                      />
                    ))}
                  </ul>
                </div>
              ) : null}
              {diff.summary.removed > 0 ? (
                <div className="mb-2">
                  <strong className="text-xs font-semibold">删除</strong>
                  <ul className="mt-1 space-y-1 text-xs">
                    {diff.removed.map((item) => (
                      <DiffCaseRow
                        key={item.caseId}
                        item={item}
                        kind="removed"
                      />
                    ))}
                  </ul>
                </div>
              ) : null}
              <div className="mb-2">
                <label
                  htmlFor="dataset-publish-reason"
                  className="text-xs font-medium text-gray-700 dark:text-gray-200"
                >
                  发布原因
                </label>
                <input
                  id="dataset-publish-reason"
                  aria-label="发布原因"
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="例如：补充 RAG 回归题、修正判分条件"
                  className="mt-1 w-full rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-sm text-gray-800 dark:border-white/10 dark:bg-gray-800 dark:text-gray-100"
                />
              </div>
              {dialogError ? (
                <div
                  role="alert"
                  className="mb-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
                >
                  {dialogError}
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  onClick={confirmPublish}
                  disabled={publishing || !diff.hasUnpublishedChanges}
                >
                  {publishing ? '发布中...' : '确认发布'}
                </Button>
                <Button
                  type="button"
                  onClick={closePublishDialog}
                  disabled={publishing}
                >
                  取消发布
                </Button>
              </div>
            </>
          )}
          {diffError ? (
            <div
              role="alert"
              className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
            >
              {diffError}
            </div>
          ) : null}
        </div>
      ) : null}

      {historyOpen ? (
        <div
          data-testid="dataset-version-history"
          className="mt-3 rounded-lg border border-gray-100 p-3 dark:border-white/10"
        >
          <h4 className="mb-2 text-sm font-semibold">版本历史</h4>
          {historyLoading && !versions ? (
            <div className="text-xs text-gray-500 dark:text-gray-400">
              加载中...
            </div>
          ) : null}
          {historyError ? (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
            >
              {historyError}
            </div>
          ) : null}
          {versions && versions.length === 0 ? (
            <div className="text-xs text-gray-500 dark:text-gray-400">
              暂无已发布版本
            </div>
          ) : null}
          {versions && versions.length > 0 ? (
            <ul className="divide-y divide-gray-100 dark:divide-white/10">
              {versions.map((version) => {
                const isActive = version.id === localActiveVersionId;
                return (
                  <li
                    key={version.id}
                    className="flex flex-wrap items-center gap-2 py-2 text-xs"
                  >
                    <strong className="font-semibold">v{version.version}</strong>
                    {isActive ? (
                      <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
                        当前激活版本
                      </span>
                    ) : null}
                    <span className="text-gray-500 dark:text-gray-400">
                      hash {version.contentHash?.slice(0, 8)} ·{' '}
                      {version.createdAt}
                    </span>
                    {!isActive && !readOnly ? (
                      <Button
                        type="button"
                        disabled={activatingId === version.id}
                        onClick={() => void rollbackTo(version)}
                      >
                        {activatingId === version.id
                          ? '回滚中...'
                          : '回滚到此版本'}
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
