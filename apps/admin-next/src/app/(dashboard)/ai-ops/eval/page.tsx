'use client';

import { Suspense } from 'react';
import { PageHeader } from '@/components/scaffold/PageHeader';
import { FlowStepBar } from '@/components/ai-ops/flow-step-bar';
import { EvalPanel } from '@/components/ai-ops/eval-panel';

export default function AiOpsEvalPage() {
  return (
    <div className="space-y-5 p-4">
      <PageHeader title="回归测试" />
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
