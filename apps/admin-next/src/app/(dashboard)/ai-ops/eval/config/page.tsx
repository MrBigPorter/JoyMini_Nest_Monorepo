'use client';

import { Suspense } from 'react';
import { PageHeader } from '@/components/scaffold/PageHeader';
import { EvalConfigPanel } from '@/components/ai-ops/eval-config-panel';

/**
 * 评测配置面：判官版本、规则与指派。
 *
 * 与运行页分开，避免把配置写入口混进回归结果页；
 * VIEWER 可读，ADMIN/SUPER_ADMIN 才渲染写按钮（后端仍做最终校验）。
 */
export default function AiOpsEvalConfigPage() {
  return (
    <div className="space-y-5 p-4">
      <PageHeader title="评测配置" />
      <Suspense
        fallback={
          <div className="py-8 text-center text-sm text-gray-400">
            Loading...
          </div>
        }
      >
        <EvalConfigPanel />
      </Suspense>
    </div>
  );
}
