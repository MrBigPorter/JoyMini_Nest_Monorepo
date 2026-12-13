'use client';

import React from 'react';

interface QualityBadgeProps {
  score: number | null | undefined;
  /**
   * 是否采集到解析质量明细（parseChecks）。
   * 未采集时不显示任何分数，避免把「没检查」误读成「质量差」。
   * 缺省时退化为按 score 是否存在判断，兼容只传分数的旧调用点。
   */
  hasChecks?: boolean;
}

/**
 * QualityBadge — 解析质量评分徽章
 *
 * 分数来自四项解析检查（截断 / 保留率 / 编码 / 空正文），
 * 范围 0-100，不是检索有效性。有效性尚无指标，不能在这里伪造。
 *
 * 90-100    🟢 绿色   Excellent
 * 70-89     🟡 琥珀色  Good
 * 50-69     🟠 橙色   Fair
 * 0-49      🔴 红色   Suspicious
 * 未采集     ⚪ 灰色   未采集
 */
export function QualityBadge({ score, hasChecks }: QualityBadgeProps) {
  const collected = hasChecks ?? (score !== null && score !== undefined);

  if (!collected || score === null || score === undefined) {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-medium text-gray-400 dark:bg-gray-800"
        title="解析质量未采集：该文档没有四项解析检查明细"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-gray-300" />
        未采集
      </span>
    );
  }

  let colorClass: string;
  let label: string;

  if (score >= 90) {
    colorClass =
      'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400';
    label = `🟢 ${score}`;
  } else if (score >= 70) {
    colorClass =
      'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400';
    label = `🟡 ${score}`;
  } else if (score >= 50) {
    colorClass =
      'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400';
    label = `🟠 ${score}`;
  } else {
    colorClass = 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400';
    label = `🔴 ${score}`;
  }

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${colorClass}`}
      title={`解析质量：${score}/100（四项解析检查通过率）`}
    >
      {label}
    </span>
  );
}
