import { redirect } from 'next/navigation';
import QualityFeedbackView from '@/components/ai-ops/quality-feedback-view';

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * 旧深链兼容：`?tab=eval` / `?tab=knowledge`（含历史 `?tab=rag`）重定向到
 * 新入口，其余查询参数原样保留；`?tab=feedback` 留在当前页。
 */
export default async function AiQualityPage({
  searchParams,
}: {
  searchParams?: Promise<SearchParams>;
}) {
  const params = (await searchParams) ?? {};
  const tab = first(params.tab);

  if (tab === 'eval' || tab === 'knowledge' || tab === 'rag') {
    const target =
      tab === 'eval' ? '/ai-ops/eval' : '/ai-ops/knowledge-quality';
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (key === 'tab' || value === undefined) continue;
      for (const item of Array.isArray(value) ? value : [value]) {
        next.append(key, item);
      }
    }
    const query = next.toString();
    redirect(query ? `${target}?${query}` : target);
  }

  return <QualityFeedbackView />;
}
