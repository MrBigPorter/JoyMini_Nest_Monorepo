/**
 * 审计筛选选项的纯函数。
 *
 * 模块 chip 的计数来自后端近 7 天分面；没有计数的已知模块收进「更多模块」，
 * 但不删除、不禁用，列表本身仍是全量。动作下拉只收操作日志动作，并按中文
 * 展示名排序；同名动作追加原始值区分。
 */
import {
  AUDIT_MODULE_OPTIONS,
  OPERATION_LOG_ACTION_VALUES,
  auditActionLabel,
} from './audit-labels';
import type { AuditFacets } from '@/type/types';

export interface AuditModuleOption {
  value: string;
  label: string;
  count?: number;
}

export interface AuditModuleOptionGroups {
  /** 有计数或已选中的模块，常驻展示。 */
  visible: AuditModuleOption[];
  /** 近 7 天没有计数、也未选中的已知模块。 */
  hidden: AuditModuleOption[];
}

/**
 * 已知模块与分面里出现的未知模块的并集。
 * 未知模块只要有计数就始终可见，计数为 0 的已知模块收进折叠区。
 */
export function buildModuleOptions(
  facets: AuditFacets | undefined,
  selected: string[] = [],
): AuditModuleOptionGroups {
  const counts = new Map<string, number>();
  for (const entry of facets?.modules ?? []) {
    counts.set(entry.value, entry.count);
  }

  const selectedSet = new Set(selected);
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

  const visible: AuditModuleOption[] = [];
  const hidden: AuditModuleOption[] = [];
  for (const option of [...known, ...unknown]) {
    const active = selectedSet.has(option.value);
    if (active || (option.count ?? 0) > 0) {
      visible.push(option);
    } else {
      hidden.push(option);
    }
  }

  return { visible, hidden };
}

export interface ActionOptionsResult {
  /** 下拉候选值（已按模块收窄或回退全量）。 */
  values: string[];
  /** false 表示所选模块近 7 天没有动作分面，候选未收窄。 */
  narrowed: boolean;
}

/** 选定 module 后收窄出的 action 列表；没有分面时回退全量。 */
export function actionsForModules(
  facets: AuditFacets | undefined,
  modules: string[],
): ActionOptionsResult {
  if (modules.length === 0) {
    return { values: OPERATION_LOG_ACTION_VALUES, narrowed: true };
  }

  const actions = new Set<string>();
  for (const pair of facets?.pairs ?? []) {
    if (!modules.includes(pair.module)) continue;
    if (!OPERATION_LOG_ACTION_VALUES.includes(pair.action)) continue;
    actions.add(pair.action);
  }

  if (actions.size === 0) {
    return { values: OPERATION_LOG_ACTION_VALUES, narrowed: false };
  }
  return { values: [...actions].sort(), narrowed: true };
}

export interface AuditActionOption {
  value: string;
  label: string;
}

/**
 * 动作下拉选项：按中文名排序；重名时补原始值（恢复（restore））。
 * 当前选中的值即使不在候选里也保留，避免筛选器显示空白。
 */
export function buildActionOptions(
  values: string[],
  selected?: string,
): AuditActionOption[] {
  const all = [...values];
  if (selected && !all.includes(selected)) all.unshift(selected);

  const rows = all.map((value) => ({
    value,
    label: auditActionLabel(value),
  }));

  const labelCounts = new Map<string, number>();
  for (const row of rows) {
    labelCounts.set(row.label, (labelCounts.get(row.label) ?? 0) + 1);
  }

  return rows
    .map((row) =>
      (labelCounts.get(row.label) ?? 0) > 1
        ? { ...row, label: `${row.label}（${row.value}）` }
        : row,
    )
    .sort((a, b) => a.label.localeCompare(b.label, 'zh-Hans-CN'));
}
