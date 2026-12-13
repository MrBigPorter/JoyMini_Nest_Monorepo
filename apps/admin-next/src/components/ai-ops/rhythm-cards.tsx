'use client';

import Link from 'next/link';

export interface RhythmStep {
  label: string;
  href: string;
}

export interface RhythmDef {
  key: 'daily' | 'release' | 'knowledge';
  title: string;
  when: string;
  steps: RhythmStep[];
}

/**
 * 三条运营节奏的唯一定义：首页节奏卡与页内步骤条都从这里取文案与顺序。
 * 顺序与导航五分区一致，改流程只改这里。
 */
export const RHYTHMS: RhythmDef[] = [
  {
    key: 'daily',
    title: '每天：值班看异常',
    when: '每天 15 分钟，或收到答错投诉时',
    steps: [
      { label: '分诊答错反馈', href: '/ai-ops/quality' },
      { label: '接住转人工', href: '/ai-ops/support' },
      { label: '看运营指标', href: '/ai-ops/insights' },
    ],
  },
  {
    key: 'release',
    title: '每次发版：跑分与放行',
    when: '改代码、改提示词、换模型、文档大改后',
    steps: [
      { label: '跑固定题集', href: '/ai-ops/eval' },
      { label: '测知识检索', href: '/ai-ops/knowledge-quality' },
      { label: '人工标注校准', href: '/ai-ops/annotations' },
      { label: '看趋势与门禁', href: '/ai-ops/reports' },
    ],
  },
  {
    key: 'knowledge',
    title: '知识维护：文档进库',
    when: '上传新文档或业务规则变更后',
    steps: [
      { label: '维护知识文档', href: '/knowledge' },
      { label: '审核知识候选', href: '/knowledge/candidates' },
      { label: '测检索能否问到', href: '/ai-ops/knowledge-quality' },
    ],
  },
];

/** 页内步骤条：只给三条主路径上的页面用。 */
export interface FlowStep {
  path: string;
  label: string;
  rhythmKey: RhythmDef['key'];
  index: number;
  total: number;
  prev?: RhythmStep;
  next?: RhythmStep;
}

export const FLOW_STEPS: FlowStep[] = RHYTHMS.flatMap((rhythm) =>
  rhythm.steps.map((step, index) => ({
    path: step.href,
    label: step.label,
    rhythmKey: rhythm.key,
    index: index + 1,
    total: rhythm.steps.length,
    prev: rhythm.steps[index - 1],
    next: rhythm.steps[index + 1],
  })),
);

/** 同一路径在多条节奏里出现时取第一条（知识质量属于发版主路径）。 */
export function flowStepOf(path: string): FlowStep | undefined {
  return FLOW_STEPS.find((step) => step.path === path);
}

export function RhythmCards() {
  return (
    <section data-testid="rhythm-cards" className="grid gap-3 lg:grid-cols-3">
      {RHYTHMS.map((rhythm) => (
        <div
          key={rhythm.key}
          className="rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900"
        >
          <div className="text-sm font-semibold">{rhythm.title}</div>
          <div className="mt-1 text-xs text-gray-500">{rhythm.when}</div>
          <ol className="mt-3 space-y-1.5 text-sm">
            {rhythm.steps.map((step, index) => (
              <li key={step.href} className="flex items-center gap-2">
                <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-gray-100 text-[11px] text-gray-600 dark:bg-white/10 dark:text-gray-300">
                  {index + 1}
                </span>
                <Link className="hover:underline" href={step.href}>
                  {step.label}
                </Link>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </section>
  );
}
