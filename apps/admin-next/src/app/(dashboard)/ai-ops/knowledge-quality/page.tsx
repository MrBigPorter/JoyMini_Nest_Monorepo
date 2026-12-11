'use client';

import { Suspense } from 'react';
import { PageHeader } from '@/components/scaffold/PageHeader';
import { FlowStepBar } from '@/components/ai-ops/flow-step-bar';
import { RagPanel } from '@/components/ai-ops/knowledge-quality-panel';

export default function AiOpsKnowledgeQualityPage() {
  return (
    <div className="space-y-5 p-4">
      <PageHeader title="知识质量" />
      <FlowStepBar path="/ai-ops/knowledge-quality" />
      <Suspense
        fallback={
          <div className="py-8 text-center text-sm text-gray-400">
            Loading...
          </div>
        }
      >
        <RagPanel />
      </Suspense>
    </div>
  );
}
