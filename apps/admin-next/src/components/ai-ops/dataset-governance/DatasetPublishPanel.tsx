'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@repo/ui';
import { aiQualityApi } from '@/api';
import type {
  EvalDatasetDraftDiff,
  EvalDatasetVersion,
  EvalDatasetVersionChanges,
  EvalDatasetVersionLatestRun,
  EvalDraftDiffCase,
} from '@/type/types';
import {
  errorMessage,
  extractPublishFieldIssues,
  fieldLabel,
  type PublishFieldIssue,
} from './dataset-governance-lib';

interface DatasetPublishPanelProps {
  datasetId: string;
  activeVersionId?: string | null;
  canWrite?: boolean;
  readOnly?: boolean;
  readOnlyReason?: string;
  onChanged?: () => void;
}

const RUN_MODE_LABELS: Record<string, string> = {
  STORED: '历史回答',
  LIVE: '实时跑 AI',
  EXTERNAL: '外部 harness',
};

const RUN_SCOPE_LABELS: Record<string, string> = {
  full: '全量',
  subset: '子集',
};

function formatPercent(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? `${(value * 100).toFixed(1)}%`
    : '未记录';
}

function textOrMissing(value: string | null | undefined): string {
  return value && value.trim() ? value : '未记录';
}

function changeSummaryText(version: EvalDatasetVersion): string {
  const summary = version.changeSummary;
  if (!summary) return '';
  if (summary.isFirstVersion) return `首版 · ${summary.total} 条用例`;
  return `相对 v${summary.baseVersion ?? '?'}：+${summary.added} ~${summary.modified} -${summary.removed}`;
}

function RunSummaryBlock({
  run,
}: {
  run: EvalDatasetVersionLatestRun | null | undefined;
}) {
  if (!run) return <div>未评测</div>;
  const metrics = run.metrics;
  const isAccuracy = metrics.rateKind === 'accuracy';
  const rateLabel = isAccuracy ? '准确率' : '通过率';
  const modeLabel = textOrMissing(
    run.mode ? (RUN_MODE_LABELS[run.mode] ?? run.mode) : null,
  );
  const scopeLabel = run.scope
    ? (RUN_SCOPE_LABELS[run.scope] ?? run.scope)
    : '全量';
  const timeText = run.finishedAt ?? run.startedAt ?? '未记录';
  const calibreText = isAccuracy
    ? `判定 ${metrics.judgedCases ?? '未记录'} 条 · 覆盖率 ${formatPercent(metrics.coverage)} · 正确 ${metrics.correct ?? '未记录'} / 错误 ${metrics.incorrect ?? '未记录'}`
    : `判过 ${metrics.judged ?? '未记录'} / 共 ${metrics.total ?? '未记录'} 条 · 有效通过 ${formatPercent(metrics.validPassRate)}`;
  return (
    <div className="space-y-0.5 text-gray-600 dark:text-gray-300">
      <div>
        运行：{modeLabel} · {scopeLabel}
        {run.isBaseline ? ' · 基线' : ''} · {timeText}
      </div>
      <div>
        指标：{rateLabel} {formatPercent(metrics.rate)}
      </div>
      <div>口径：{calibreText}</div>
      <div>
        判官：{textOrMissing(run.judgeModel)} / {textOrMissing(run.judgeVendor)}
        {' · '}判官规范 {textOrMissing(run.judgeSpecVersion)}
        {' · '}prompt{' '}
        {run.judgePromptHash ? run.judgePromptHash.slice(0, 8) : '未记录'}
        {' · '}指标规范 {textOrMissing(run.metricSpecVersion)}
      </div>
      <div>
        代码：{textOrMissing(run.codeVersion)}
        {' · '}变量映射 {textOrMissing(run.variableMappingVersionId)}
        {' · '}知识指纹 {textOrMissing(run.knowledgeFingerprint)}
      </div>
    </div>
  );
}

function VersionMetaLines({ version }: { version: EvalDatasetVersion }) {
  const summaryText = changeSummaryText(version);
  return (
    <div className="mt-1 space-y-1">
      {summaryText ? (
        <div className="text-gray-700 dark:text-gray-200">{summaryText}</div>
      ) : null}
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-gray-500 dark:text-gray-400">
        <span>发布原因：{version.publishReason?.trim() || '未填写'}</span>
        <span>发布人：{version.createdByName || '未记录'}</span>
        <span>时间：{version.createdAt}</span>
      </div>
      <RunSummaryBlock run={version.latestRun} />
    </div>
  );
}

function VersionChangesDetail({
  changes,
}: {
  changes: EvalDatasetVersionChanges;
}) {
  const sections: Array<{
    key: 'added' | 'modified' | 'removed';
    title: string;
    items: EvalDraftDiffCase[];
  }> = [
    { key: 'added', title: '新增', items: changes.added },
    { key: 'modified', title: '修改', items: changes.modified },
    { key: 'removed', title: '删除', items: changes.removed },
  ];
  const hasItems = sections.some((section) => section.items.length > 0);
  return (
    <div className="mt-2 space-y-1 rounded-lg bg-gray-50 p-2 dark:bg-white/5">
      {!hasItems ? (
        <div className="text-gray-500 dark:text-gray-400">无用例变更</div>
      ) : null}
      {sections
        .filter((section) => section.items.length > 0)
        .map((section) => (
          <div key={section.key}>
            <strong className="font-semibold">{section.title}</strong>
            <ul className="mt-1 space-y-1">
              {section.items.map((item) => (
                <DiffCaseRow
                  key={`${section.key}-${item.caseId}`}
                  item={item}
                  kind={section.key}
                />
              ))}
            </ul>
          </div>
        ))}
    </div>
  );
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
  const [publishIssues, setPublishIssues] = useState<PublishFieldIssue[]>([]);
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
  const [expandedVersionId, setExpandedVersionId] = useState<string | null>(
    null,
  );
  const [changesByVersionId, setChangesByVersionId] = useState<
    Record<string, EvalDatasetVersionChanges>
  >({});
  const [changesLoadingId, setChangesLoadingId] = useState<string | null>(null);
  const [changesError, setChangesError] = useState<{
    versionId: string;
    message: string;
  } | null>(null);
  const [rollbackTarget, setRollbackTarget] =
    useState<EvalDatasetVersion | null>(null);
  const [rollbackReason, setRollbackReason] = useState('');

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
    setExpandedVersionId(null);
    setChangesByVersionId({});
    setChangesLoadingId(null);
    setChangesError(null);
    setRollbackTarget(null);
    setRollbackReason('');
    setActivatingId(null);
    setDialogOpen(false);
    setDialogError(null);
    setPublishIssues([]);
    setReason('');
    setMessage(null);
    void loadDiff();
  }, [datasetId, loadDiff]);

  const openPublishDialog = async () => {
    setDialogError(null);
    setPublishIssues([]);
    setMessage(null);
    setDialogOpen(true);
    await loadDiff();
  };

  const closePublishDialog = () => {
    if (publishing) return;
    setDialogOpen(false);
    setDialogError(null);
    setPublishIssues([]);
  };

  const confirmPublish = async () => {
    const trimmed = reason.trim();
    if (!trimmed) {
      setDialogError('请填写发布原因');
      setPublishIssues([]);
      return;
    }
    if (typeof aiQualityApi.publishDatasetVersion !== 'function') return;
    setPublishing(true);
    setDialogError(null);
    setPublishIssues([]);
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
      setPublishIssues([]);
      setReason('');
      setVersions(null);
      if (historyOpen) {
        await loadVersions();
      }
      await loadDiff();
      onChanged?.();
    } catch (err) {
      setDialogError(errorMessage(err, '发布失败'));
      setPublishIssues(extractPublishFieldIssues(err));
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

  const toggleChanges = async (version: EvalDatasetVersion) => {
    if (expandedVersionId === version.id) {
      setExpandedVersionId(null);
      return;
    }
    setExpandedVersionId(version.id);
    setChangesError(null);
    if (changesByVersionId[version.id]) return;
    if (typeof aiQualityApi.getDatasetVersionChanges !== 'function') return;
    setChangesLoadingId(version.id);
    try {
      const result = await aiQualityApi.getDatasetVersionChanges(
        datasetId,
        version.id,
      );
      setChangesByVersionId((prev) => ({ ...prev, [version.id]: result }));
    } catch (err) {
      setChangesError({
        versionId: version.id,
        message: errorMessage(err, '变更明细加载失败'),
      });
    } finally {
      setChangesLoadingId(null);
    }
  };

  const requestRollback = (version: EvalDatasetVersion) => {
    setRollbackTarget(version);
    setRollbackReason('');
    setHistoryError(null);
    setMessage(null);
  };

  const cancelRollback = () => {
    if (activatingId) return;
    setRollbackTarget(null);
    setRollbackReason('');
  };

  const confirmRollback = async () => {
    const target = rollbackTarget;
    if (!target) return;
    if (typeof aiQualityApi.activateDatasetVersion !== 'function') return;
    setActivatingId(target.id);
    setHistoryError(null);
    setMessage(null);
    try {
      const trimmed = rollbackReason.trim();
      await aiQualityApi.activateDatasetVersion(
        datasetId,
        target.id,
        trimmed ? { reason: trimmed } : {},
      );
      setLocalActiveVersionId(target.id);
      setMessage(`已回滚到 v${target.version}`);
      setRollbackTarget(null);
      setRollbackReason('');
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

  const currentActiveVersion =
    versions?.find((row) => row.id === localActiveVersionId) ?? null;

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
                  {publishIssues.length > 0 ? (
                    <ul
                      data-testid="publish-field-errors"
                      className="mt-1 space-y-1"
                    >
                      {publishIssues.map((issue, index) => (
                        <li
                          key={`${issue.caseId ?? ''}-${issue.path}-${index}`}
                        >
                          <span>用例 {issue.caseId ?? '未提供'}</span>
                          {issue.factId ? (
                            <span> · 事实 {issue.factId}</span>
                          ) : null}
                          <span>
                            {' '}
                            · 字段 {issue.path || issue.field || '未定位'}
                          </span>
                          <span>：{issue.reason}</span>
                          {issue.code ? <span>（{issue.code}）</span> : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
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
                const isExpanded = expandedVersionId === version.id;
                const changes = changesByVersionId[version.id];
                const changesLoading = changesLoadingId === version.id;
                const detailError =
                  changesError?.versionId === version.id
                    ? changesError.message
                    : null;
                return (
                  <li
                    key={version.id}
                    data-testid={`dataset-version-${version.version}`}
                    className="py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="font-semibold">
                        v{version.version}
                      </strong>
                      {isActive ? (
                        <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
                          当前激活版本
                        </span>
                      ) : null}
                      <span className="text-gray-500 dark:text-gray-400">
                        hash {version.contentHash?.slice(0, 8)} ·{' '}
                        {version.createdAt}
                      </span>
                      <Button
                        type="button"
                        onClick={() => void toggleChanges(version)}
                      >
                        {isExpanded ? '收起变更明细' : '查看变更明细'}
                      </Button>
                      {!isActive && !readOnly ? (
                        <Button
                          type="button"
                          disabled={activatingId === version.id}
                          onClick={() => requestRollback(version)}
                        >
                          {activatingId === version.id
                            ? '回滚中...'
                            : '回滚到此版本'}
                        </Button>
                      ) : null}
                    </div>
                    <VersionMetaLines version={version} />
                    {isExpanded ? (
                      <div>
                        {changesLoading ? (
                          <div className="mt-1 text-gray-500 dark:text-gray-400">
                            变更明细加载中...
                          </div>
                        ) : null}
                        {detailError ? (
                          <div
                            role="alert"
                            className="mt-1 rounded-lg border border-red-200 bg-red-50 px-2 py-1 text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
                          >
                            {detailError}
                          </div>
                        ) : null}
                        {changes ? (
                          <VersionChangesDetail changes={changes} />
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          {rollbackTarget ? (
            <div
              role="dialog"
              aria-label="确认回滚数据集版本"
              data-testid="dataset-rollback-confirm"
              className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs dark:border-amber-500/30 dark:bg-amber-500/10"
            >
              <h5 className="mb-2 text-sm font-semibold">
                确认回滚到 v{rollbackTarget.version}
              </h5>
              <div className="mb-2 space-y-1">
                <strong className="font-semibold">
                  目标版本 v{rollbackTarget.version}
                </strong>
                <VersionMetaLines version={rollbackTarget} />
              </div>
              <div className="mb-2 space-y-1">
                <strong className="font-semibold">当前激活版本</strong>
                {currentActiveVersion ? (
                  <VersionMetaLines version={currentActiveVersion} />
                ) : (
                  <div>未记录</div>
                )}
              </div>
              <div className="mb-2">
                <label
                  htmlFor="dataset-rollback-reason"
                  className="text-xs font-medium text-gray-700 dark:text-gray-200"
                >
                  回滚原因（可选）
                </label>
                <input
                  id="dataset-rollback-reason"
                  aria-label="回滚原因（可选）"
                  type="text"
                  value={rollbackReason}
                  onChange={(e) => setRollbackReason(e.target.value)}
                  placeholder="例如：回退到稳定版本"
                  className="mt-1 w-full rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-sm text-gray-800 dark:border-white/10 dark:bg-gray-800 dark:text-gray-100"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  onClick={() => void confirmRollback()}
                  disabled={activatingId === rollbackTarget.id}
                >
                  {activatingId === rollbackTarget.id
                    ? '回滚中...'
                    : '确认回滚'}
                </Button>
                <Button
                  type="button"
                  onClick={cancelRollback}
                  disabled={Boolean(activatingId)}
                >
                  取消
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
