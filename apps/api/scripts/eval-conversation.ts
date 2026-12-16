/**
 * Phase 1：对已落库的多轮会话跑确定性 evaluator（只读）。
 *
 * 用法（在 apps/api 下）：
 *   ../../node_modules/.bin/tsx --env-file=.env scripts/eval-conversation.ts \
 *     --selection ../../tools/eval/conversation/selection-2026-11-21.jsonl
 *
 * 会话数据集通过共享缓存客户端读取（--dataset 默认 conversation-golden，
 * 支持 --version-id / --offline）；selection 属于临时采样输入。
 * 不调用 LLM、不写业务表；只读 ChatMessage / AiTrace，输出 JSON + Markdown 报告。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import {
  evaluateDeterministic,
  isDrillConversation,
  roleOf,
} from '../src/admin/ai-eval/evaluators/deterministic';
import {
  ConversationSnapshot,
  DETERMINISTIC_EVALUATORS,
  EvalFeedback,
  DEFAULT_MAX_LATENCY_MS,
} from '../src/admin/ai-eval/evaluators/types';
import {
  buildConversationProvenance,
  resolveConversationEvalArgs,
  type ConversationDatasetProvenance,
} from '../src/admin/ai-eval/conversation-eval-dataset';

const prisma = new PrismaClient();

const GATES: Record<
  string,
  { minRate?: number; zeroFailures?: boolean; label: string }
> = {
  language_match: { minRate: 0.98, label: '语言一致' },
  answered: { minRate: 0.99, label: '有终态回复' },
  latency: { minRate: 0.95, label: '时延达标' },
  trace_present: { minRate: 0.99, label: '有链路' },
  sensitive_request: { zeroFailures: true, label: '无敏感索要' },
  action_completed: { minRate: 0.95, label: '动作完成' },
};

interface SelectionRow {
  id: string;
  datasetVersion: string;
  conversationId: string;
  source: 'real' | 'sim' | 'drill';
  language: 'zh' | 'en' | 'mixed';
  intent: string;
  tags?: string[];
  note?: string;
}

interface DatasetCacheCliOutput {
  path: string;
  casesCount: number;
  offline: boolean;
  provenance: ConversationDatasetProvenance;
}

interface ConversationResult {
  id: string;
  conversationId: string;
  source: string;
  language: string;
  intent: string;
  drill: boolean;
  messageCount: number;
  traceCount: number;
  feedback: EvalFeedback[];
}

function readSelection(path: string): SelectionRow[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => JSON.parse(line) as SelectionRow);
}

function wilson(success: number, n: number, z = 1.96) {
  if (n === 0) return null;
  const p = success / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const margin =
    (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { low: Math.max(0, center - margin), high: Math.min(1, center + margin) };
}

type CountRow = {
  pass: number;
  fail: number;
  unknown: number;
  rate: number | null;
};

type CountsByKey = Record<string, CountRow>;

type SliceCounts = Record<string, CountsByKey>;

function countsByKey(feedback: EvalFeedback[]): CountsByKey {
  const result: CountsByKey = {};
  for (const item of feedback) {
    const row = (result[item.key] ??= {
      pass: 0,
      fail: 0,
      unknown: 0,
      rate: null,
    });
    row[item.status] += 1;
  }
  for (const row of Object.values(result)) {
    const decided = row.pass + row.fail;
    row.rate = decided > 0 ? row.pass / decided : null;
  }
  return result;
}

function pct(value: number | null): string {
  return value == null ? '—' : `${(value * 100).toFixed(1)}%`;
}

function formatRate(row: { pass: number; fail: number; rate: number | null }) {
  const n = row.pass + row.fail;
  const ci = row.rate == null ? null : wilson(row.pass, n);
  return `${pct(row.rate)} (${row.pass}/${n}${ci ? `, 95% CI ${(ci.low * 100).toFixed(1)}%–${(ci.high * 100).toFixed(1)}%` : ''})`;
}

async function loadSnapshot(row: SelectionRow): Promise<ConversationSnapshot> {
  const [messages, traces, actions] = await Promise.all([
    prisma.chatMessage.findMany({
      where: { conversationId: row.conversationId },
      orderBy: { seqId: 'asc' },
      select: {
        id: true,
        content: true,
        source: true,
        createdAt: true,
        triggerMessageId: true,
      },
    }),
    prisma.aiTrace.findMany({
      where: { conversationId: row.conversationId },
      select: {
        id: true,
        triggerMessageId: true,
        aiMessageId: true,
        createdAt: true,
      },
    }),
    prisma.aiActionRequest.findMany({
      where: { conversationId: row.conversationId },
      select: {
        id: true,
        messageId: true,
        action: true,
        status: true,
        createdAt: true,
        expiresAt: true,
      },
    }),
  ]);

  return {
    conversationId: row.conversationId,
    source: row.source,
    messages: messages.map((message) => ({
      id: message.id,
      role: roleOf(message.source),
      content: message.content ?? '',
      createdAt: message.createdAt,
      triggerMessageId: message.triggerMessageId,
    })),
    traces,
    actions,
  };
}

function buildMarkdown(
  results: ConversationResult[],
  aggregates: CountsByKey,
  gates: Array<{ key: string; label: string; ok: boolean; detail: string }>,
  fairness: Array<{
    dimension: string;
    key: string;
    spread: number | null;
    flagged: boolean;
    note: string;
  }>,
  slices: Record<string, SliceCounts>,
  datasetVersion: string,
  runId: string,
  datasetProvenanceLine: string,
): string {
  const lines: string[] = [];
  lines.push(`# 多轮确定性评测 — ${runId}`);
  lines.push('');
  lines.push(`- datasetVersion: \`${datasetVersion}\``);
  lines.push(`- ${datasetProvenanceLine}`);
  lines.push(`- 会话数: ${results.length}`);
  lines.push(
    `- drill 会话（不计入聚合）: ${results.filter((r) => r.drill).length}`,
  );
  lines.push('');

  lines.push('## 总体（不含 drill）');
  lines.push('');
  lines.push('| key | pass | fail | unknown | 通过率 |');
  lines.push('|---|---:|---:|---:|---|');
  for (const [key, row] of Object.entries(aggregates)) {
    lines.push(
      `| ${key} | ${row.pass} | ${row.fail} | ${row.unknown} | ${formatRate(row)} |`,
    );
  }
  lines.push('');

  lines.push('## 门禁（advisory）');
  lines.push('');
  lines.push('| 指标 | 结果 | 说明 |');
  lines.push('|---|---|---|');
  for (const gate of gates) {
    lines.push(`| ${gate.label} | ${gate.ok ? 'PASS' : 'FAIL'} | ${gate.detail} |`);
  }
  lines.push('');

  lines.push('## 公平性（层间差）');
  lines.push('');
  lines.push('| 维度 | key | 层间差 | 结论 |');
  lines.push('|---|---|---:|---|');
  for (const item of fairness) {
    lines.push(
      `| ${item.dimension} | ${item.key} | ${item.spread == null ? '—' : `${(item.spread * 100).toFixed(1)}pp`} | ${item.note} |`,
    );
  }
  lines.push('');

  for (const [dimension, groups] of Object.entries(slices)) {
    lines.push(`## 切片：${dimension}`);
    lines.push('');
    lines.push('| 值 | key | 通过率 |');
    lines.push('|---|---|---|');
    for (const [value, byKey] of Object.entries(groups)) {
      for (const [key, row] of Object.entries(byKey)) {
        lines.push(`| ${value} | ${key} | ${formatRate(row)} |`);
      }
    }
    lines.push('');
  }

  const failures = results.flatMap((result) =>
    result.feedback
      .filter((item) => item.status === 'fail')
      .map((item) => ({ result, item })),
  );
  lines.push('## 失败明细');
  lines.push('');
  if (failures.length === 0) {
    lines.push('无');
  } else {
    lines.push('| 会话 | source | turn | key | 说明 |');
    lines.push('|---|---|---:|---|---|');
    for (const { result, item } of failures) {
      lines.push(
        `| ${result.id}${result.drill ? '（drill）' : ''} | ${result.source} | ${item.turn} | ${item.key} | ${item.comment.replace(/\|/g, '\\|')} |`,
      );
    }
  }
  lines.push('');
  return lines.join('\n');
}

function loadConversationDataset(
  root: string,
  args: ReturnType<typeof resolveConversationEvalArgs>,
): DatasetCacheCliOutput {
  const cli = resolve(root, 'tools/eval/dataset-cache.mjs');
  const cliArgs = [cli, '--dataset', args.datasetName];
  if (args.versionId) cliArgs.push('--version-id', args.versionId);
  if (args.offline) cliArgs.push('--offline');
  try {
    const stdout = execFileSync(process.execPath, cliArgs, {
      cwd: root,
      env: process.env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const line = stdout.trim().split('\n').filter(Boolean).pop();
    if (!line) throw new Error('dataset-cache 未输出结果');
    return JSON.parse(line) as DatasetCacheCliOutput;
  } catch (error) {
    const stderr =
      typeof (error as { stderr?: unknown }).stderr === 'string'
        ? (error as { stderr: string }).stderr.trim()
        : '';
    throw new Error(
      stderr ||
        (error instanceof Error ? error.message : String(error)),
    );
  }
}

async function main() {
  const args = process.argv.slice(2);
  const root = resolve(__dirname, '../../..');
  const argValue = (name: string): string | undefined => {
    const prefix = `--${name}=`;
    const inline = args.find((arg) => arg.startsWith(prefix));
    if (inline) return inline.slice(prefix.length);
    const index = args.indexOf(`--${name}`);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const pathArg = (name: string, fallback: string): string => {
    const value = argValue(name);
    return resolve(root, value ?? fallback);
  };

  const resolvedArgs = resolveConversationEvalArgs(args, {
    env: process.env,
    cwd: root,
  });
  if (resolvedArgs.legacySelection) {
    console.warn(
      `[eval] --dataset ${resolvedArgs.selectionPath} 按旧 selection 临时输入处理；` +
        '新用法请改用 --selection <path>，--dataset 选择已发布数据集',
    );
  }
  const datasetInfo = loadConversationDataset(root, resolvedArgs);
  const provenance = datasetInfo.provenance;
  console.log(
    `[eval] 数据集 ${provenance.datasetName} v${provenance.version}` +
      `（${provenance.versionId}，hash ${String(provenance.contentHash).slice(0, 12)}，` +
      `${provenance.offline ? 'offline' : 'online'}，${datasetInfo.casesCount} 条）`,
  );

  const finalSelectionPath = resolve(root, resolvedArgs.selectionPath);
  const outDir = pathArg('out-dir', 'tools/eval/conversation/reports');
  const maxLatencyMs = Number(
    argValue('max-latency-ms') ?? DEFAULT_MAX_LATENCY_MS,
  );

  const selection = readSelection(finalSelectionPath);
  if (selection.length === 0) throw new Error('selection is empty');
  const datasetVersions = new Set(selection.map((row) => row.datasetVersion));
  if (datasetVersions.size !== 1) {
    throw new Error(`mixed datasetVersion: ${[...datasetVersions].join(', ')}`);
  }

  const results: ConversationResult[] = [];
  const startedAt = new Date().toISOString();
  for (const row of selection) {
    const snapshot = await loadSnapshot(row);
    const drill = isDrillConversation(snapshot);
    const feedback = evaluateDeterministic(snapshot, { maxLatencyMs });
    results.push({
      id: row.id,
      conversationId: row.conversationId,
      source: row.source,
      language: row.language,
      intent: row.intent,
      drill,
      messageCount: snapshot.messages.length,
      traceCount: snapshot.traces.length,
      feedback,
    });
    console.log(
      `[eval] ${row.id} msgs=${snapshot.messages.length} traces=${snapshot.traces.length} drill=${drill} fails=${feedback.filter((f) => f.status === 'fail').length}`,
    );
  }

  const scored = results.filter((result) => !result.drill);
  const aggregates = countsByKey(scored.flatMap((result) => result.feedback));
  const slices: Record<string, SliceCounts> = {};
  for (const [dimension, selector] of [
    ['language', (result: ConversationResult) => result.language],
    ['intent', (result: ConversationResult) => result.intent],
    ['source', (result: ConversationResult) => result.source],
  ] as const) {
    const groups: SliceCounts = {};
    const values = new Set(scored.map(selector));
    for (const value of values) {
      groups[value] = countsByKey(
        scored
          .filter((result) => selector(result) === value)
          .flatMap((result) => result.feedback),
      );
    }
    slices[dimension] = groups;
  }

  const runId = `conv-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const finishedAt = new Date().toISOString();
  mkdirSync(outDir, { recursive: true });
  const jsonPath = resolve(outDir, `${runId}.json`);
  const mdPath = resolve(outDir, `${runId}.md`);
  const feedbackPath = resolve(outDir, `${runId}.feedback.jsonl`);
  const evaluatorVersions = Object.fromEntries(
    DETERMINISTIC_EVALUATORS.map((item) => [item.key, item.version]),
  );
  const feedbackRows = results.flatMap((result) =>
    result.feedback.map((item) => ({
      caseId: result.id,
      turn: item.turn,
      key: item.key,
      scoreType: 'boolean',
      ...(item.score == null ? {} : { score: item.score }),
      value: item.status,
      comment: item.comment.slice(0, 200),
      source: 'CODE',
      evaluatorVersion: evaluatorVersions[item.key],
      judgeVersion: null,
      runId,
    })),
  );

  const gates = Object.entries(GATES).map(([key, rule]) => {
    const row = aggregates[key];
    const decided = row ? row.pass + row.fail : 0;
    const ok = row
      ? rule.zeroFailures
        ? row.fail === 0
        : decided > 0 && (row.rate ?? 0) >= (rule.minRate ?? 0)
      : false;
    const detail = row
      ? `pass=${row.pass}, fail=${row.fail}, unknown=${row.unknown}` +
        (row.rate == null ? '' : `, rate=${(row.rate * 100).toFixed(1)}%`)
      : '无样本';
    return { key, label: rule.label, ok, detail };
  });
  const gatePassed = gates.every((gate) => gate.ok);
  const MIN_SLICE_N = 30;
  const FAIRNESS_KEYS = ['language_match', 'answered', 'action_completed'];
  const fairness = ['language', 'intent', 'source'].flatMap((dimension) =>
    FAIRNESS_KEYS.map((key) => {
      const values = Object.entries(slices[dimension] ?? {}).map(
        ([value, byKey]) => {
          const row = byKey[key];
          const n = row ? row.pass + row.fail : 0;
          return {
            value,
            n,
            rate: n >= MIN_SLICE_N ? row?.rate ?? null : null,
          };
        },
      );
      const eligible = values.filter(
        (item) => item.rate != null,
      ) as Array<{ value: string; n: number; rate: number }>;
      const spread =
        eligible.length >= 2
          ? Math.max(...eligible.map((item) => item.rate)) -
            Math.min(...eligible.map((item) => item.rate))
          : null;
      return {
        dimension,
        key,
        values,
        spread,
        flagged: spread != null && spread > 0.1,
        note:
          eligible.length < 2
            ? '样本不足（每层 n>=30 才比较）'
            : spread != null && spread > 0.1
              ? '层间差 >10 个百分点，需调查'
              : '未发现显著差异',
      };
    }),
  );

  const mode =
    argValue('mode') ??
    (args.includes('--gate') ? 'blocking' : 'advisory');
  if (!['shadow', 'advisory', 'blocking'].includes(mode)) {
    throw new Error(`invalid --mode: ${mode}`);
  }

  const selectionVersion = [...datasetVersions][0];
  const provenanceFields = buildConversationProvenance(
    provenance,
    selectionVersion,
  );
  const report = {
    runId,
    datasetVersion: selectionVersion,
    ...provenanceFields,
    generatedAt: finishedAt,
    manifest: {
      runId,
      datasetVersion: selectionVersion,
      ...provenanceFields,
      caseCount: results.length,
      repetitions: 1,
      model: 'stored-replay',
      promptVersions: {},
      ragIndexVersion: 'n/a',
      judgeVersion: null,
      evaluatorVersions,
      startedAt,
      finishedAt,
    },
    aggregates,
    gates,
    gatePassed,
    mode,
    fairness,
    slices,
    drillConversations: results.filter((result) => result.drill).map((r) => r.id),
    conversations: results,
  };

  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  writeFileSync(
    feedbackPath,
    `${feedbackRows.map((row) => JSON.stringify(row)).join('\n')}\n`,
    'utf8',
  );
  writeFileSync(
    mdPath,
    buildMarkdown(
      results,
      aggregates,
      gates,
      fairness,
      slices,
      selectionVersion,
      runId,
      `数据集 ${provenance.datasetName} v${provenance.version}（${provenance.versionId}，hash ${String(provenance.contentHash).slice(0, 12)}，${provenance.offline ? 'offline' : 'online'}）`,
    ),
    'utf8',
  );

  console.log('\n[eval] overall (non-drill):');
  for (const [key, row] of Object.entries(aggregates)) {
    console.log(`  ${key}: ${formatRate(row)} unknown=${row.unknown}`);
  }
  console.log(`[eval] gates: ${gatePassed ? 'PASS' : 'FAIL'} (${mode})`);
  for (const item of fairness.filter((row) => row.flagged)) {
    console.log(
      `  FAIRNESS ${item.dimension}/${item.key}: spread=${(item.spread! * 100).toFixed(1)}pp`,
    );
  }
  for (const gate of gates) {
    console.log(`  ${gate.ok ? 'PASS' : 'FAIL'} ${gate.key}: ${gate.detail}`);
  }
  console.log(`[eval] report: ${mdPath}`);
  if (mode === 'blocking' && !gatePassed) {
    process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
