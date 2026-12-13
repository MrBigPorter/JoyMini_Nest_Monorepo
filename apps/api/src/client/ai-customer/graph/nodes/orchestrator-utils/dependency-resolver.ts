import { DEPENDENCY_MAP } from '@api/client/ai-customer/graph/config/orchestrator.config';

/**
 * resolveExecutionOrder — 依赖解析排序
 *
 * 规则语义（与 DEPENDENCY_MAP 一致）：key 是前置 Agent，values 依赖 key，
 * 必须先执行 key，再执行 values。
 *
 * 实现：稳定拓扑排序（Kahn）。
 * - 同时出现多个前置时，每个前置的边都会被加入，不再只处理第一条命中的规则；
 * - 同层候选按原始 order 排序，保证「无依赖关系的标签按评分排序」不被打破；
 * - 配置出现环时退回原始顺序，并保证不丢标签（配置错误不应吞掉 Agent）。
 */
export function resolveExecutionOrder(labels: string[]): string[] {
  // 同一 label 只执行一次；保留首次出现的位置作为稳定排序依据。
  const uniqueLabels = Array.from(new Set(labels));
  const originalIndex = new Map(uniqueLabels.map((label, i) => [label, i]));

  const adjacency = new Map<string, Set<string>>();
  const indegree = new Map<string, number>();
  for (const label of uniqueLabels) {
    adjacency.set(label, new Set());
    indegree.set(label, 0);
  }

  // 把 DEPENDENCY_MAP 里所有「两端都出现在本次 labels 中」的规则都加成边。
  for (const [prerequisite, dependents] of Object.entries(DEPENDENCY_MAP)) {
    if (!originalIndex.has(prerequisite)) continue;
    for (const dependent of dependents) {
      if (!originalIndex.has(dependent) || dependent === prerequisite) continue;
      const edges = adjacency.get(prerequisite)!;
      if (edges.has(dependent)) continue; // 去重，避免入度被加两次
      edges.add(dependent);
      indegree.set(dependent, (indegree.get(dependent) ?? 0) + 1);
    }
  }

  const ready = uniqueLabels.filter((label) => indegree.get(label) === 0);
  const ordered: string[] = [];

  while (ready.length > 0) {
    // 稳定排序：入度同为 0 时，按原始顺序出队。
    ready.sort((a, b) => originalIndex.get(a)! - originalIndex.get(b)!);
    const next = ready.shift()!;
    ordered.push(next);

    for (const dependent of adjacency.get(next) ?? []) {
      const remaining = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, remaining);
      if (remaining === 0) ready.push(dependent);
    }
  }

  // 有环（配置写错）时退回原始顺序：宁可顺序不理想，也不能丢 Agent。
  return ordered.length === uniqueLabels.length ? ordered : uniqueLabels;
}
