'use client';

import Link from 'next/link';
import { flowStepOf } from '@/components/ai-ops/rhythm-cards';

/**
 * 「第 N/M 步 · 上一步 · 下一步」步骤条。
 *
 * 只在三条节奏的主路径页面出现；路由不在任何节奏里时渲染 null，
 * 避免把故障排查页也套上流程。
 */
export function FlowStepBar({ path }: { path: string }) {
  const step = flowStepOf(path);
  if (!step) return null;

  return (
    <div
      data-testid="flow-step-bar"
      className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-100 bg-gray-50/60 px-3 py-2 text-xs text-gray-600 dark:border-white/10 dark:bg-white/5 dark:text-gray-300"
    >
      <span className="font-medium">
        第 {step.index}/{step.total} 步 · {step.label}
      </span>
      {step.prev ? (
        <Link className="text-blue-600 hover:underline" href={step.prev.href}>
          上一步：{step.prev.label}
        </Link>
      ) : (
        <span className="text-gray-400">这是第一步</span>
      )}
      {step.next ? (
        <Link className="text-blue-600 hover:underline" href={step.next.href}>
          下一步：{step.next.label}
        </Link>
      ) : (
        <span className="text-gray-400">走完这条节奏</span>
      )}
    </div>
  );
}
