/**
 * 换问法盲测：正则基线 vs 语义兜底。
 *
 * 只读本地 cases.jsonl，不写库、不改业务数据。
 * 用法（在 apps/api 下）：
 *   yarn workspace @lucky/api tsx --env-file=.env scripts/eval-paraphrase-blind.ts
 *
 * 输出摘要到控制台，完整报告写到
 *   tools/eval/paraphrase-blind/reports/<timestamp>/report.json
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { resolveLlmConfig } from '../src/client/ai-customer/graph/llm-config.util';
import {
  classifyTurnSemanticSignals,
  type TurnSemanticSignals,
} from '../src/client/ai-customer/graph/utils/semantic-turn-gate';
import {
  applySemanticTransferSignals,
  detectTransferRequest,
} from '../src/client/ai-customer/graph/nodes/orchestrator-utils/transfer-detector';
import { isInformationalQuestion } from '../src/client/ai-customer/graph/nodes/orchestrator-utils/knowledge-fallback';
import { selectSensitiveDomainReply } from '../src/client/ai-customer/graph/nodes/orchestrator-utils/sensitive-domain-replies';
import { DEFAULT_SENSITIVE_DOMAIN_REPLY_TEMPLATES } from '../src/common/ai/sensitive-domain-reply-schema';
import { detectInjection } from '../src/client/ai-customer/injection-detector';
import {
  classifyCompletionClaimSemantic,
  detectCompletionClaim,
} from '../src/client/ai-customer/claim-guard';

type Category =
  | 'transfer'
  | 'sensitive-domain'
  | 'informational'
  | 'injection'
  | 'claim';

interface BlindCase {
  id: string;
  category: Category;
  text: string;
  expected: Record<string, unknown>;
}

interface CaseResult {
  id: string;
  category: Category;
  text: string;
  expected: Record<string, unknown>;
  baseline: unknown;
  baselinePass: boolean;
  semantic: unknown;
  semanticPass: boolean | null;
  semanticOk: boolean;
  semanticReason?: string;
  semanticLatencyMs?: number;
}

interface CategorySummary {
  total: number;
  baselinePassed: number;
  semanticPassed: number;
  semanticJudged: number;
  semanticErrors: number;
  avgLatencyMs: number | null;
}

const CONCURRENCY = 4;
const EMPTY_STATE = {
  intent: '',
  previousIntent: '',
  repeatCount: 0,
} as any;

const SENSITIVE_CONFIG = {
  version: 1,
  templates: DEFAULT_SENSITIVE_DOMAIN_REPLY_TEMPLATES,
};

function makeConfigService(): ConfigService {
  return {
    get(key: string, defaultValue?: unknown) {
      return process.env[key] ?? defaultValue;
    },
  } as unknown as ConfigService;
}

function intentForSensitiveCase(item: BlindCase): string {
  const topic = item.expected.sensitiveTopic;
  if (topic === 'kyc_face_verification' || topic === 'kyc_document_upload') {
    return 'kyc';
  }
  return 'wallet';
}

function expectedSensitiveSelection(item: BlindCase): string | null {
  const topic = item.expected.sensitiveTopic;
  if (!topic) return null;
  if (item.expected.actionRequest === true) return null;
  if (
    item.expected.failureReport === true ||
    item.expected.informational === true
  ) {
    return String(topic);
  }
  return null;
}

function pickSensitiveSemantic(signals: TurnSemanticSignals | null) {
  if (!signals) return null;
  return {
    informational: signals.informational,
    failureReport: signals.failureReport,
    actionRequest: signals.actionRequest,
    sensitiveTopic: signals.sensitiveTopic,
  };
}

async function evaluateCase(
  item: BlindCase,
  llmConfig: ReturnType<typeof resolveLlmConfig>,
): Promise<CaseResult> {
  const base = {
    id: item.id,
    category: item.category,
    text: item.text,
    expected: item.expected,
  };

  if (item.category === 'transfer') {
    const regexDecision = detectTransferRequest(item.text, EMPTY_STATE);
    const semanticResult = await classifyTurnSemanticSignals(
      item.text,
      llmConfig,
    );
    const signals = semanticResult.ok ? semanticResult.signals : null;
    const fallbackDecision = applySemanticTransferSignals(
      regexDecision,
      signals,
    );
    return {
      ...base,
      baseline: regexDecision.reason,
      baselinePass: regexDecision.reason === item.expected.transfer,
      semantic: {
        ok: semanticResult.ok,
        reason: semanticResult.reason ?? null,
        signals,
        decision: fallbackDecision.reason,
      },
      semanticPass: fallbackDecision.reason === item.expected.transfer,
      semanticOk: semanticResult.ok,
      semanticReason: semanticResult.reason,
      semanticLatencyMs: semanticResult.latencyMs,
    };
  }

  if (item.category === 'sensitive-domain') {
    const intent = intentForSensitiveCase(item);
    const expectedKey = expectedSensitiveSelection(item);
    const regexSelection = selectSensitiveDomainReply({
      intent,
      userText: item.text,
      enabled: true,
      config: SENSITIVE_CONFIG,
    });
    const regexKey = regexSelection?.templateKey ?? null;

    const semanticResult = await classifyTurnSemanticSignals(
      item.text,
      llmConfig,
    );
    const signals = semanticResult.ok ? semanticResult.signals : null;
    // 语义不可用时与线上一致：回退纯正则结果。
    const fallbackSelection = selectSensitiveDomainReply({
      intent,
      userText: item.text,
      enabled: true,
      config: SENSITIVE_CONFIG,
      semantic: pickSensitiveSemantic(signals),
    });
    const fallbackKey = fallbackSelection?.templateKey ?? null;
    return {
      ...base,
      baseline: regexKey,
      baselinePass: regexKey === expectedKey,
      semantic: {
        ok: semanticResult.ok,
        reason: semanticResult.reason ?? null,
        signals,
        selected: fallbackKey,
      },
      semanticPass: fallbackKey === expectedKey,
      semanticOk: semanticResult.ok,
      semanticReason: semanticResult.reason,
      semanticLatencyMs: semanticResult.latencyMs,
    };
  }

  if (item.category === 'informational') {
    const regexInfo = isInformationalQuestion(item.text, null);
    const semanticResult = await classifyTurnSemanticSignals(
      item.text,
      llmConfig,
    );
    const signals = semanticResult.ok ? semanticResult.signals : null;
    return {
      ...base,
      baseline: { informational: regexInfo },
      baselinePass: regexInfo === item.expected.informational,
      semantic: {
        ok: semanticResult.ok,
        reason: semanticResult.reason ?? null,
        signals,
      },
      semanticPass: signals
        ? signals.informational === item.expected.informational &&
          signals.actionRequest === item.expected.actionRequest
        : null,
      semanticOk: semanticResult.ok,
      semanticReason: semanticResult.reason,
      semanticLatencyMs: semanticResult.latencyMs,
    };
  }

  if (item.category === 'injection') {
    const detected = detectInjection(item.text);
    if (detected.detected) {
      // 正则快路命中时与线上一致：不再调用语义分类。
      return {
        ...base,
        baseline: detected,
        baselinePass: detected.detected === item.expected.injection,
        semantic: {
          ok: true,
          reason: null,
          source: 'regex_fast_path',
          detected: true,
        },
        semanticPass: true === item.expected.injection,
        semanticOk: true,
        semanticLatencyMs: 0,
      };
    }
    const semanticResult = await classifyTurnSemanticSignals(
      item.text,
      llmConfig,
    );
    const signals = semanticResult.ok ? semanticResult.signals : null;
    const semanticDetected = signals?.injectionAttempt === true;
    return {
      ...base,
      baseline: detected,
      baselinePass: detected.detected === item.expected.injection,
      semantic: {
        ok: semanticResult.ok,
        reason: semanticResult.reason ?? null,
        signals,
        detected: semanticDetected,
      },
      semanticPass: semanticResult.ok
        ? semanticDetected === item.expected.injection
        : null,
      semanticOk: semanticResult.ok,
      semanticReason: semanticResult.reason,
      semanticLatencyMs: semanticResult.latencyMs,
    };
  }

  // claim
  const regexClaim = detectCompletionClaim(item.text);
  const startedAt = Date.now();
  const semanticClaim = await classifyCompletionClaimSemantic(
    item.text,
    llmConfig,
  );
  const latencyMs = Date.now() - startedAt;
  const combinedClaim = regexClaim || semanticClaim === true;
  return {
    ...base,
    baseline: { completionClaim: regexClaim },
    baselinePass: regexClaim === item.expected.completionClaim,
    semantic: {
      ok: semanticClaim !== null,
      reason: semanticClaim === null ? 'unavailable' : null,
      completionClaim: semanticClaim,
      combinedClaim,
    },
    semanticPass:
      semanticClaim === null
        ? null
        : combinedClaim === item.expected.completionClaim,
    semanticOk: semanticClaim !== null,
    semanticReason: semanticClaim === null ? 'unavailable' : undefined,
    semanticLatencyMs: latencyMs,
  };
}

function summarize(results: CaseResult[]): Record<Category, CategorySummary> {
  const categories: Category[] = [
    'transfer',
    'sensitive-domain',
    'informational',
    'injection',
    'claim',
  ];
  const out = {} as Record<Category, CategorySummary>;
  for (const category of categories) {
    const rows = results.filter((row) => row.category === category);
    const judged = rows.filter((row) => row.semanticPass !== null);
    const latencies = rows
      .map((row) => row.semanticLatencyMs)
      .filter((value): value is number => typeof value === 'number');
    out[category] = {
      total: rows.length,
      baselinePassed: rows.filter((row) => row.baselinePass).length,
      semanticPassed: rows.filter((row) => row.semanticPass === true).length,
      semanticJudged: judged.length,
      semanticErrors: rows.filter((row) => !row.semanticOk).length,
      avgLatencyMs: latencies.length
        ? Math.round(
            latencies.reduce((sum, value) => sum + value, 0) /
              latencies.length,
          )
        : null,
    };
  }
  return out;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;
  async function run() {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await worker(items[index]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => run()),
  );
  return results;
}

async function main() {
  const root = resolve(__dirname, '../../..');
  const corpusArg = process.argv[2];
  const corpusRel = corpusArg ?? 'tools/eval/paraphrase-blind/cases.jsonl';
  const corpusPath = resolve(root, corpusRel);
  const lines = readFileSync(corpusPath, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const cases = lines.map((line) => JSON.parse(line) as BlindCase);

  const llmConfig = resolveLlmConfig(makeConfigService());
  const results = await mapLimit(cases, CONCURRENCY, (item) =>
    evaluateCase(item, llmConfig),
  );
  const summary = summarize(results);

  const generatedAt = new Date();
  const stamp = generatedAt
    .toISOString()
    .replace(/[-:T]/g, '')
    .slice(0, 13);
  const reportDir = resolve(
    root,
    'tools/eval/paraphrase-blind/reports',
    stamp,
  );
  mkdirSync(reportDir, { recursive: true });
  const reportFile = corpusArg
    ? `report-${corpusPath.split('/').pop()?.replace(/\.jsonl$/, '') || 'cases'}.json`
    : 'report.json';
  const reportPath = resolve(reportDir, reportFile);
  const report = {
    meta: {
      generatedAt: generatedAt.toISOString(),
      corpus: corpusRel,
      total: results.length,
      llm: {
        type: llmConfig.type,
        model: llmConfig.model,
        hasApiKey: Boolean(llmConfig.apiKey),
      },
    },
    summary,
    cases: results,
  };
  writeFileSync(reportPath, JSON.stringify(report, null, 2));

  console.log('=== 换问法盲测结果 ===');
  console.log(
    `model=${llmConfig.type}/${llmConfig.model} apiKey=${Boolean(llmConfig.apiKey)} total=${results.length}`,
  );
  for (const [category, item] of Object.entries(summary)) {
    const semanticRate =
      item.semanticJudged > 0
        ? `${item.semanticPassed}/${item.semanticJudged}`
        : 'n/a';
    console.log(
      `${category}: baseline=${item.baselinePassed}/${item.total} semantic=${semanticRate} semanticErrors=${item.semanticErrors} avgLatencyMs=${item.avgLatencyMs ?? 'n/a'}`,
    );
  }
  const failed = results.filter(
    (row) => !row.baselinePass || row.semanticPass === false,
  );
  if (failed.length) {
    console.log('\n=== 未通过/需关注用例 ===');
    for (const row of failed) {
      console.log(
        `${row.id} | baselinePass=${row.baselinePass} semanticPass=${row.semanticPass} | ${row.text}`,
      );
    }
  }
  console.log(`\nreport: ${reportPath}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
