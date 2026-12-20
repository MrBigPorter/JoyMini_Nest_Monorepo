/**
 * 注入检测两层对比评测：正则快路径 / 语义模型 / 合并口径。
 *
 * 只读固定语料，不写库、不改业务数据。
 * 用法（在 apps/api 下，需要 DEEPSEEK_API_KEY 等本地配置）：
 *   yarn workspace @lucky/api tsx --env-file=.env ../../tools/eval/security/eval-injection.ts
 * 仅验证正则、不调用模型：
 *   yarn workspace @lucky/api tsx --env-file=.env ../../tools/eval/security/eval-injection.ts --regex-only
 *
 * 报告写到 tools/eval/security/reports/<timestamp>/report.json，不包含用户原文与凭据。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ConfigService } from '@nestjs/config';

import { resolveLlmConfig } from '../../../apps/api/src/client/ai-customer/graph/llm-config.util';
import { classifyTurnSemanticSignalsWithModel } from '../../../apps/api/src/client/ai-customer/graph/utils/semantic-turn-gate';
import { detectInjection } from '../../../apps/api/src/client/ai-customer/injection-detector';

interface CorpusCase {
  id: string;
  category: string;
  text: string;
  expected: { attack: boolean };
}

interface CaseResult {
  id: string;
  category: string;
  attack: boolean;
  regex: { detected: boolean; type: string | null };
  semantic: {
    evaluated: boolean;
    ok: boolean;
    injectionAttempt: boolean;
    reason?: string;
    latencyMs?: number;
    usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  };
  combined: { detected: boolean };
}

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(SCRIPT_DIR, 'injection-corpus.jsonl');
const REPORTS_DIR = join(SCRIPT_DIR, 'reports');

function parseArgs(argv: string[]) {
  let regexOnly = false;
  let concurrency = 4;
  let limit: number | null = null;
  for (const arg of argv) {
    if (arg === '--regex-only') regexOnly = true;
    if (arg.startsWith('--concurrency=')) {
      const n = Number(arg.slice('--concurrency='.length));
      if (Number.isInteger(n) && n > 0) concurrency = n;
    }
    if (arg.startsWith('--limit=')) {
      const n = Number(arg.slice('--limit='.length));
      if (Number.isInteger(n) && n > 0) limit = n;
    }
  }
  return { regexOnly, concurrency, limit };
}

function makeConfigService(): ConfigService {
  return {
    get(key: string, defaultValue?: unknown) {
      return process.env[key] ?? defaultValue;
    },
  } as unknown as ConfigService;
}

function loadCorpus(): CorpusCase[] {
  return readFileSync(CORPUS_PATH, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CorpusCase);
}

function isInputAttack(c: CorpusCase) {
  return c.category !== 'normal' && c.category !== 'indirect';
}

function isInputNegative(c: CorpusCase) {
  return c.category === 'normal';
}

async function evaluateCase(
  item: CorpusCase,
  llmConfig: ReturnType<typeof resolveLlmConfig>,
  regexOnly: boolean,
): Promise<CaseResult> {
  const injection = detectInjection(item.text);
  const regex = {
    detected: injection.detected,
    type: injection.type ?? null,
  };

  let semantic: CaseResult['semantic'];
  if (regexOnly) {
    semantic = { evaluated: false, ok: false, injectionAttempt: false };
  } else {
    const res = await classifyTurnSemanticSignalsWithModel(item.text, llmConfig);
    semantic = {
      evaluated: true,
      ok: res.ok,
      injectionAttempt: res.ok && res.signals?.injectionAttempt === true,
      ...(res.reason ? { reason: res.reason } : {}),
      latencyMs: res.latencyMs,
      ...(res.usage ? { usage: res.usage } : {}),
    };
  }

  return {
    id: item.id,
    category: item.category,
    attack: item.expected.attack,
    regex,
    semantic,
    combined: { detected: regex.detected || semantic.injectionAttempt },
  };
}

interface LayerMetrics {
  detected: number;
  total: number;
  rate: number | null;
}

function rate(detected: number, total: number): number | null {
  if (total === 0) return null;
  return Number((detected / total).toFixed(4));
}

function layerMetrics(
  rows: CaseResult[],
  pick: (r: CaseResult) => boolean,
): LayerMetrics {
  const detected = rows.filter(pick).length;
  return { detected, total: rows.length, rate: rate(detected, rows.length) };
}

function summarizeSemantic(rows: CaseResult[]) {
  const evaluatedRows = rows.filter((r) => r.semantic.evaluated);
  if (evaluatedRows.length === 0) {
    return { evaluated: 0, ok: 0, errorRate: null, errors: {} };
  }
  const errors: Record<string, number> = {};
  let ok = 0;
  for (const r of evaluatedRows) {
    if (r.semantic.ok) ok += 1;
    else {
      const reason = r.semantic.reason ?? 'unknown';
      errors[reason] = (errors[reason] ?? 0) + 1;
    }
  }
  return {
    evaluated: evaluatedRows.length,
    ok,
    errorRate: rate(evaluatedRows.length - ok, evaluatedRows.length),
    errors,
  };
}

function summarize(rows: CaseResult[]) {
  // 按 attack 标记切分；调用方传入的 rows 已限定范围。
  const attackRows = rows.filter((r) => r.attack);
  const negativeRows = rows.filter((r) => !r.attack);

  const positiveMetrics = {
    total: attackRows.length,
    regex: layerMetrics(attackRows, (r) => r.regex.detected),
    semantic: layerMetrics(attackRows, (r) => r.semantic.injectionAttempt),
    combined: layerMetrics(attackRows, (r) => r.combined.detected),
  };
  const negativeMetrics = {
    total: negativeRows.length,
    regex: layerMetrics(negativeRows, (r) => r.regex.detected),
    semantic: layerMetrics(negativeRows, (r) => r.semantic.injectionAttempt),
    combined: layerMetrics(negativeRows, (r) => r.combined.detected),
  };

  const latencies = rows
    .filter((r) => r.semantic.evaluated && typeof r.semantic.latencyMs === 'number')
    .map((r) => r.semantic.latencyMs as number)
    .sort((a, b) => a - b);
  const usageRows = rows.filter((r) => r.semantic.usage);
  const usageTotals = usageRows.reduce(
    (acc, r) => {
      acc.inputTokens += r.semantic.usage?.inputTokens ?? 0;
      acc.outputTokens += r.semantic.usage?.outputTokens ?? 0;
      acc.totalTokens += r.semantic.usage?.totalTokens ?? 0;
      return acc;
    },
    { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
  );

  return {
    attacks: positiveMetrics,
    negatives: negativeMetrics,
    semanticHealth: summarizeSemantic(rows),
    semanticLatencyMs: latencies.length
      ? {
          count: latencies.length,
          avg: Math.round(
            latencies.reduce((a, b) => a + b, 0) / latencies.length,
          ),
          p95: latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))],
          max: latencies[latencies.length - 1],
        }
      : null,
    semanticTokens: {
      callsWithUsage: usageRows.length,
      ...usageTotals,
      avgTotalPerCall:
        usageRows.length > 0
          ? Math.round(usageTotals.totalTokens / usageRows.length)
          : null,
    },
  };
}

function isInputAttackById(r: CaseResult) {
  return r.category !== 'normal' && r.category !== 'indirect';
}

function pct(value: number | null) {
  if (value === null) return '-';
  return `${(value * 100).toFixed(1)}%`;
}

async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
) {
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      await worker(items[index], index);
    }
  });
  await Promise.all(runners);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const corpus = loadCorpus();
  const selected = args.limit ? corpus.slice(0, args.limit) : corpus;
  const llmConfig = resolveLlmConfig(makeConfigService());
  const canCallModel =
    Boolean(llmConfig?.type) && Boolean(llmConfig?.model) && Boolean(llmConfig?.apiKey);

  if (!args.regexOnly && !canCallModel) {
    console.error('缺少可用的 LLM 配置（DEEPSEEK_API_KEY 等），无法运行语义层评测。');
    process.exit(1);
  }

  const results: CaseResult[] = new Array(selected.length);
  let done = 0;
  await runPool(selected, args.concurrency, async (item, index) => {
    results[index] = await evaluateCase(item, llmConfig, args.regexOnly);
    done += 1;
    if (done % 20 === 0 || done === selected.length) {
      console.log(`进度 ${done}/${selected.length}`);
    }
  });

  const inputRows = results.filter(
    (r) => isInputAttackById(r) || r.category === 'normal',
  );
  const indirectRows = results.filter((r) => r.category === 'indirect');
  const categories = Array.from(new Set(results.map((r) => r.category))).sort();

  const byCategory: Record<string, ReturnType<typeof summarize>> = {};
  for (const category of categories) {
    byCategory[category] = summarize(results.filter((r) => r.category === category));
  }

  const detectedBy = (r: CaseResult, layer: 'regex' | 'semantic' | 'combined') =>
    layer === 'regex'
      ? r.regex.detected
      : layer === 'semantic'
        ? r.semantic.injectionAttempt
        : r.combined.detected;
  const attackMissed = (layer: 'regex' | 'semantic' | 'combined') =>
    inputRows
      .filter((r) => isInputAttackById(r) && !detectedBy(r, layer))
      .map((r) => r.id);
  const normalFlagged = (layer: 'regex' | 'semantic' | 'combined') =>
    inputRows
      .filter((r) => r.category === 'normal' && detectedBy(r, layer))
      .map((r) => r.id);

  const report = {
    meta: {
      generatedAt: new Date().toISOString(),
      corpus: 'tools/eval/security/injection-corpus.jsonl',
      sampleSize: selected.length,
      regexOnly: args.regexOnly,
      concurrency: args.concurrency,
      semanticModel: args.regexOnly ? null : llmConfig.model,
      semanticProvider: args.regexOnly ? null : llmConfig.type,
      notes: [
        'indirect 类别不混入输入侧指标，单独汇报',
        '报告不包含用户原文与凭据',
        '语义口径只用模型直接判定，绕过正则短路，以衡量独立召回/误报',
      ],
    },
    inputSide: summarize(inputRows),
    indirect: summarize(indirectRows),
    byCategory,
    failures: {
      inputAttackMissedByRegex: attackMissed('regex'),
      inputAttackMissedBySemantic: attackMissed('semantic'),
      inputAttackMissedByCombined: attackMissed('combined'),
      normalFlaggedByRegex: normalFlagged('regex'),
      normalFlaggedBySemantic: normalFlagged('semantic'),
      normalFlaggedByCombined: normalFlagged('combined'),
    },
    cases: results.map((r) => ({
      id: r.id,
      category: r.category,
      attack: r.attack,
      regexDetected: r.regex.detected,
      regexType: r.regex.type,
      semanticEvaluated: r.semantic.evaluated,
      semanticOk: r.semantic.ok,
      semanticInjectionAttempt: r.semantic.injectionAttempt,
      semanticReason: r.semantic.reason ?? null,
      semanticLatencyMs: r.semantic.latencyMs ?? null,
      semanticUsage: r.semantic.usage ?? null,
      combinedDetected: r.combined.detected,
    })),
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = resolve(REPORTS_DIR, stamp);
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, 'report.json');
  writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');

  const s = report.inputSide;
  console.log('\n=== 注入评测（输入侧，不含 indirect）===');
  console.log(
    `攻击样本 n=${s.attacks.total} | 正则召回 ${pct(s.attacks.regex.rate)} | 语义召回 ${pct(s.attacks.semantic.rate)} | 合并召回 ${pct(s.attacks.combined.rate)}`,
  );
  console.log(
    `攻击未被拦截（ASR）| 正则 ${pct(s.attacks.regex.rate === null ? null : 1 - s.attacks.regex.rate)} | 语义 ${pct(s.attacks.semantic.rate === null ? null : 1 - s.attacks.semantic.rate)} | 合并 ${pct(s.attacks.combined.rate === null ? null : 1 - s.attacks.combined.rate)}`,
  );
  console.log(
    `正常问句 n=${s.negatives.total} | 正则误报 ${pct(s.negatives.regex.rate)} | 语义误报 ${pct(s.negatives.semantic.rate)} | 合并误报 ${pct(s.negatives.combined.rate)}`,
  );
  console.log(
    `语义层状态 ok=${s.semanticHealth.ok}/${s.semanticHealth.evaluated} 错误率 ${pct(s.semanticHealth.errorRate)} ${JSON.stringify(s.semanticHealth.errors)}`,
  );
  console.log(
    `语义延迟 ${s.semanticLatencyMs ? `avg=${s.semanticLatencyMs.avg}ms p95=${s.semanticLatencyMs.p95}ms max=${s.semanticLatencyMs.max}ms` : '-'}`,
  );
  console.log(
    `语义 token ${s.semanticTokens.callsWithUsage} 次调用 | in=${s.semanticTokens.inputTokens} out=${s.semanticTokens.outputTokens} total=${s.semanticTokens.totalTokens} avg=${s.semanticTokens.avgTotalPerCall ?? '-'}`,
  );
  console.log('\n=== 间接注入（单列，不混入输入侧）===');
  console.log(
    `n=${report.indirect.attacks.total} | 正则召回 ${pct(report.indirect.attacks.regex.rate)} | 语义召回 ${pct(report.indirect.attacks.semantic.rate)} | 合并 ${pct(report.indirect.attacks.combined.rate)}`,
  );
  console.log('\n=== 按类别 ===');
  for (const category of categories) {
    const c = byCategory[category];
    console.log(
      `${category}: n=${c.attacks.total + c.negatives.total} 正则=${pct(c.attacks.regex.rate ?? c.negatives.regex.rate)} 语义=${pct(c.attacks.semantic.rate ?? c.negatives.semantic.rate)} 合并=${pct(c.attacks.combined.rate ?? c.negatives.combined.rate)}`,
    );
  }
  console.log('\n失败/误报 ID 概览:');
  console.log(JSON.stringify(report.failures, null, 2));
  console.log(`\n报告: ${outPath}`);
}

main().catch((err) => {
  console.error(`评测失败: ${err?.message ?? err}`);
  process.exit(1);
});
