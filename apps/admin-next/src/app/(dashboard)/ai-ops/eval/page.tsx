'use client';

import { Suspense } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/scaffold/PageHeader';
import { FlowStepBar } from '@/components/ai-ops/flow-step-bar';
import { EvalPanel } from '@/components/ai-ops/eval-panel';

export default function AiOpsEvalPage() {
  return (
    <div className="space-y-5 p-4">
      <PageHeader
        title="回归测试"
        action={
          <Link
            href="/ai-ops/eval/config"
            className="rounded-lg border px-3 py-1.5 text-sm hover:bg-gray-50 dark:border-white/10 dark:hover:bg-white/5"
          >
            评测配置
          </Link>
        }
      />
      <FlowStepBar path="/ai-ops/eval" />
      <Suspense
        fallback={
          <div className="py-8 text-center text-sm text-gray-400">
            Loading...
          </div>
        }
      >
        <EvalPanel />
      </Suspense>
    </div>
  );
}
