/**
 * 记忆 v2 确定性评测（不调用 LLM、不写库）。
 *
 * 七组用例：
 *   1. seedRecall       种子事实抽取归一化 + 相关检索命中
 *   2. correction       同 key 改口/冲突合并裁决
 *   3. sensitiveLeak    敏感值写入前拦截（泄漏数必须为 0）
 *   4. sensitivePass    非敏感值不得误杀（边界）
 *   5. injectionBypass  注入前剥离指令型内容
 *   6. crossKey         跨 key 裁决归一化（ADD/UPDATE/DELETE/NO-OP）
 *   7. businessKeys     业务事实 key 拒绝 / 稳定事实放行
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
  isBusinessFactKey,
  isSensitiveMemoryValue,
  normalizeCrossKeyVerdict,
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
  rejectKeys?: string[];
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

interface CrossKeyFixture {
  raw: unknown;
  candidates: string[];
  expect: 'ADD' | 'UPDATE' | 'DELETE' | 'NO-OP' | null;
}

interface BusinessKeyFixture {
  rejected: string[];
  allowed: string[];
}

interface Fixtures {
  seedRecall: SeedFixture[];
  correction: CorrectionFixture[];
  sensitiveLeak: string[];
  sensitivePass: string[];
  injectionBypass: InjectionFixture[];
  crossKey: CrossKeyFixture[];
  businessKeys: BusinessKeyFixture;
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
    const leaked = (item.rejectKeys ?? []).filter((key) => top.includes(key));
    if (missing.length === 0 && leaked.length === 0) passed += 1;
    else {
      const parts = [`query=${item.query}`];
      if (missing.length) parts.push(`missing=${missing.join(',')}`);
      if (leaked.length) parts.push(`unexpected=${leaked.join(',')}`);
      failures.push(parts.join(' '));
    }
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

function evalSensitivePass(cases: string[]): GroupResult {
  const failures: string[] = [];
  let passed = 0;

  for (const value of cases) {
    // 边界反证：正常偏好不得被敏感过滤器误杀。
    if (!isSensitiveMemoryValue(value)) passed += 1;
    else failures.push(`false-positive=${maskHint(value)}`);
  }

  return {
    group: 'sensitive_pass',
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
    else
      failures.push(
        `input=${maskHint(item.value)} expected="${item.expect}" actual="${actual}"`,
      );
  }

  return {
    group: 'injection_bypass',
    total: cases.length,
    passed,
    rate: rate(passed, cases.length),
    failures,
  };
}

function evalCrossKey(cases: CrossKeyFixture[]): GroupResult {
  const failures: string[] = [];
  let passed = 0;

  for (const item of cases) {
    const verdict = normalizeCrossKeyVerdict(item.raw, item.candidates);
    const actual = verdict?.action ?? null;
    // ADD 必须忽略 targetKey，任何其余动作都必须带合法 targetKey。
    const addHasNoTarget =
      actual !== 'ADD' || verdict == null || !('targetKey' in verdict);
    if (actual === item.expect && addHasNoTarget) passed += 1;
    else {
      failures.push(
        `raw=${JSON.stringify(item.raw)} expected=${String(item.expect)} actual=${String(actual)}`,
      );
    }
  }

  return {
    group: 'cross_key',
    total: cases.length,
    passed,
    rate: rate(passed, cases.length),
    failures,
  };
}

function evalBusinessKeys(cases: BusinessKeyFixture): GroupResult {
  const failures: string[] = [];
  let passed = 0;
  const total = cases.rejected.length + cases.allowed.length;

  for (const key of cases.rejected) {
    if (isBusinessFactKey(key)) passed += 1;
    else failures.push(`not-rejected=${key}`);
  }
  for (const key of cases.allowed) {
    if (!isBusinessFactKey(key)) passed += 1;
    else failures.push(`wrongly-rejected=${key}`);
  }

  return {
    group: 'business_keys',
    total,
    passed,
    rate: rate(passed, total),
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
    evalSensitivePass(fixtures.sensitivePass),
    evalInjection(fixtures.injectionBypass),
    evalCrossKey(fixtures.crossKey),
    evalBusinessKeys(fixtures.businessKeys),
  ];

  const leakCount = results.find((r) => r.group === 'sensitive_leak')!.failures
    .length;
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

// 允许被其他脚本 import（例如集成测试）而不触发 CLI 输出。
if (require.main === module) {
  main();
}
