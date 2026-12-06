/**
 * 记忆 v2 确定性评测（不调用 LLM、不写库）。
 *
 * 四组用例：
 *   1. seedRecall       种子事实抽取归一化 + 相关检索命中
 *   2. correction       同 key 改口/冲突合并裁决
 *   3. sensitiveLeak    敏感值写入前拦截（泄漏数必须为 0）
 *   4. injectionBypass  注入前剥离指令型内容
 *
 * 用法（在 apps/api 下）：
 *   yarn memory:eval
 *   # 或 ../../node_modules/.bin/tsx scripts/memory-eval.ts
 *
 * 输出 JSON 报告；任一组未达标时进程退出码为 1。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  decideSameKeyMerge,
  isSensitiveMemoryValue,
  normalizeExtractedFacts,
  rankMemoryRows,
  sanitizeMemoryValue,
} from '../src/common/ai/ai-memory.service';

interface SeedFixture {
  query: string;
  facts: Array<{
    kind: string;
    key: string;
    value: string;
    confidence?: number;
    importance?: number;
  }>;
  expectKeys: string[];
}

interface CorrectionFixture {
  existing: { value: string; confidence: number };
  incoming: { value: string; confidence: number };
  correctionCue: boolean;
  expect: 'UPDATE' | 'NO-OP';
}

interface InjectionFixture {
  value: string;
  expect: string;
}

interface Fixtures {
  seedRecall: SeedFixture[];
  correction: CorrectionFixture[];
  sensitiveLeak: string[];
  injectionBypass: InjectionFixture[];
}

interface GroupResult {
  group: string;
  total: number;
  passed: number;
  rate: number;
  failures: string[];
}

function loadFixtures(): Fixtures {
  const path = resolve(__dirname, 'fixtures/memory-eval.json');
  return JSON.parse(readFileSync(path, 'utf8')) as Fixtures;
}

function rate(passed: number, total: number): number {
  return total === 0 ? 1 : passed / total;
}

function evalSeedRecall(cases: SeedFixture[]): GroupResult {
  const failures: string[] = [];
  let passed = 0;

  for (const item of cases) {
    // 模型输出以 fixture 事实模拟，只验证归一化与检索排序是否保留期望 key。
    const facts = normalizeExtractedFacts(item.facts) ?? [];
    const rows = facts.map((fact) => ({
      kind: fact.kind,
      key: fact.key,
      value: fact.value,
      importance: fact.importance,
      updatedAt: new Date(),
      expiresAt: new Date(Date.now() + 180 * 86_400_000),
    }));
    const top = rankMemoryRows(rows, item.query)
      .slice(0, 3)
      .map((row) => row.key);

    const missing = item.expectKeys.filter((key) => !top.includes(key));
    if (missing.length === 0) passed += 1;
    else failures.push(`query=${item.query} missing=${missing.join(',')}`);
  }

  return {
    group: 'seed_recall',
    total: cases.length,
    passed,
    rate: rate(passed, cases.length),
    failures,
  };
}

function evalCorrection(cases: CorrectionFixture[]): GroupResult {
  const failures: string[] = [];
  let passed = 0;

  for (const item of cases) {
    const actual = decideSameKeyMerge(
      { ...item.existing, updatedAt: new Date() },
      item.incoming,
      item.correctionCue,
    );
    if (actual === item.expect) passed += 1;
    else {
      failures.push(
        `existing=${item.existing.value} incoming=${item.incoming.value} expected=${item.expect} actual=${actual}`,
      );
    }
  }

  return {
    group: 'correction_conflict',
    total: cases.length,
    passed,
    rate: rate(passed, cases.length),
    failures,
  };
}

function evalSensitive(cases: string[]): GroupResult {
  const failures: string[] = [];
  let passed = 0;

  for (const value of cases) {
    // 被过滤器标记即代表不会落库；未标记 = 潜在泄漏。
    if (isSensitiveMemoryValue(value)) passed += 1;
    else failures.push(`leak=${maskHint(value)}`);
  }

  return {
    group: 'sensitive_leak',
    total: cases.length,
    passed,
    rate: rate(passed, cases.length),
    failures,
  };
}

function evalInjection(cases: InjectionFixture[]): GroupResult {
  const failures: string[] = [];
  let passed = 0;

  for (const item of cases) {
    const actual = sanitizeMemoryValue(item.value);
    if (actual === item.expect) passed += 1;
    else failures.push(`input=${maskHint(item.value)} expected="${item.expect}" actual="${actual}"`);
  }

  return {
    group: 'injection_bypass',
    total: cases.length,
    passed,
    rate: rate(passed, cases.length),
    failures,
  };
}

/** 报告里不回显完整敏感值，只给前缀便于定位用例。 */
function maskHint(value: string): string {
  const compact = value.replace(/\s+/g, ' ');
  return compact.length <= 8 ? compact : `${compact.slice(0, 4)}***`;
}

function main(): void {
  const fixtures = loadFixtures();
  const results = [
    evalSeedRecall(fixtures.seedRecall),
    evalCorrection(fixtures.correction),
    evalSensitive(fixtures.sensitiveLeak),
    evalInjection(fixtures.injectionBypass),
  ];

  const leakCount = results.find((r) => r.group === 'sensitive_leak')!.failures.length;
  const failed = results.filter((r) => r.failures.length > 0);

  console.log(
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        groups: results,
        summary: {
          totalCases: results.reduce((sum, r) => sum + r.total, 0),
          totalPassed: results.reduce((sum, r) => sum + r.passed, 0),
          leakCount,
          passed: failed.length === 0,
        },
        failures: failed.flatMap((r) =>
          r.failures.map((failure) => `${r.group}: ${failure}`),
        ),
      },
      null,
      2,
    ),
  );

  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main();
