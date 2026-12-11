'use client';

import { Suspense, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { PageHeader } from '@/components/scaffold/PageHeader';
import { FlowStepBar } from '@/components/ai-ops/flow-step-bar';
import { FeedbackPanel } from '@/components/ai-ops/feedback-panel';
import { useAiOpsRole } from '@/lib/ai-ops-permissions';

const DEEP_LINK_PARAMS = ['queue', 'feedbackId', 'failureKind', 'resolution'];

/**
 * 分诊入口：默认落在反馈队列。
 *
 * 质量负责人（SUPER_ADMIN）没有显式深链时默认去评测入口；带 queue /
 * feedbackId 等参数的链接保持原页面，避免从异常卡点进来被弹走。
 */
export default function QualityFeedbackView() {
  const role = useAiOpsRole();
  const router = useRouter();
  const searchParams = useSearchParams();

  useEffect(() => {
    if (role !== 'SUPER_ADMIN') return;
    const hasDeepLink = DEEP_LINK_PARAMS.some((key) => searchParams.has(key));
    if (!hasDeepLink) router.replace('/ai-ops/eval');
  }, [role, router, searchParams]);

  return (
    <div className="space-y-5 p-4">
      <PageHeader title="AI 质量" />
      <FlowStepBar path="/ai-ops/quality" />
      <Suspense
        fallback={
          <div className="py-8 text-center text-sm text-gray-400">
            Loading...
          </div>
        }
      >
        <FeedbackPanel onGoToEval={() => router.push('/ai-ops/eval')} />
      </Suspense>
    </div>
  );
}
