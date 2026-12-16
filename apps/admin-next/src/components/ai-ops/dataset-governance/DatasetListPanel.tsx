'use client';

import { useEffect, useMemo, useState } from 'react';
import type { EvalDataset, EvalDatasetCategory } from '@/type/types';
import {
  DATASET_CATEGORY_LABELS,
  datasetCategoryOf,
  groupDatasets,
} from './dataset-governance-lib';

interface Props {
  datasets: EvalDataset[];
  selectedId?: string;
  onSelect: (id: string) => void;
}

const CATEGORY_TAB_ORDER: EvalDatasetCategory[] = [
  'canonical',
  'frozen',
  'active',
  'archived',
  'system',
];

export const DATASET_PAGE_SIZE = 10;

function formatUpdatedAt(value?: string | null): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toISOString().slice(0, 10);
}

/**
 * 数据集治理列表：按主评测集 / 冻结 / 归档 / 普通 / 系统分组，
 * 系统临时集默认收起；支持搜索与分类筛选。
 */
export function DatasetListPanel({ datasets, selectedId, onSelect }: Props) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<EvalDatasetCategory>('canonical');
  const [page, setPage] = useState(1);

  const counts = useMemo(() => {
    const next = Object.fromEntries(
      CATEGORY_TAB_ORDER.map((key) => [key, 0]),
    ) as Record<EvalDatasetCategory, number>;
    for (const dataset of datasets) {
      next[datasetCategoryOf(dataset)] += 1;
    }
    return next;
  }, [datasets]);

  const tabs = useMemo(
    () => CATEGORY_TAB_ORDER.filter((key) => counts[key] > 0),
    [counts],
  );
  const activeCategory = tabs.includes(category)
    ? category
    : (tabs[0] ?? 'canonical');

  const groups = useMemo(
    () => groupDatasets(datasets, { query, category: activeCategory }),
    [datasets, query, activeCategory],
  );

  const total = useMemo(
    () => groups.reduce((sum, group) => sum + group.items.length, 0),
    [groups],
  );
  const totalPages = Math.max(1, Math.ceil(total / DATASET_PAGE_SIZE));
  const safePage = Math.min(Math.max(page, 1), totalPages);

  useEffect(() => {
    setPage(1);
  }, [activeCategory, query]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const visibleGroups = useMemo(() => {
    const start = (safePage - 1) * DATASET_PAGE_SIZE;
    const end = start + DATASET_PAGE_SIZE;
    return groups
      .map((group) => ({
        ...group,
        items: group.items.slice(start, end),
      }))
      .filter((group) => group.items.length > 0);
  }, [groups, safePage]);

  const handleTabChange = (next: EvalDatasetCategory) => {
    setCategory(next);
    setQuery('');
    setPage(1);
  };

  return (
    <div className="rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900">
      <div
        role="tablist"
        aria-label="数据集分类"
        className="mb-3 flex flex-wrap gap-1 border-b border-gray-100 dark:border-white/10"
      >
        {tabs.map((key) => {
          const active = key === activeCategory;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={active}
              className={
                active
                  ? '-mb-px border-b-2 border-primary-500 px-3 py-2 text-sm font-medium text-primary-600'
                  : '-mb-px border-b-2 border-transparent px-3 py-2 text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
              }
              onClick={() => handleTabChange(key)}
            >
              {DATASET_CATEGORY_LABELS[key]}（{counts[key]}）
            </button>
          );
        })}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input
          aria-label="搜索数据集"
          placeholder="搜索当前分类的名称、用途或负责人"
          className="min-w-[200px] flex-1 rounded-lg border px-3 py-2 text-sm dark:border-white/10 dark:bg-gray-800"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
        />
      </div>

      {total === 0 ? (
        <div className="text-sm text-gray-400">没有符合条件的数据集</div>
      ) : null}

      <div className="space-y-4">
        {visibleGroups.map((group) => (
          <div
            key={group.category}
            data-testid={`dataset-group-${group.category}`}
          >
            <div className="space-y-1">
              {group.items.map((dataset) => {
                const datasetCategory = datasetCategoryOf(dataset);
                const governance = dataset.governance;
                const frozen =
                  governance?.frozen === true ||
                  governance?.status === 'frozen' ||
                  dataset.metadata?.frozen === true ||
                  dataset.metadata?.status === 'frozen';
                const system =
                  governance?.system === true ||
                  governance?.category === 'system' ||
                  dataset.metadata?.system === true ||
                  dataset.name.toLowerCase().startsWith('e2e:');
                const active = selectedId === dataset.id;
                return (
                  <button
                    key={dataset.id}
                    type="button"
                    aria-pressed={active}
                    className={
                      active
                        ? 'block w-full rounded-lg border border-primary-500 p-2 text-left text-sm'
                        : 'block w-full rounded-lg border p-2 text-left text-sm hover:border-primary-400 dark:border-white/10'
                    }
                    onClick={() => onSelect(dataset.id)}
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{dataset.name}</span>
                      <span className="rounded border px-1.5 py-0.5 text-[11px] text-gray-500 dark:border-white/10">
                        {DATASET_CATEGORY_LABELS[datasetCategory]}
                      </span>
                      {frozen ? (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
                          冻结 · 只读
                        </span>
                      ) : null}
                      {system ? (
                        <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-600 dark:bg-white/10 dark:text-gray-300">
                          系统生成
                        </span>
                      ) : null}
                      {dataset.activeVersion?.version ? (
                        <span className="text-[11px] text-gray-500">
                          v{dataset.activeVersion.version}
                        </span>
                      ) : dataset.activeVersionId ? (
                        <span className="text-[11px] text-gray-500">
                          已发布
                        </span>
                      ) : (
                        <span className="text-[11px] text-gray-400">
                          未发布
                        </span>
                      )}
                      {dataset.hasUnpublishedChanges ? (
                        <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[11px] text-blue-700 dark:bg-blue-500/10 dark:text-blue-200">
                          {dataset.unpublishedCount
                            ? `草稿未发布 ${dataset.unpublishedCount} 条`
                            : '草稿未发布'}
                        </span>
                      ) : null}
                    </span>
                    <span className="mt-1 flex flex-wrap gap-3 text-xs text-gray-500">
                      <span>用例 {dataset._count?.cases ?? 0}</span>
                      <span>运行 {dataset._count?.runs ?? 0}</span>
                      {governance?.purpose || dataset.metadata?.purpose ? (
                        <span>
                          用途：
                          {governance?.purpose ??
                            String(dataset.metadata?.purpose)}
                        </span>
                      ) : null}
                      {governance?.owner || dataset.metadata?.owner ? (
                        <span>
                          负责人：
                          {governance?.owner ?? String(dataset.metadata?.owner)}
                        </span>
                      ) : null}
                      <span>更新 {formatUpdatedAt(dataset.updatedAt)}</span>
                    </span>
                    {dataset.description ? (
                      <span className="mt-1 block text-xs text-gray-400">
                        {dataset.description}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {total > 0 ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3 text-xs text-gray-500 dark:border-white/10">
          <span>
            第 {safePage} / {totalPages} 页 · 共 {total} 个
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="数据集上一页"
              disabled={safePage <= 1}
              className="rounded-lg border px-2.5 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10"
              onClick={() => setPage(Math.max(1, safePage - 1))}
            >
              上一页
            </button>
            <button
              type="button"
              aria-label="数据集下一页"
              disabled={safePage >= totalPages}
              className="rounded-lg border px-2.5 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10"
              onClick={() => setPage(Math.min(totalPages, safePage + 1))}
            >
              下一页
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
