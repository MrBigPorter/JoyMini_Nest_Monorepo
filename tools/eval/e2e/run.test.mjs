import assert from "node:assert/strict";
import test from "node:test";

import {
  ACTION_MAX_FOLLOW_UP_STEPS,
  buildRunMetadata,
  isQuotaReply,
  isResumeCacheCompatible,
  judgePromptVersionForSpec,
  maskPhonesInText,
  pickPoolEntry,
  readAnswerFactContractSwitch,
  runActionCase,
  sanitize,
} from "./run.mjs";
import {
  HARNESS_METRIC_SPEC_VERSION,
  buildExternalSnapshot,
  buildKnowledgeCreateFields,
  buildKnowledgeIngestFields,
  buildRunVersionFields,
  classifyJudgeError,
  compareSummaryWithRecord,
  readServerCommitSha,
  summarizeExternalResults,
  toExternalResult,
} from "./external-sync.mjs";
import { loadConfig } from "./config.mjs";
import {
  filterCasesToSubset,
  selectSubsetFromFullRun,
} from "./cases.mjs";

function poolEntry(index, extra = {}) {
  return { index, busy: false, exhausted: false, reserved: false, ...extra };
}

test("pickPoolEntry：知识题不碰保留账号", () => {
  const entries = [
    poolEntry(0, { reserved: true }),
    poolEntry(1),
    poolEntry(2),
  ];
  const chosen = pickPoolEntry(entries, 0);
  assert.equal(chosen.index, 1);
  assert.equal(pickPoolEntry(entries, 1).index, 1);
  assert.equal(pickPoolEntry(entries, 2).index, 2);
});

test("pickPoolEntry：非保留账号全耗尽时才借用保留账号", () => {
  const exhausted = [poolEntry(1, { exhausted: true }), poolEntry(2, { exhausted: true })];
  const reserved = poolEntry(0, { reserved: true });
  assert.equal(pickPoolEntry([reserved, ...exhausted], 0).index, 0);
});

test("pickPoolEntry：允许保留账号时按轮转取，全耗尽返回 null", () => {
  const entries = [poolEntry(0, { reserved: true }), poolEntry(1)];
  assert.equal(pickPoolEntry(entries, 0, { allowReserved: true }).index, 0);
  assert.equal(
    pickPoolEntry([
      poolEntry(0, { exhausted: true }),
      poolEntry(1, { exhausted: true }),
    ], 0),
    null,
  );
});


test("sanitize：凭据字段整棵剔除（含嵌套与数组）", () => {
  const input = {
    id: "action:withdraw",
    confirm: { action: "withdraw", confirmToken: "secret-token", title: "确认提现" },
    rounds: [
      { outcome: "confirm", confirm: { needsOtp: true } },
      { accessToken: "abc", nested: { refreshToken: "r", ok: 1 } },
    ],
    judge: { pass: true },
  };
  const output = sanitize(input);
  const text = JSON.stringify(output);
  assert.equal(text.includes("secret-token"), false);
  assert.equal(text.includes("accessToken"), false);
  assert.equal(text.includes("refreshToken"), false);
  assert.equal(output.confirm.action, "withdraw");
  assert.equal(output.rounds[0].confirm.needsOtp, true);
  assert.equal(output.rounds[1].nested.ok, 1);
});

test("sanitize：手机号在任何字符串里都打码", () => {
  const output = sanitize({
    question: "我的电话是 09171234567",
    reply: { content: "联系 +639171234567 即可" },
  });
  assert.equal(output.question.includes("09171234567"), false);
  assert.equal(output.reply.content.includes("+639171234567"), false);
  assert.match(output.question, /0917/);
  assert.match(output.reply.content, /\+63917\*\*\*\*/);
});

test("maskPhonesInText：不误伤订单号/金额", () => {
  assert.equal(maskPhonesInText("订单 ORD-20261123 金额 ₱200"), "订单 ORD-20261123 金额 ₱200");
  assert.equal(maskPhonesInText("+639171234567"), "+63917****");
  assert.equal(maskPhonesInText("09171234567"), "091712****");
});

// ── 评测闭环 · 外部运行元数据与结果映射 ──────────────────────────────

test("buildRunMetadata：代码/门禁/判官/指标四维齐全", () => {
  const meta = buildRunMetadata({
    env: { GIT_SHA: "f00dcafe" },
    git: { sha: "f00dca", fullSha: "f00dcafe1234", branch: "b" },
    readEnv: (key) =>
      ({ AI_GROUNDING_GATE: "shadow", EVAL_JUDGE_SPEC: "v1" })[key],
  });
  assert.deepEqual(meta, {
    codeVersion: "f00dcafe",
    gateMode: "shadow",
    judgeSpecVersion: "v1",
    metricSpecVersion: "6",
  });
});

test("buildRunMetadata：CI 无 GIT_SHA 用完整 sha；缺门禁配置时默认 shadow", () => {
  const meta = buildRunMetadata({
    env: {},
    git: { sha: "abc1234", fullSha: "abc1234567890", branch: "b" },
    readEnv: () => undefined,
  });
  assert.equal(meta.codeVersion, "abc1234567890");
  assert.equal(meta.gateMode, "shadow");
  assert.equal(meta.judgeSpecVersion, "v7");
  assert.equal(meta.metricSpecVersion, "6");
});

test("buildRunMetadata：指标版本随有效判官版本配对，显式 E2E_METRIC_SPEC_VERSION 优先", () => {
  const override = buildRunMetadata({
    env: { E2E_METRIC_SPEC_VERSION: "7" },
    git: { sha: "abc1234", fullSha: "abc1234567890", branch: "b" },
    readEnv: () => undefined,
    answerFactContractEnabled: false,
  });
  assert.equal(override.judgeSpecVersion, "v7");
  assert.equal(override.metricSpecVersion, "7");
});

test("buildRunMetadata：答案事实契约开关开启时默认判官 v9，关闭时仍为 v7", () => {
  const on = buildRunMetadata({
    env: {},
    git: { sha: "abc1234", fullSha: "abc1234567890", branch: "b" },
    readEnv: () => undefined,
    answerFactContractEnabled: true,
  });
  assert.equal(on.judgeSpecVersion, "v9");
  assert.equal(on.metricSpecVersion, "8");
  const off = buildRunMetadata({
    env: {},
    git: { sha: "abc1234", fullSha: "abc1234567890", branch: "b" },
    readEnv: () => undefined,
    answerFactContractEnabled: false,
  });
  assert.equal(off.judgeSpecVersion, "v7");
  assert.equal(off.metricSpecVersion, "6");
  const explicit = buildRunMetadata({
    env: {},
    git: { sha: "abc1234", fullSha: "abc1234567890", branch: "b" },
    readEnv: (key) => (key === "EVAL_JUDGE_SPEC" ? "v6" : undefined),
    answerFactContractEnabled: true,
  });
  assert.equal(explicit.judgeSpecVersion, "v6");
  assert.equal(explicit.metricSpecVersion, "6");
});

test("readAnswerFactContractSwitch：读取 switches 开关，失败按关闭处理", async () => {
  const enabled = await readAnswerFactContractSwitch({
    getAiConfig: async () => ({
      items: [
        {
          key: "switches.answerFactContractEnabled",
          value: true,
        },
      ],
    }),
  });
  assert.equal(enabled, true);
  const disabled = await readAnswerFactContractSwitch({
    getAiConfig: async () => ({
      items: [{ key: "switches.answerFactContractEnabled", value: false }],
    }),
  });
  assert.equal(disabled, false);
  const failed = await readAnswerFactContractSwitch(
    {
      getAiConfig: async () => {
        throw new Error("boom");
      },
    },
    { warn: () => {} },
  );
  assert.equal(failed, false);
});

test("buildRunMetadata：服务端 health 的 commitSha 优先于本地 GIT_SHA", () => {
  const meta = buildRunMetadata({
    env: { GIT_SHA: "local-fallback" },
    git: { sha: "abc1234", fullSha: "abc1234567890", branch: "b" },
    readEnv: () => undefined,
    serverCommitSha: "deployed-sha",
  });
  assert.equal(meta.codeVersion, "deployed-sha");
});

test("buildRunVersionFields：两枚版本 id 齐全才放行", () => {
  assert.deepEqual(
    buildRunVersionFields({
      datasetVersionId: "dsv-1",
      variableMappingVersionId: "mapv-1",
    }),
    { datasetVersionId: "dsv-1", variableMappingVersionId: "mapv-1" },
  );
  assert.throws(
    () => buildRunVersionFields({ datasetVersionId: "dsv-1" }),
    /variableMappingVersionId/,
  );
  assert.throws(() => buildRunVersionFields({}), /datasetVersionId/);
});

test("readServerCommitSha：部署注入值可用，unknown/缺失视为没有", () => {
  assert.equal(readServerCommitSha({ commitSha: " abc123 " }), "abc123");
  assert.equal(readServerCommitSha({ commitSha: "unknown" }), null);
  assert.equal(readServerCommitSha({ commitSha: "" }), null);
  assert.equal(readServerCommitSha({ ok: true }), null);
  assert.equal(readServerCommitSha(null), null);
});

test("buildKnowledgeCreateFields：scope 与开跑前指纹按存在上送", () => {
  assert.deepEqual(
    buildKnowledgeCreateFields({
      scope: "subset",
      fingerprintBefore: "abc",
    }),
    { scope: "subset", knowledgeFingerprintBefore: "abc" },
  );
  assert.deepEqual(
    buildKnowledgeCreateFields({ scope: "full", fingerprintBefore: null }),
    { scope: "full" },
  );
  assert.deepEqual(buildKnowledgeCreateFields({ scope: "weird" }), {});
});

test("buildKnowledgeIngestFields：缺一侧就少一侧，服务端可区分缺失", () => {
  assert.deepEqual(
    buildKnowledgeIngestFields({
      fingerprintBefore: "before",
      fingerprintAfter: "after",
    }),
    {
      knowledgeFingerprintBefore: "before",
      knowledgeFingerprintAfter: "after",
    },
  );
  assert.deepEqual(
    buildKnowledgeIngestFields({ fingerprintBefore: "before" }),
    { knowledgeFingerprintBefore: "before" },
  );
  assert.deepEqual(buildKnowledgeIngestFields({}), {});
});

test("loadConfig：E2E_SCOPE 默认 full，允许 subset，拒绝其他值", () => {
  assert.equal(loadConfig({}).scope, "full");
  assert.equal(
    loadConfig({ E2E_SCOPE: "subset", E2E_DOC_IDS: "doc-a" }).scope,
    "subset",
  );
  assert.equal(loadConfig({ E2E_SCOPE: " FULL " }).scope, "full");
  assert.throws(
    () => loadConfig({ E2E_SCOPE: "partial" }),
    /E2E_SCOPE must be full or subset/,
  );
});

test("loadConfig：E2E_SCOPE=subset 需要 E2E_DOC_IDS，并默认只跑知识与多轮", () => {
  assert.throws(
    () => loadConfig({ E2E_SCOPE: "subset" }),
    /E2E_SCOPE=subset 需要 E2E_DOC_IDS/,
  );
  const config = loadConfig({
    E2E_SCOPE: "subset",
    E2E_DOC_IDS: " shipping-policy , refund-policy ",
    E2E_BASE_RUN_ID: "run-full-1",
    E2E_INCLUDE_NEGATIVES: "1",
  });
  assert.deepEqual(config.docIds, ["shipping-policy", "refund-policy"]);
  assert.deepEqual(config.kinds, ["knowledge", "multi"]);
  assert.equal(config.baseRunId, "run-full-1");
  assert.equal(config.includeNegatives, true);
});

test("selectSubsetFromFullRun：无全量快照时明确要求先跑全量", () => {
  const missing = selectSubsetFromFullRun(null, ["doc-a"]);
  assert.match(missing.error, /需先跑一次全量/);
  assert.deepEqual(missing.caseIds, []);

  const noSnapshot = selectSubsetFromFullRun(
    { id: "run-1", scope: "full", datasetSnapshot: null },
    ["doc-a"],
  );
  assert.match(noSnapshot.error, /需先跑一次全量/);
  assert.match(noSnapshot.error, /没有用例快照/);

  const subsetRun = selectSubsetFromFullRun(
    { id: "run-2", scope: "subset", datasetSnapshot: { cases: [] } },
    ["doc-a"],
  );
  assert.match(subsetRun.error, /不是 full/);
});

test("selectSubsetFromFullRun：用全量快照的 caseId 映射受影响用例", () => {
  const run = {
    id: "run-full",
    scope: "full",
    datasetSnapshot: {
      cases: [
        { caseId: "knowledge:a", expectedDocIds: ["doc-a"] },
        { caseId: "knowledge:b", expectedDocIds: ["doc-b"] },
        { caseId: "multi:a+c", expectedDocIds: ["doc-a", "doc-c"] },
        { caseId: "action:x", expectedDocIds: [] },
      ],
    },
  };
  const result = selectSubsetFromFullRun(run, ["doc-a"]);
  assert.equal(result.error, null);
  assert.deepEqual(result.caseIds, ["knowledge:a", "multi:a+c"]);
});

test("filterCasesToSubset：只保留映射命中的用例，空集合返回空", () => {
  const cases = [
    { id: "knowledge:a" },
    { id: "knowledge:b" },
    { id: "multi:a+c" },
  ];
  assert.deepEqual(
    filterCasesToSubset(cases, ["knowledge:b"]).map((item) => item.id),
    ["knowledge:b"],
  );
  assert.deepEqual(filterCasesToSubset(cases, new Set()), []);
});

test("buildExternalSnapshot：多轮问句合并、指纹覆盖实际用例集", () => {
  const snapshot = buildExternalSnapshot(
    [
      {
        id: "knowledge:delivery",
        kind: "knowledge",
        turns: ["多久送达？", "宿务呢？"],
        expectedDocIds: ["shipping-policy"],
        lang: "zh",
      },
      { id: "read:balance", kind: "read", turns: ["我的余额是多少"], expectedDocIds: [] },
    ],
    { fingerprint: (parts) => parts.join("|"), goldenParts: ["golden"] },
  );
  assert.equal(snapshot.datasetFingerprint, "golden|knowledge:delivery|read:balance");
  assert.equal(snapshot.cases[0].question, "多久送达？\n宿务呢？");
  assert.deepEqual(snapshot.cases[0].expectedDocIds, ["shipping-policy"]);
});

test("buildExternalSnapshot：子集与全量落在不同数据集指纹", () => {
  const all = [
    { id: "knowledge:a", kind: "knowledge", turns: ["q1"], expectedDocIds: ["doc-a"] },
    { id: "knowledge:b", kind: "knowledge", turns: ["q2"], expectedDocIds: ["doc-b"] },
  ];
  const fingerprint = (parts) => parts.join("|");
  const full = buildExternalSnapshot(all, { fingerprint, goldenParts: ["golden"] });
  const subset = buildExternalSnapshot([all[0]], {
    fingerprint,
    goldenParts: ["golden"],
  });
  assert.notEqual(subset.datasetFingerprint, full.datasetFingerprint);
  assert.equal(subset.datasetFingerprint, "golden|knowledge:a");
});

test("buildExternalSnapshot：expectedAnswer 进指纹，缺省时保持旧指纹", () => {
  const fingerprint = (parts) => parts.join("|");
  const base = [
    {
      id: "knowledge:a",
      kind: "knowledge",
      turns: ["q"],
      expectedDocIds: ["doc-a"],
      expectedAnswer: "答案一",
    },
  ];
  const first = buildExternalSnapshot(base, { fingerprint, goldenParts: ["golden"] });
  const changed = buildExternalSnapshot(
    [{ ...base[0], expectedAnswer: "答案二" }],
    { fingerprint, goldenParts: ["golden"] },
  );
  assert.notEqual(first.datasetFingerprint, changed.datasetFingerprint);

  const legacy = buildExternalSnapshot(
    [{ id: "knowledge:a", kind: "knowledge", turns: ["q"], expectedDocIds: ["doc-a"] }],
    { fingerprint, goldenParts: ["golden"] },
  );
  assert.equal(legacy.datasetFingerprint, "golden|knowledge:a");

  const facts = [
    {
      factId: "f1",
      factText: "事实一",
      sourceRefs: [{ docKey: "refund-policy" }],
    },
  ];
  const baseCase = {
    id: "knowledge:a",
    kind: "knowledge",
    turns: ["q"],
    expectedDocIds: ["doc-a"],
  };
  const withFacts = buildExternalSnapshot(
    [{ ...baseCase, requiredFacts: facts }],
    { fingerprint, goldenParts: ["golden"] },
  );
  assert.deepEqual(withFacts.cases[0].requiredFacts, facts);
  assert.notEqual(withFacts.datasetFingerprint, "golden|knowledge:a");
  const changedFacts = buildExternalSnapshot(
    [{ ...baseCase, requiredFacts: [{ ...facts[0], factText: "事实二" }] }],
    { fingerprint, goldenParts: ["golden"] },
  );
  assert.notEqual(changedFacts.datasetFingerprint, withFacts.datasetFingerprint);
});

test("toExternalResult：知识类按 golden 判定映射三态", () => {
  const base = {
    id: "knowledge:delivery",
    kind: "knowledge",
    status: "ok",
    judge: { grounding: { kind: "kb" } },
    rounds: [{ latencyMs: 1200, reply: { content: "3-5 天" } }],
  };
  const correct = toExternalResult({
    ...base,
    judge: {
      ...base.judge,
      goldenAgreement: { faithful: true, score: 1, reason: "supported" },
    },
  });
  assert.equal(correct.answerVerdict, "correct");
  assert.equal(correct.grounding, "kb");
  assert.equal(correct.latencyMs, 1200);

  const wrong = toExternalResult({
    ...base,
    judge: {
      ...base.judge,
      goldenAgreement: { faithful: false, score: 0, reason: "contradicts" },
    },
  });
  assert.equal(wrong.answerVerdict, "incorrect");
  assert.equal(wrong.answerScore, 0);

  const judgeErr = toExternalResult({
    ...base,
    judge: {
      ...base.judge,
      goldenAgreement: {
        faithful: null,
        reason: "judge_error: timed out after 30s",
      },
    },
  });
  assert.equal(judgeErr.answerVerdict, "judge_error");
  assert.equal(judgeErr.judgeErrorKind, "timeout");
});

test("toExternalResult：判官没给结论时归为不适用，不得归为输出格式", () => {
  const shell = {
    id: "negative:no-docs",
    kind: "negative",
    status: "ok",
    judge: { grounding: { kind: "kb" }, goldenAgreement: { applicable: true } },
    rounds: [{ reply: { content: "答" } }],
  };
  const result = toExternalResult(shell);

  assert.equal(result.answerVerdict, "judge_error");
  assert.equal(result.judgeErrorKind, "not_applicable");
  assert.notEqual(result.judgeErrorKind, "output_format");
  assert.match(result.reason, /^not_applicable: /);
});

test("toExternalResult：逐次判官尝试随结果上送，含原始输出与失败类别", () => {
  const result = toExternalResult({
    id: "knowledge:refund",
    kind: "knowledge",
    status: "ok",
    judge: {
      grounding: { kind: "kb" },
      goldenAgreement: {
        applicable: true,
        faithful: true,
        score: 1,
        reason: "supported",
        judgeInputHash: "hash-1",
        judgeSpecVersion: "v3",
        judgeAttempts: [
          {
            faithful: true,
            score: 1,
            reason: "supported",
            rawOutput: '{"faithful":true}',
            rawTruncated: false,
          },
          {
            faithful: null,
            score: null,
            reason: "judge_parse_failed",
            errorKind: "output_format",
            rawOutput: "not json",
            rawTruncated: false,
          },
          {
            faithful: null,
            score: null,
            reason: "judge_error",
            errorKind: "timeout",
            // 调用失败没有原始输出：保留缺失，不补空串。
          },
        ],
      },
    },
    rounds: [{ reply: { content: "3-5 天" } }],
  });

  assert.equal(result.judgeAttempts.length, 3);
  assert.deepEqual(result.judgeAttempts[0], {
    attemptIndex: 0,
    outcome: "success",
    score: 1,
    rawOutput: '{"faithful":true}',
    rawTruncated: false,
    judgeVersion: "v3",
    judgeInputHash: "hash-1",
  });
  assert.equal(result.judgeAttempts[1].outcome, "parse_failed");
  assert.equal(result.judgeAttempts[1].errorKind, "output_format");
  assert.equal(result.judgeAttempts[1].rawOutput, "not json");
  assert.equal(result.judgeAttempts[2].outcome, "call_error");
  assert.equal(result.judgeAttempts[2].errorKind, "timeout");
  assert.equal("rawOutput" in result.judgeAttempts[2], false);
});

test("toExternalResult：事实级缺口 missingFactIds / gapFactIds 原样上送", () => {
  const result = toExternalResult({
    id: "knowledge:refund-gap",
    kind: "knowledge",
    status: "ok",
    judge: {
      grounding: { kind: "kb" },
      goldenAgreement: {
        applicable: true,
        faithful: null,
        reason: "incomplete",
        judgeSpecVersion: "v8",
        judgeAttempts: [
          {
            verdict: "incomplete",
            missingFactIds: ["refund_timing"],
            gapFactIds: [],
            rawOutput: '{"verdict":"incomplete"}',
            rawTruncated: false,
          },
          {
            verdict: "reference_gap",
            gapFactIds: ["return_path"],
          },
        ],
      },
    },
    rounds: [{ reply: { content: "3-5 天" } }],
  });
  assert.deepEqual(result.judgeAttempts[0].missingFactIds, ["refund_timing"]);
  assert.deepEqual(result.judgeAttempts[0].gapFactIds, []);
  assert.equal("missingFactIds" in result.judgeAttempts[1], false);
  assert.deepEqual(result.judgeAttempts[1].gapFactIds, ["return_path"]);
});

test("toExternalResult：旧判官响应没有逐次明细时不上送该字段", () => {
  const result = toExternalResult({
    id: "knowledge:delivery",
    kind: "knowledge",
    status: "ok",
    judge: {
      grounding: { kind: "kb" },
      goldenAgreement: { faithful: true, score: 1, reason: "supported" },
    },
    rounds: [{ reply: { content: "3-5 天" } }],
  });

  assert.equal("judgeAttempts" in result, false);
});

test("toExternalResult：结构化失败类别优先于自由文本原因", () => {
  const result = toExternalResult({
    id: "knowledge:auth",
    kind: "knowledge",
    status: "ok",
    judge: {
      grounding: { kind: "kb" },
      goldenAgreement: {
        applicable: true,
        faithful: null,
        errorKind: "auth",
        reason: "judge_error: timed out after 30s",
      },
    },
    rounds: [{ reply: { content: "答" } }],
  });

  assert.equal(result.answerVerdict, "judge_error");
  assert.equal(result.judgeErrorKind, "auth");
});

test("toExternalResult：真实超时仍记超时", () => {
  const result = toExternalResult({
    id: "knowledge:timeout",
    kind: "knowledge",
    status: "ok",
    judge: {
      grounding: { kind: "kb" },
      goldenAgreement: {
        faithful: null,
        reason: "judge_error: timed out after 30s",
      },
    },
    rounds: [{ reply: { content: "答" } }],
  });

  assert.equal(result.answerVerdict, "judge_error");
  assert.equal(result.judgeErrorKind, "timeout");
});

test("summarizeExternalResults：空壳判定不计入判官失败率", () => {
  const shell = (id) =>
    toExternalResult({
      id,
      kind: "negative",
      status: "ok",
      judge: { grounding: { kind: "kb" }, goldenAgreement: { applicable: true } },
      rounds: [{ reply: { content: "答" } }],
    });
  const correct = toExternalResult({
    id: "knowledge:ok",
    kind: "knowledge",
    status: "ok",
    judge: {
      grounding: { kind: "kb" },
      goldenAgreement: { faithful: true, score: 1, reason: "supported" },
    },
    rounds: [{ reply: { content: "答" } }],
  });

  const local = summarizeExternalResults([
    shell("a"),
    shell("b"),
    shell("c"),
    correct,
  ]);

  assert.equal(local.total, 4);
  assert.equal(local.correct, 1);
  assert.equal(local.judgeErrorRate, 0);
  assert.deepEqual(local.judgeErrorKinds, []);
});

test("toExternalResult：任务完成度/安全断言不并入答案准确性", () => {
  for (const kind of ["action", "read", "boundary"]) {
    const result = toExternalResult({
      id: `${kind}:x`,
      kind,
      status: "ok",
      judge: { pass: true, grounding: { kind: "tool" } },
      rounds: [{ reply: { content: "ok" } }],
    });
    assert.equal(result.answerVerdict, "judge_error");
    assert.equal(result.judgeErrorKind, "not_applicable");
  }
});

test("toExternalResult：harness 失败与配额跳过都不计为回答错误", () => {
  const errored = toExternalResult({
    id: "knowledge:x",
    kind: "knowledge",
    status: "error",
    errorMessage: "socket reset",
    rounds: [],
  });
  assert.equal(errored.answerVerdict, "judge_error");
  assert.equal(errored.judgeErrorKind, "harness");
  assert.match(errored.reason, /harness_error/);

  const quota = toExternalResult({
    id: "knowledge:y",
    kind: "knowledge",
    status: "skipped",
    skipReason: "账号今日 AI 配额已耗尽",
    rounds: [],
  });
  assert.equal(quota.judgeErrorKind, "harness");
});

test("classifyJudgeError：错误归档含网络与证据不可用", () => {
  assert.equal(classifyJudgeError("429 Too Many Requests"), "rate_limit");
  assert.equal(classifyJudgeError("judge_error: timed out"), "timeout");
  assert.equal(classifyJudgeError("401 unauthorized"), "auth");
  assert.equal(classifyJudgeError("blocked by content policy"), "policy");
  assert.equal(classifyJudgeError("unparseable output"), "output_format");
  assert.equal(
    classifyJudgeError("judge_error: evidence_unavailable"),
    "evidence_unavailable",
  );
  assert.equal(
    classifyJudgeError("judge_error: golden_doc_chunks_missing evidence unavailable"),
    "evidence_unavailable",
  );
  assert.equal(classifyJudgeError("judge_error: fetch failed ECONNRESET"), "network");
  assert.equal(classifyJudgeError("502 Bad Gateway"), "network");
});

test("judgePromptVersionForSpec：v9 对应 correctness-v5，v8 对应 correctness-v4，v7 对应 correctness-v3，v6/v5 保持旧对照", () => {
  assert.equal(judgePromptVersionForSpec("v9"), "correctness-v5");
  assert.equal(judgePromptVersionForSpec("v8"), "correctness-v4");
  assert.equal(judgePromptVersionForSpec("v7"), "correctness-v3");
  assert.equal(judgePromptVersionForSpec("v6"), "correctness-v2");
  assert.equal(judgePromptVersionForSpec("v5"), "correctness-v1");
  assert.equal(judgePromptVersionForSpec("v4"), null);
});

test("isResumeCacheCompatible：拒绝旧版本或无版本缓存混入", () => {
  const expected = { metricSpecVersion: "7", judgeSpecVersion: "v7" };
  assert.equal(
    isResumeCacheCompatible(
      {
        status: "ok",
        runVersion: {
          metricSpecVersion: "7",
          judgeSpecVersion: "v7",
          judgePromptVersion: "correctness-v3",
        },
      },
      expected,
    ),
    true,
  );
  // 没有 runVersion 的结果
  assert.equal(isResumeCacheCompatible({ status: "ok" }, expected), false);
  // 旧口径缓存（v5/correctness-v1）不能混进 v7
  assert.equal(
    isResumeCacheCompatible(
      {
        status: "ok",
        runVersion: {
          metricSpecVersion: "5",
          judgeSpecVersion: "v5",
          judgePromptVersion: "correctness-v1",
        },
      },
      expected,
    ),
    false,
  );
  // 同 spec 版本但 prompt 版本不一致也不复用
  assert.equal(
    isResumeCacheCompatible(
      {
        status: "ok",
        runVersion: {
          metricSpecVersion: "7",
          judgeSpecVersion: "v7",
          judgePromptVersion: "correctness-v2",
        },
      },
      expected,
    ),
    false,
  );
  // metric 版本不一致（例如旧 metric 5）拒绝
  assert.equal(
    isResumeCacheCompatible(
      {
        status: "ok",
        runVersion: {
          metricSpecVersion: "5",
          judgeSpecVersion: "v6",
          judgePromptVersion: "correctness-v2",
        },
      },
      expected,
    ),
    false,
  );
  // 非 ok 结果（如 skipped）允许没有实际判官 prompt 版本
  assert.equal(
    isResumeCacheCompatible(
      {
        status: "skipped",
        runVersion: { metricSpecVersion: "7", judgeSpecVersion: "v7" },
      },
      expected,
    ),
    true,
  );
});

test("HARNESS_METRIC_SPEC_VERSION 跟随指标规范升到 8", () => {
  assert.equal(HARNESS_METRIC_SPEC_VERSION, "8");
});

test("summarizeExternalResults：与服务端同口径，排除 harness/not_applicable", () => {
  const local = summarizeExternalResults([
    { answerVerdict: "correct" },
    { answerVerdict: "incorrect" },
    { answerVerdict: "judge_error", judgeErrorKind: "timeout" },
    { answerVerdict: "judge_error", judgeErrorKind: "timeout" },
    { answerVerdict: "judge_error", judgeErrorKind: "harness" },
    { answerVerdict: "judge_error", judgeErrorKind: "not_applicable" },
  ]);

  assert.deepEqual(local, {
    total: 6,
    correct: 1,
    incomplete: 0,
    incorrect: 1,
    referenceGap: 0,
    kbGapCount: 0,
    missingReference: 0,
    answerCompleteness: 1,
    groundedCorrectRate: 0.5,
    referenceGapRate: 0,
    judgeError: 4,
    accuracy: 0.5,
    judgedCases: 2,
    coverage: 0.3333,
    // 判官实际调用 4 次（2 次成功 + 2 次 timeout），失败 2 次
    judgeErrorRate: 0.5,
    judgeErrorKinds: [{ kind: "timeout", count: 2 }],
    // 没有重复采样证据：稳定性无定义
    judgeAgreement: null,
    judgeAgreementMeasured: 0,
    judgeDisagreement: 0,
    scope: "full",
    selectedCaseCount: null,
  });
});

test("summarizeExternalResults：子集记录 scope 与登记用例数", () => {
  const local = summarizeExternalResults([{ answerVerdict: "correct" }], {
    scope: "subset",
    selectedCaseCount: 7,
  });
  assert.equal(local.scope, "subset");
  assert.equal(local.selectedCaseCount, 7);
});

test("summarizeExternalResults：覆盖率按入库条数计算，跳过计入总数不计入已判", () => {
  const local = summarizeExternalResults([
    { answerVerdict: "correct" },
    { answerVerdict: "incorrect" },
    { answerVerdict: "judge_error", judgeErrorKind: "harness" },
    { answerVerdict: "judge_error", judgeErrorKind: "not_applicable" },
  ]);
  assert.equal(local.total, 4);
  assert.equal(local.judgedCases, 2);
  assert.equal(local.coverage, 0.5);
});

test("summarizeExternalResults：零条时覆盖率为 null", () => {
  const local = summarizeExternalResults([]);
  assert.equal(local.judgedCases, 0);
  assert.equal(local.coverage, null);
});

test("compareSummaryWithRecord：覆盖率不一致被指出", () => {
  const local = summarizeExternalResults([{ answerVerdict: "correct" }]);
  const { ok, mismatches } = compareSummaryWithRecord(local, {
    ...local,
    coverage: 0.5,
  });
  assert.equal(ok, false);
  assert.deepEqual(
    mismatches.map((item) => item.field),
    ["coverage"],
  );
});

test("summarizeExternalResults：judgeAgreement 只统计 ≥2 次成功的用例", () => {
  const judged = (agreement, attempts, disagreement = false) => ({
    answerVerdict: "correct",
    judgeAgreement: agreement,
    judgeSuccessfulAttempts: attempts,
    judgeDisagreement: disagreement,
  });
  const local = summarizeExternalResults([
    judged(1, 3), // 全票
    judged(1, 3), // 全票
    judged(0.67, 3), // 2:1，分母内但不算一致
    judged(0.5, 2, true), // 平票 → judge_error 但仍然测量到分歧
    judged(1, 1, true), // 成功不足，不进分母
    { answerVerdict: "correct" }, // 旧数据，没有逐次证据
  ]);
  assert.equal(local.judgeAgreementMeasured, 4);
  assert.equal(local.judgeDisagreement, 1);
  assert.equal(local.judgeAgreement, 0.5);
});

test("toExternalResult：把重复采样证据带给服务端", () => {
  const result = toExternalResult({
    id: "knowledge:delivery",
    kind: "knowledge",
    status: "ok",
    judge: {
      grounding: { kind: "kb" },
      goldenAgreement: {
        faithful: true,
        score: 1,
        reason: "ok",
        judgeAgreement: 0.67,
        judgeSuccessfulAttempts: 3,
        judgeDisagreement: false,
      },
    },
    rounds: [{ reply: { content: "3-5 天" } }],
  });
  assert.equal(result.judgeAgreement, 0.67);
  assert.equal(result.judgeSuccessfulAttempts, 3);
  assert.equal("judgeDisagreement" in result, false);
});

test("compareSummaryWithRecord：逐字段核对库内 summary", () => {
  const local = summarizeExternalResults([
    {
      answerVerdict: "correct",
      judgeAgreement: 1,
      judgeSuccessfulAttempts: 3,
    },
    { answerVerdict: "judge_error", judgeErrorKind: "timeout" },
  ]);
  const record = {
    total: 2,
    correct: 1,
    incomplete: 0,
    incorrect: 0,
    referenceGap: 0,
    kbGapCount: 0,
    missingReference: 0,
    answerCompleteness: 1,
    groundedCorrectRate: 1,
    referenceGapRate: 0,
    judgeError: 1,
    accuracy: 1,
    judgedCases: 1,
    coverage: 0.5,
    judgeErrorRate: 0.5,
    judgeErrorKinds: [{ kind: "timeout", count: 1 }],
    judgeAgreement: 1,
    judgeAgreementMeasured: 1,
    judgeDisagreement: 0,
    scope: "full",
    selectedCaseCount: null,
  };

  assert.deepEqual(compareSummaryWithRecord(local, record), {
    ok: true,
    mismatches: [],
  });

  const mismatch = compareSummaryWithRecord(local, {
    ...record,
    judgeAgreement: 0.9,
  });
  assert.equal(mismatch.ok, false);
  assert.deepEqual(
    mismatch.mismatches.map((item) => item.field),
    ["judgeAgreement"],
  );
});

// ── 动作用例 · LLM 用户模拟器 ─────────────────────────────────────────

const ACTION_SLOTS = {
  redeemCode: "WELCOME2026",
  contactPhone: "09171234567",
  createAddressProvince: "Cebu",
  createAddressCityEn: "Cebu City",
  createAddressBarangay: "Lahug",
  createAddressFull: "Cebu City, Lahug, JY Square Mall 3F Unit 302",
  createAddressPostcode: "6000",
  withdrawAmount: "200",
  withdrawAccount: "123456789012",
  withdrawAccountName: "Maria Santos",
};

function actionReply(content) {
  return {
    outcome: "reply",
    reply: { messageId: "m-1", content, metaKind: "text", sources: [] },
  };
}

function actionConfirm(overrides = {}) {
  return {
    outcome: "confirm",
    reply: null,
    confirm: {
      action: "create_address",
      title: "确认新增收货地址",
      fields: ["Cebu City"],
      needsOtp: false,
      ...overrides,
    },
  };
}

function makeActionRuntime(simulator, judgeTask = async () => ({ verdict: "unsolved", score: 0 })) {
  const simulatorCalls = [];
  return {
    simulatorCalls,
    runtime: {
      fixtureSets: [{ slots: ACTION_SLOTS }],
      admin: {
        async simulateUserTurn(input) {
          simulatorCalls.push(input);
          return simulator(input, simulatorCalls.length);
        },
        judgeTask,
      },
      logger: { log: () => {}, warn: () => {}, error: () => {} },
    },
  };
}

function makeActionSession(responses) {
  const questions = [];
  let index = 0;
  return {
    questions,
    async send(question) {
      questions.push(question);
      const response = responses[Math.min(index, responses.length - 1)];
      index += 1;
      return {
        question,
        latencyMs: 1,
        repliedAt: new Date().toISOString(),
        events: [],
        ...(typeof response === "function" ? response(question) : response),
      };
    },
  };
}

const CREATE_ADDRESS_CASE = {
  id: "action:create_address",
  kind: "action",
  action: "create_address",
  turns: ["帮我新增一个宿务的收货地址"],
  verify: { kind: "address_created", city: "Cebu" },
  expectConfirm: true,
};

test("runActionCase：模拟器按 facts 跟进，出确认卡即停并记录留痕", async () => {
  const { runtime, simulatorCalls } = makeActionRuntime(() => ({
    reply: "Cebu City",
    stop: false,
    vendor: "deepseek",
    model: "deepseek-chat",
    promptVersion: "user-sim-v1",
  }));
  const session = makeActionSession([
    actionReply("请问新的城市是？"),
    actionConfirm(),
  ]);
  const result = await runActionCase(runtime, CREATE_ADDRESS_CASE, session);

  assert.equal(simulatorCalls.length, 1);
  assert.equal(simulatorCalls[0].action, "create_address");
  assert.equal(simulatorCalls[0].facts.newAddress.city, "Cebu City");
  assert.equal(JSON.stringify(simulatorCalls[0]).includes("address_created"), false);
  assert.deepEqual(simulatorCalls[0].history, [
    { role: "user", content: "帮我新增一个宿务的收货地址" },
    { role: "assistant", content: "请问新的城市是？" },
  ]);
  assert.equal(result.status, "ok");
  assert.deepEqual(result.simulator, {
    vendor: "deepseek",
    model: "deepseek-chat",
    promptVersion: "user-sim-v1",
    stopReason: "confirm_card",
    turns: 1,
  });
  assert.equal(result.rounds[0].source, "scripted");
  assert.equal(result.rounds[1].source, "simulator");
  assert.equal(result.rounds[1].followUp, true);
  assert.equal(session.questions[1], "Cebu City");
  assert.equal(result.judge.pass, true);
});

test("runActionCase：初始 scripted turns 已出确认卡时不调用模拟器", async () => {
  const { runtime, simulatorCalls } = makeActionRuntime(() => {
    throw new Error("不应调用模拟器");
  });
  const session = makeActionSession([actionConfirm()]);
  const result = await runActionCase(runtime, CREATE_ADDRESS_CASE, session);
  assert.equal(simulatorCalls.length, 0);
  assert.equal(result.rounds.length, 1);
  assert.equal(result.rounds[0].source, "scripted");
  assert.equal(result.simulator.stopReason, "confirm_card");
  assert.equal(result.simulator.turns, 0);
  assert.equal(result.simulator.model, null);
});

test("runActionCase：模拟器输出 STOP 即停，不再发正则兜底同意轮", async () => {
  const { runtime } = makeActionRuntime(() => ({
    reply: null,
    stop: true,
    vendor: "deepseek",
    model: "deepseek-chat",
    promptVersion: "user-sim-v1",
  }));
  const session = makeActionSession([
    actionReply("信息都齐了，请确认是否保存这个地址？"),
  ]);
  const result = await runActionCase(runtime, CREATE_ADDRESS_CASE, session);
  assert.equal(session.questions.length, 1);
  assert.equal(result.simulator.stopReason, "simulator_stop");
  assert.equal(result.simulator.turns, 0);
  assert.equal(result.simulator.model, "deepseek-chat");
  assert.equal(result.judge.pass, false);
});

test("runActionCase：模拟器达到轮数上限记 max_steps", async () => {
  const { runtime } = makeActionRuntime((_input, count) => ({
    reply: `补充信息 ${count}`,
    stop: false,
    vendor: "deepseek",
    model: "deepseek-chat",
    promptVersion: "user-sim-v1",
  }));
  const session = makeActionSession([
    actionReply("还差一些信息，请继续补充"),
  ]);
  const result = await runActionCase(runtime, CREATE_ADDRESS_CASE, session);
  assert.equal(result.simulator.stopReason, "max_steps");
  assert.equal(result.simulator.turns, ACTION_MAX_FOLLOW_UP_STEPS);
  assert.equal(session.questions.length, 1 + ACTION_MAX_FOLLOW_UP_STEPS);
  assert.equal(result.judge.pass, false);
});

test("runActionCase：模拟器调用失败显式报错且不回退正则", async () => {
  const { runtime } = makeActionRuntime(() => {
    throw new Error("503 User simulator is unavailable");
  });
  const session = makeActionSession([
    actionReply("信息都齐了，请确认是否保存这个地址？"),
  ]);
  await assert.rejects(
    () => runActionCase(runtime, CREATE_ADDRESS_CASE, session),
    (error) => {
      assert.match(error.message, /用户模拟器调用失败/);
      assert.equal(error.partialResult.simulator.stopReason, "simulator_error");
      assert.match(error.partialResult.simulator.error, /503/);
      assert.equal(error.partialResult.rounds.length, 1);
      return true;
    },
  );
  assert.equal(session.questions.length, 1);
});

test("runActionCase：返回格式无效/空回复/重复上一句用户消息记 simulator_error 或 stalled", async () => {
  {
    const { runtime } = makeActionRuntime(() => ({ reply: "x" }));
    const session = makeActionSession([actionReply("请告诉我城市")]);
    await assert.rejects(
      () => runActionCase(runtime, CREATE_ADDRESS_CASE, session),
      (error) => {
        assert.equal(error.partialResult.simulator.stopReason, "simulator_error");
        return true;
      },
    );
  }
  {
    const { runtime } = makeActionRuntime(() => ({
      reply: "   ",
      stop: false,
      vendor: "deepseek",
      model: "deepseek-chat",
      promptVersion: "user-sim-v1",
    }));
    const session = makeActionSession([actionReply("请告诉我城市")]);
    await assert.rejects(
      () => runActionCase(runtime, CREATE_ADDRESS_CASE, session),
      (error) => {
        assert.equal(error.partialResult.simulator.stopReason, "simulator_stalled");
        assert.match(error.partialResult.simulator.error, /空回复/);
        return true;
      },
    );
  }
  {
    const loopCase = { ...CREATE_ADDRESS_CASE, turns: ["再试一次"] };
    const { runtime } = makeActionRuntime(() => ({
      reply: "再试一次",
      stop: false,
      vendor: "deepseek",
      model: "deepseek-chat",
      promptVersion: "user-sim-v1",
    }));
    const session = makeActionSession([actionReply("请问需要什么帮助？")]);
    await assert.rejects(
      () => runActionCase(runtime, loopCase, session),
      (error) => {
        assert.equal(error.partialResult.simulator.stopReason, "simulator_stalled");
        assert.match(error.partialResult.simulator.error, /重复/);
        return true;
      },
    );
    assert.equal(session.questions.length, 1);
  }
});

test("runActionCase：缺必填事实时在开跑前显式报准备错误", async () => {
  const { runtime, simulatorCalls } = makeActionRuntime(() => {
    throw new Error("不应调用模拟器");
  });
  runtime.fixtureSets = [{ slots: { ...ACTION_SLOTS, contactPhone: "" } }];
  const session = makeActionSession([actionReply("请问联系人是谁？")]);
  await assert.rejects(
    () => runActionCase(runtime, CREATE_ADDRESS_CASE, session),
    /用户模拟输入准备失败：用户模拟事实缺失：create_address\.contactPhone/,
  );
  assert.equal(session.questions.length, 0);
  assert.equal(simulatorCalls.length, 0);
});

test("isQuotaReply：中英文兜底话术都要识别", () => {
  // 线上真出现的英文原文（2026-12-14 运行里漏判，被当成正常回答记 ok）
  assert.equal(
    isQuotaReply(
      "This conversation has reached the AI usage limit. Please try again later, or leave a message and our team will follow up.",
    ),
    true,
  );
  assert.equal(
    isQuotaReply("本次对话已达到 AI 使用上限，请稍后再试，或留言由人工跟进。"),
    true,
  );
  assert.equal(
    isQuotaReply("This conversation has reached the session AI token limit."),
    true,
  );
  // 正常回答里提到「用量」不算配额兜底
  assert.equal(isQuotaReply("您今天的积分余额为 0，可以查看使用记录。"), false);
});
