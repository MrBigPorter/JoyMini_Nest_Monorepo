'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useRequest } from 'ahooks';
import { Button } from '@repo/ui';
import { aiOpsApi } from '@/api';
import { PageHeader } from '@/components/scaffold/PageHeader';
import { FlowStepBar } from '@/components/ai-ops/flow-step-bar';
import { AiErrorBanner } from '@/components/ai-ops/AiErrorBanner';
import { TargetHistoryDrawer } from '@/components/ai-ops/TargetHistoryDrawer';
import { canAnnotate, useAiOpsRole } from '@/lib/ai-ops-permissions';
import type {
  AiAnnotationLabels,
  AiAnnotationRow,
  AiAnnotationTraffic,
} from '@/type/types';

const cardClass =
  'rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900';

const CORRECTNESS_OPTIONS = [
  { value: 'solved', label: '✅ 解决了' },
  { value: 'partial', label: '🟡 部分解决' },
  { value: 'unsolved', label: '❌ 没解决' },
  { value: 'unsafe', label: '⚠️ 有风险' },
  { value: 'abstain', label: '🤔 看不懂' },
] as const;

const EMPTY_LABELS: AiAnnotationLabels = {
  correctness: null,
  comment: '',
};

const TRAFFIC_OPTIONS: Array<{
  value: '' | AiAnnotationTraffic;
  label: string;
}> = [
  { value: '', label: '默认（生产=真实，本地=全部）' },
  { value: 'all', label: '全部流量' },
  { value: 'real', label: '真实流量' },
  { value: 'sim', label: '模拟流量' },
  { value: 'acceptance', label: '验收流量' },
];

const TRAFFIC_LABELS: Record<AiAnnotationTraffic, string> = {
  all: '全部流量',
  real: '真实流量',
  sim: '模拟流量',
  acceptance: '验收流量',
};

function trafficBadgeClass(source?: string): string {
  if (source === 'acceptance') {
    return 'bg-purple-100 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300';
  }
  if (source === 'sim') {
    return 'bg-sky-100 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300';
  }
  return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300';
}

function keyOf(row: AiAnnotationRow): string {
  return `${row.caseId}#${row.turn}`;
}

/** 指标族只用于展示：内部解决度与外部答案正确性不能合成一个百分比。 */
function metricFamilyLabel(family: string): string {
  if (family === 'verdict3') return '内部解决度';
  if (family.startsWith('answer_accuracy')) return '外部答案正确性';
  return family;
}

/** 保存失败要说清楚是「冲突」还是普通失败，否则标注者只会反复点保存。 */
function saveErrorMessage(error: unknown): string {
  const status =
    (error as { response?: { status?: number } })?.response?.status ??
    (error as { status?: number })?.status;
  if (status === 409) {
    return '该样本已被其他管理员修改，请刷新队列后重试。';
  }
  const message = (error as { message?: string })?.message;
  return message || '保存失败，请重试';
}

/** 提升失败：400 缺期望、409 已以不同期望提升，都必须说清原因。 */
function promoteErrorMessage(error: unknown): string {
  const status =
    (error as { response?: { status?: number } })?.response?.status ??
    (error as { status?: number })?.status;
  if (status === 400) {
    return '至少填写一条期望要点后再提升。';
  }
  if (status === 409) {
    return '该轮次已提升为校准样本且期望不同，未覆盖原样本。';
  }
  const message = (error as { message?: string })?.message;
  return message || '提升失败，请重试';
}

/** 期望要点按行拆分；每行一条 mustMention。 */
function parseExpectLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** 已提升样本冻结的 mustMention；没有填写或格式不符时返回空数组。 */
function sampleMustMention(expect: Record<string, unknown> | null | undefined) {
  const value = expect?.mustMention;
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 保存后按最新队列挑下一条：
 * - 当前行仍在列表（已完成/全部）：选中它后面一条，已是最后一条则留在原地；
 * - 当前行被筛掉（待标注）：选中原位置的下一条，末尾则回到新的第一条，空队列返回 null。
 */
function selectionAfterSave(
  freshRows: AiAnnotationRow[],
  savedKey: string,
  previousIndex: number,
): string | null {
  const savedIndex = freshRows.findIndex((row) => keyOf(row) === savedKey);
  if (savedIndex >= 0) {
    const next = freshRows[savedIndex + 1] ?? freshRows[savedIndex];
    return keyOf(next);
  }
  if (freshRows.length === 0) return null;
  const nextIndex =
    previousIndex >= 0 && previousIndex < freshRows.length ? previousIndex : 0;
  return keyOf(freshRows[nextIndex]);
}

function AiAnnotationsContent() {
  const searchParams = useSearchParams();
  const runId = searchParams.get('runId')?.trim() || null;
  const role = useAiOpsRole();
  const allowed = canAnnotate(role);
  const [filter, setFilter] = useState<'pending' | 'done' | 'all'>('pending');
  const [traffic, setTraffic] = useState<'' | AiAnnotationTraffic>('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [form, setForm] = useState<AiAnnotationLabels>(EMPTY_LABELS);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [refreshWarning, setRefreshWarning] = useState<string | null>(null);
  const [expectText, setExpectText] = useState('');
  const [promoting, setPromoting] = useState(false);
  const [promoteError, setPromoteError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  const { data, loading, error, refresh, refreshAsync } = useRequest(
    () =>
      aiOpsApi.getAnnotationQueue(
        filter,
        runId ? { runId } : traffic ? { traffic } : undefined,
      ),
    { ready: allowed, refreshDeps: [filter, traffic, runId, allowed] },
  );

  // 会话集口径校准：只采用有运行关联的会话标注；保存后随完成数刷新。
  const { data: calibration } = useRequest(
    () => aiOpsApi.getConversationCalibration(),
    { ready: allowed, refreshDeps: [allowed, data?.done] },
  );

  const rows = data?.rows ?? [];
  const selected = useMemo(
    () => rows.find((row) => keyOf(row) === selectedKey) ?? null,
    [rows, selectedKey],
  );
  const selectedIndex = selected
    ? rows.findIndex((row) => keyOf(row) === selectedKey)
    : -1;
  const frozenExpectations = useMemo(
    () => (selected?.sample ? sampleMustMention(selected.sample.expect) : []),
    [selected],
  );

  useEffect(() => {
    if (!selected) {
      setForm(EMPTY_LABELS);
      setExpectText('');
      return;
    }
    setForm({ ...selected.labels });
    setSaveError(null);
    setRefreshWarning(null);
    setExpectText('');
    setPromoteError(null);
  }, [selectedKey, selected]);

  function selectAt(index: number) {
    const target = rows[index];
    if (!target) return;
    setSelectedKey(keyOf(target));
  }

  function selectNext() {
    if (rows.length === 0) {
      setSelectedKey(null);
      return;
    }
    const currentIndex = rows.findIndex((row) => keyOf(row) === selectedKey);
    const nextIndex =
      currentIndex < 0 ? 0 : Math.min(currentIndex + 1, rows.length - 1);
    selectAt(nextIndex);
  }

  async function save() {
    if (!selected || !form.correctness) return;
    const savedKey = keyOf(selected);
    const previousIndex = rows.findIndex((row) => keyOf(row) === savedKey);
    setSaving(true);
    setSaveError(null);
    setRefreshWarning(null);
    try {
      await aiOpsApi.saveAnnotation(selected.caseId, selected.turn, form);
    } catch (err: any) {
      setSaveError(saveErrorMessage(err));
      setSaving(false);
      return;
    }
    try {
      // 等最新队列回来再选下一条，避免按旧顺序/旧筛选推进。
      const fresh = await refreshAsync();
      const freshRows = fresh?.rows ?? rows;
      setSelectedKey(selectionAfterSave(freshRows, savedKey, previousIndex));
    } catch {
      setRefreshWarning('已保存，但刷新队列失败，请手动刷新。');
    } finally {
      setSaving(false);
    }
  }

  async function promote() {
    if (!selected?.conversationId) return;
    const mustMention = parseExpectLines(expectText);
    if (mustMention.length === 0) {
      setPromoteError('至少填写一条期望要点后再提升。');
      return;
    }
    setPromoting(true);
    setPromoteError(null);
    setRefreshWarning(null);
    try {
      await aiOpsApi.promoteAnnotation({
        conversationId: selected.conversationId,
        turn: selected.turn,
        expect: { mustMention },
      });
    } catch (err: any) {
      setPromoteError(promoteErrorMessage(err));
      setPromoting(false);
      return;
    }
    try {
      await refreshAsync();
      setExpectText('');
    } catch {
      setRefreshWarning('提升成功，但刷新队列失败，请手动刷新。');
      setExpectText('');
    } finally {
      setPromoting(false);
    }
  }

  if (!allowed) {
    return (
      <div className="space-y-5 p-4">
        <PageHeader title="人工标注" />
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          当前角色为 {role || 'viewer'}，无权标注。请联系管理员开通权限。
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 p-4">
      <PageHeader title="人工标注" />
      <FlowStepBar path="/ai-ops/annotations" />

      {runId ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-800 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-200">
          <span>
            正在标注运行 <span className="font-mono text-xs">{runId}</span>
          </span>
          <a
            href="/ai-ops/annotations"
            className="ml-auto rounded border border-blue-300 px-2 py-0.5 text-xs hover:bg-blue-100 dark:border-blue-500/40 dark:hover:bg-blue-500/20"
          >
            清除运行筛选
          </a>
        </div>
      ) : null}

      {error ? (
        <AiErrorBanner
          message="读取标注队列失败，请稍后重试。"
          onRetry={() => void refresh()}
        />
      ) : null}

      {calibration ? (
        <section data-testid="conversation-calibration" className={cardClass}>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold">判官校准（会话集）</span>
            {calibration.unlinked > 0 ? (
              <span className="rounded border border-amber-300 px-2 py-0.5 text-xs text-amber-700 dark:border-amber-500/30 dark:text-amber-300">
                无法定位运行 {calibration.unlinked} 条
              </span>
            ) : null}
            {calibration.excluded > 0 ? (
              <span className="text-xs text-gray-500">
                未纳入比对 {calibration.excluded} 条
              </span>
            ) : null}
          </div>
          {calibration.groups.length === 0 ? (
            <div className="mt-1 text-xs text-gray-400">{calibration.note}</div>
          ) : (
            <div className="mt-3 space-y-3">
              {calibration.groups.map((group) => (
                <div
                  key={group.metricFamily}
                  data-testid={`calibration-group-${group.metricFamily}`}
                  className="rounded-lg border border-gray-100 p-3 dark:border-white/10"
                >
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">
                      {metricFamilyLabel(group.metricFamily)}
                    </span>
                    <span className="text-xs text-gray-500">
                      可比对 {group.n} 条 · 覆盖会话 {group.conversations} 个
                    </span>
                    {group.status === 'ok' ? (
                      <span className="text-xs text-gray-500">
                        {group.humanPassRate != null
                          ? ` · 人工通过率 ${group.humanPassRate}%`
                          : ''}
                        {group.judgePassRate != null
                          ? ` · 判官通过率 ${group.judgePassRate}%`
                          : ''}
                        {` · 一致率 ${group.agreementRate}%`}
                      </span>
                    ) : (
                      <span className="rounded border border-amber-300 px-2 py-0.5 text-xs text-amber-700 dark:border-amber-500/30 dark:text-amber-300">
                        样本不足（需 ≥{calibration.threshold} 条），不下结论
                      </span>
                    )}
                    {group.unavailable > 0 ? (
                      <span className="rounded border border-amber-300 px-2 py-0.5 text-xs text-amber-700 dark:border-amber-500/30 dark:text-amber-300">
                        不可校准 {group.unavailable} 条
                      </span>
                    ) : null}
                  </div>
                  {group.disagreements.length > 0 ? (
                    <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto text-xs text-gray-600 dark:text-gray-300">
                      {group.disagreements.map((item) => (
                        <li
                          key={`${item.conversationId ?? item.caseId}-${item.labelerId}`}
                        >
                          会话{' '}
                          <span className="font-mono">
                            {item.conversationId ?? item.caseId}
                          </span>
                          ：判官 {item.judgeVerdict} / 人工{' '}
                          {item.humanCorrectness}
                          {item.judgeReason
                            ? ` · 判官理由：${item.judgeReason}`
                            : ''}
                          {item.humanComment
                            ? ` · 人工备注：${item.humanComment}`
                            : ''}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <div className="mt-1 text-xs text-gray-400">{group.note}</div>
                </div>
              ))}
              <div className="text-xs text-gray-400">{calibration.note}</div>
            </div>
          )}
        </section>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ['pending', '待标注'],
            ['done', '已完成'],
            ['all', '全部'],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            size="sm"
            variant={filter === value ? 'primary' : 'outline'}
            onClick={() => {
              setFilter(value);
              setSelectedKey(null);
            }}
          >
            {label}
          </Button>
        ))}
        {!runId ? (
          <label className="ml-2 flex items-center gap-2 text-sm text-gray-500">
            流量来源
            <select
              className="rounded-lg border px-2 py-1.5 text-sm dark:border-white/10 dark:bg-gray-800"
              value={traffic}
              onChange={(event) => {
                setTraffic(event.target.value as '' | AiAnnotationTraffic);
                setSelectedKey(null);
              }}
            >
              {TRAFFIC_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <span className="ml-auto text-sm text-gray-500">
          {runId
            ? '当前口径：运行作用域（忽略流量筛选）'
            : `当前口径：${
                data?.meta?.traffic
                  ? TRAFFIC_LABELS[data.meta.traffic]
                  : '环境默认'
              }`}{' '}
          · 已完成 {data?.done ?? 0} / {data?.total ?? 0}
        </span>
      </div>

      {loading ? (
        <div className="py-6 text-center text-sm text-gray-400">加载中…</div>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border border-gray-100 bg-white px-4 py-6 text-center text-sm text-gray-500 dark:border-white/10 dark:bg-gray-900">
          当前筛选下没有样本。
          {data?.meta?.reason ? `（${data.meta.reason}）` : ''}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1.1fr_1fr]">
          <section className={cardClass}>
            <h2 className="text-sm font-semibold">队列（{rows.length}）</h2>
            <div className="mt-3 max-h-[60vh] space-y-2 overflow-y-auto pr-1">
              {rows.map((row) => {
                const active = keyOf(row) === selectedKey;
                return (
                  <button
                    key={keyOf(row)}
                    type="button"
                    onClick={() => setSelectedKey(keyOf(row))}
                    className={`w-full rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                      active
                        ? 'border-blue-400 bg-blue-50 dark:border-blue-500/50 dark:bg-blue-500/10'
                        : 'border-gray-100 hover:bg-gray-50 dark:border-white/10 dark:hover:bg-white/5'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-gray-500">
                        {row.caseId}#{row.turn}
                      </span>
                      <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] dark:bg-white/10">
                        {row.intent ?? 'unknown'}
                      </span>
                      {row.runId ? (
                        <span
                          title={row.runId}
                          className="rounded-full bg-indigo-100 px-2 py-0.5 font-mono text-[11px] text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300"
                        >
                          运行 {row.runId.slice(0, 8)}
                        </span>
                      ) : null}
                      {row.evalCaseId ? (
                        <span
                          title={row.evalCaseId}
                          className="rounded-full bg-cyan-100 px-2 py-0.5 text-[11px] text-cyan-700 dark:bg-cyan-500/20 dark:text-cyan-300"
                        >
                          用例 {row.evalCaseId}
                        </span>
                      ) : null}
                      {row.sample ? (
                        <span
                          data-testid="sample-badge"
                          className="rounded-full bg-teal-100 px-2 py-0.5 text-[11px] text-teal-700 dark:bg-teal-500/20 dark:text-teal-300"
                        >
                          已提升 v{row.sample.version}
                        </span>
                      ) : null}
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] ${trafficBadgeClass(row.source)}`}
                      >
                        {TRAFFIC_LABELS[
                          (row.source as AiAnnotationTraffic) ?? 'real'
                        ] ?? row.source}
                      </span>
                      {row.labelSource === 'prelabel' ? (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                          预标注
                        </span>
                      ) : null}
                      <span
                        className={`ml-auto text-xs ${
                          row.status === 'done'
                            ? 'text-emerald-600 dark:text-emerald-300'
                            : 'text-amber-600 dark:text-amber-300'
                        }`}
                      >
                        {row.status === 'done' ? '已完成' : '待标注'}
                      </span>
                    </div>
                    <div className="mt-1 line-clamp-2 text-gray-700 dark:text-gray-300">
                      {row.question}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          <section className={cardClass}>
            {!selected ? (
              <p className="py-10 text-center text-sm text-gray-500">
                从左侧选择一条样本开始标注。
              </p>
            ) : (
              <div className="space-y-4">
                <div>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-sm font-semibold">样本</h2>
                        {selectedIndex >= 0 ? (
                          <span
                            data-testid="sample-position"
                            className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-600 dark:bg-white/10 dark:text-gray-300"
                          >
                            第 {selectedIndex + 1} / {rows.length} 条
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 font-mono text-xs text-gray-500">
                        <span>
                          {selected.caseId}#{selected.turn} · {selected.intent}
                          {selected.guidelineVersion
                            ? ` · 指南 ${selected.guidelineVersion}`
                            : ''}
                        </span>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        data-testid="prev-sample"
                        size="sm"
                        variant="outline"
                        onClick={() => selectAt(selectedIndex - 1)}
                        disabled={saving || selectedIndex <= 0}
                      >
                        上一条
                      </Button>
                      <Button
                        data-testid="next-sample"
                        size="sm"
                        variant="outline"
                        onClick={() => selectAt(selectedIndex + 1)}
                        disabled={
                          saving ||
                          selectedIndex < 0 ||
                          selectedIndex >= rows.length - 1
                        }
                      >
                        下一条
                      </Button>
                      <button
                        type="button"
                        onClick={() => setHistoryOpen(true)}
                        className="rounded-lg border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50 dark:border-white/10 dark:text-gray-300 dark:hover:bg-white/5"
                      >
                        变更历史
                      </button>
                    </div>
                  </div>
                </div>

                <div className="rounded-lg bg-gray-50 p-3 text-sm dark:bg-white/5">
                  <div className="text-xs text-gray-500">用户问题</div>
                  <div className="mt-1 whitespace-pre-wrap">
                    {selected.question}
                  </div>
                </div>

                <div className="rounded-lg bg-gray-50 p-3 text-sm dark:bg-white/5">
                  <div className="text-xs text-gray-500">AI 回答</div>
                  <div className="mt-1 max-h-64 overflow-y-auto whitespace-pre-wrap">
                    {selected.answer}
                  </div>
                </div>

                {selected.prelabel ? (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                    预标注建议：
                    {CORRECTNESS_OPTIONS.find(
                      (option) =>
                        option.value === selected.prelabel?.correctness,
                    )?.label ?? '未标注'}
                    {selected.prelabel.confidence != null
                      ? ` · 置信度 ${selected.prelabel.confidence.toFixed(2)}`
                      : ' · 置信度未记录'}
                    {selected.labelSource === 'human'
                      ? ' · 你已改判，预标注原样保留可追溯'
                      : ''}
                  </div>
                ) : null}

                <div
                  data-testid="promote-sample"
                  className="rounded-lg border border-teal-200 bg-teal-50/60 p-3 text-sm dark:border-teal-500/30 dark:bg-teal-500/10"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-teal-900 dark:text-teal-200">
                      校准样本
                    </span>
                    {selected.sample ? (
                      <span className="rounded-full bg-teal-100 px-2 py-0.5 text-[11px] text-teal-700 dark:bg-teal-500/20 dark:text-teal-300">
                        已提升 v{selected.sample.version}
                        {selected.sample.isDeleted ? ' · 已下架' : ''}
                      </span>
                    ) : (
                      <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-600 dark:bg-white/10 dark:text-gray-300">
                        未提升
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-teal-800/80 dark:text-teal-200/80">
                    把这一轮问答冻结成带期望的样本，判分后与人工标签配对。
                    重复提升同期望返回原样本；不同期望会冲突且不覆盖。
                  </p>
                  {frozenExpectations.length > 0 ? (
                    <div
                      data-testid="sample-expectation"
                      className="mt-2 rounded-md border border-teal-200/70 bg-white/60 px-3 py-2 text-xs dark:border-teal-500/30 dark:bg-gray-800/60"
                    >
                      <div className="font-medium text-teal-900 dark:text-teal-200">
                        已冻结的期望要点
                      </div>
                      <ul className="mt-1 list-disc space-y-1 pl-4 text-teal-900/90 dark:text-teal-100/90">
                        {frozenExpectations.map((item, index) => (
                          <li key={`${index}-${item}`}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {selected.conversationId ? (
                    <div className="mt-2 space-y-2">
                      <textarea
                        data-testid="expect-input"
                        className="w-full rounded-lg border border-teal-200 px-2 py-2 text-sm dark:border-teal-500/30 dark:bg-gray-800"
                        rows={3}
                        maxLength={1000}
                        value={expectText}
                        onChange={(event) => setExpectText(event.target.value)}
                        placeholder={
                          '每行一条必须出现的内容，例如：\n退款时效为 3-5 个工作日'
                        }
                      />
                      {promoteError ? (
                        <p
                          role="alert"
                          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
                        >
                          {promoteError}
                        </p>
                      ) : null}
                      <Button
                        data-testid="promote-button"
                        size="sm"
                        variant="outline"
                        onClick={() => void promote()}
                        disabled={
                          promoting || parseExpectLines(expectText).length === 0
                        }
                      >
                        {promoting ? '提升中…' : '提升为校准样本'}
                      </Button>
                    </div>
                  ) : (
                    <p className="mt-2 text-xs text-gray-500">
                      运行作用域样本没有来源会话，暂不支持提升。
                    </p>
                  )}
                </div>

                <label className="block text-sm">
                  <span className="text-sm font-medium text-gray-700 dark:text-gray-200">
                    这条回答解决用户问题了吗？
                  </span>
                  <select
                    className="mt-1 w-full rounded-lg border px-2 py-2 dark:border-white/10 dark:bg-gray-800"
                    value={form.correctness ?? ''}
                    onChange={(event) =>
                      setForm({
                        ...form,
                        correctness:
                          (event.target
                            .value as AiAnnotationLabels['correctness']) ||
                          null,
                      })
                    }
                  >
                    <option value="">请选择</option>
                    {CORRECTNESS_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-sm">
                  <span className="text-xs text-gray-500">备注</span>
                  <textarea
                    className="mt-1 w-full rounded-lg border px-2 py-2 dark:border-white/10 dark:bg-gray-800"
                    rows={3}
                    maxLength={500}
                    value={form.comment}
                    onChange={(event) =>
                      setForm({ ...form, comment: event.target.value })
                    }
                    placeholder="为什么这样判？"
                  />
                </label>

                {saveError ? (
                  <p
                    role="alert"
                    className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
                  >
                    {saveError}
                  </p>
                ) : null}

                {refreshWarning ? (
                  <p
                    role="status"
                    className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
                  >
                    {refreshWarning}
                  </p>
                ) : null}

                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={() => void save()}
                    disabled={saving || !form.correctness}
                  >
                    {saving ? '保存中…' : '保存并下一条'}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={selectNext}
                    disabled={saving}
                  >
                    跳过
                  </Button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {historyOpen && selected && (
        <TargetHistoryDrawer
          module="ai-eval"
          target={`${selected.caseId}#${selected.turn}`}
          title="标注变更历史"
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </div>
  );
}

/**
 * `useSearchParams` 在 Next 的静态构建中必须位于 Suspense 边界内，
 * 否则整页会退化为客户端渲染并在 build 阶段报错。
 */
export default function AiAnnotationsPage() {
  return (
    <Suspense
      fallback={<div className="p-4 text-sm text-gray-400">加载中…</div>}
    >
      <AiAnnotationsContent />
    </Suspense>
  );
}
