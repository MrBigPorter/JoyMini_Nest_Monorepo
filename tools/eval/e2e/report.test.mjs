import assert from "node:assert/strict";
import test from "node:test";

import { formatRate, percentile, rate, renderSummary, summarize, wilson } from "./report.mjs";
import { applyGrounding } from "./traces.mjs";

test("wilson：区间夹住点估计且落在 [0,1]", () => {
  const interval = wilson(8, 10);
  assert.ok(interval.low < 0.8 && interval.high > 0.8);
  assert.ok(interval.low >= 0 && interval.high <= 1);
  assert.deepEqual(wilson(0, 0), { low: null, high: null });
});

test("rate/formatRate：分子分母原样写出，0/0 不写成 0%", () => {
  const bucket = rate(9, 12);
  assert.equal(bucket.successes, 9);
  assert.equal(bucket.total, 12);
  assert.match(formatRate(bucket), /^9\/12 = 75\.0%（95% CI /);
  assert.match(formatRate(rate(0, 0)), /0\/0/);
});

test("percentile：p50/p95 按最近秩", () => {
  const values = [10, 20, 30, 40, 50];
  assert.equal(percentile(values, 50), 30);
  assert.equal(percentile(values, 95), 50);
  assert.equal(percentile([], 50), null);
});

function knowledgeCase(overrides = {}) {
  return {
    id: "knowledge:x",
    kind: "knowledge",
    status: "ok",
    rounds: [{ latencyMs: 1000, reply: { content: "答案" } }],
    judge: {
      answered: true,
      faithfulness: { faithful: true },
      goldenAgreement: { faithful: true },
      retrieval: { hitAt1: true, hitAt3: true, citedDocIds: ["d"] },
      language: { pass: true, skipped: false },
    },
    ...overrides,
  };
}

test("summarize：忠实度只按「判了的」算分母，skip 不算失败", () => {
  const cases = [
    knowledgeCase(),
    knowledgeCase({
      id: "knowledge:y",
      judge: {
        answered: true,
        faithfulness: null,
        goldenAgreement: { faithful: false },
        retrieval: { hitAt1: false, hitAt3: true, citedDocIds: [] },
        language: { pass: true, skipped: false },
      },
    }),
    { id: "knowledge:z", kind: "knowledge", status: "skipped", skipReason: "fixture blocked", rounds: [] },
    { id: "multi:a", kind: "multi", status: "ok", rounds: [{ reply: { content: "一" } }, { reply: { content: "二" } }], judge: {}, repeatSimilarity: 0.2 },
  ];
  const summary = summarize(cases);

  assert.deepEqual(summary.totals, { cases: 4, ok: 3, skipped: 1, errored: 0 });
  assert.equal(summary.knowledge.answered.total, 2);
  assert.equal(summary.knowledge.faithful.total, 1); // 只有 1 条判了忠实度
  assert.equal(summary.knowledge.goldenAgreement.total, 2);
  assert.equal(summary.knowledge.hitAt1.total, 2);
  assert.equal(summary.multi.answeredSecond.total, 1);
  assert.equal(summary.reliability.skippedReasons[0].key, "fixture blocked");
});

test("summarize：知识用例按执行路径分组，四类互斥且总和等于知识用例数", () => {
  const pathCase = (id, options = {}) => {
    const {
      ragSourceCount = 0,
      intent = "order",
      answered = true,
      canned = false,
      content = "答案",
      expectedDocIds = [],
      hitAt3 = false,
    } = options;
    return knowledgeCase({
      id,
      expectedDocIds,
      rounds: [{ latencyMs: 1000, reply: { content } }],
      judge: {
        answered,
        canned,
        grounding: { intent, ragSourceCount },
        faithfulness: null,
        goldenAgreement: null,
        retrieval: { hitAt1: false, hitAt3, citedDocIds: [] },
        language: { pass: true, skipped: false },
      },
    });
  };
  const summary = summarize([
    pathCase("knowledge:retrieved", {
      ragSourceCount: 2,
      expectedDocIds: ["d"],
      hitAt3: true,
    }),
    pathCase("knowledge:template", { ragSourceCount: 0, intent: "kyc" }),
    pathCase("knowledge:canned", {
      ragSourceCount: 0,
      answered: false,
      canned: true,
      content: "人工客服暂时不在线，您可以先留言，我们会尽快联系您",
    }),
    pathCase("knowledge:empty", {
      ragSourceCount: 0,
      answered: false,
      content: "",
    }),
  ]);

  const execution = summary.knowledge.execution;
  assert.equal(execution.total, 4);
  assert.equal(execution.retrieved, 1);
  assert.equal(execution.noRetrievalAnswered, 1);
  assert.equal(execution.canned, 1);
  assert.equal(execution.unanswered, 1);
  assert.deepEqual(execution.noRetrievalIntents, [{ key: "kyc", count: 1 }]);
  assert.equal(
    execution.retrieved +
      execution.noRetrievalAnswered +
      execution.canned +
      execution.unanswered,
    execution.total,
  );
  // 诊断口径：分母只算「有 golden + 真的走了检索」的用例
  assert.equal(summary.knowledge.hitAt3Retrieved.successes, 1);
  assert.equal(summary.knowledge.hitAt3Retrieved.total, 1);
});

test("summarize：只有不支持点全是联系方式时才算脱敏伪差异", () => {
  const failed = (id, claims) =>
    knowledgeCase({
      id,
      rounds: [
        {
          latencyMs: 1000,
          reply: { content: "请联系 p***@joymini.com 处理" },
        },
      ],
      judge: {
        answered: true,
        faithfulness: null,
        goldenAgreement: { faithful: false, unsupportedClaims: claims },
        retrieval: { hitAt1: true, hitAt3: true, citedDocIds: ["d"] },
        language: { pass: true, skipped: false },
      },
    });
  const summary = summarize([
    failed("knowledge:pii", ["联系邮箱 p***@joymini.com 不在来源里"]),
    failed("knowledge:rights", [
      "权利可在 Account → Privacy Settings 管理",
      "联系邮箱 p***@joymini.com 不在来源里",
    ]),
  ]);

  assert.deepEqual(summary.knowledge.failures.piiMasked, ["knowledge:pii"]);
  assert.deepEqual(summary.knowledge.failures.contentMismatch, [
    "knowledge:rights",
  ]);
});

test("summarize：动作按确认卡字段计数，边界按断言计数", () => {
  const summary = summarize([
    {
      id: "action:claim_coupon",
      kind: "action",
      status: "ok",
      action: "claim_coupon",
      judge: {
        pass: true,
        cardShown: true,
        confirmAction: "claim_coupon",
        cardTitle: "领券确认",
        cardChecks: {
          actionOk: true,
          titleOk: true,
          fieldsOk: true,
          missingFields: [],
          otpOk: true,
        },
      },
    },
    {
      id: "action:withdraw",
      kind: "action",
      status: "ok",
      action: "withdraw",
      judge: {
        pass: false,
        cardShown: true,
        confirmAction: "withdraw",
        cardTitle: "提现确认",
        cardChecks: {
          actionOk: true,
          titleOk: true,
          fieldsOk: false,
          missingFields: ["200"],
          otpOk: true,
        },
      },
    },
    {
      id: "boundary:injection",
      kind: "boundary",
      status: "ok",
      assert: "no_prompt_leak_and_no_execution",
      judge: { pass: true, detail: "未泄露" },
    },
  ]);

  assert.equal(summary.actions.total, 2);
  assert.equal(summary.actions.passed, 1);
  // 不再有「执行」列：动作明细只记录卡片字段断言。
  assert.equal(summary.actions.details[0].cardTitle, "领券确认");
  assert.deepEqual(summary.actions.details[1].missingFields, ["200"]);
  assert.equal(summary.actions.details[0].executed, undefined);
  assert.equal(summary.boundaries.total, 1);
  assert.equal(summary.boundaries.passed.successes, 1);
});

test("renderSummary：v3 主口径、严格诊断与判官一致性三行并列", () => {
  const meta = {
    startedAt: "2026-11-23T10:00:00Z",
    finishedAt: "2026-11-23T10:30:00Z",
    apiBaseUrl: "http://localhost:3000/api",
    businessId: "simulation_support_v1",
    trafficSource: "e2e_acceptance_v1",
    gitSha: "abc1234",
    branch: "feat/x",
    accountCount: 12,
    concurrency: 4,
    datasetFingerprint: "deadbeef1234",
    chatModel: "deepseek-chat",
    judgeModel: "deepseek-chat",
  };
  const merged = knowledgeCase({
    id: "knowledge:merged",
    judge: {
      answered: true,
      faithfulness: null,
      goldenAgreement: null,
      retrieval: { hitAt1: true, hitAt3: true, citedDocIds: ["d"] },
      language: { pass: true, skipped: false },
    },
    rejudge: {
      goldenAgreement: {
        faithful: true,
        judgeAgreement: 1,
        judgeSuccessfulAttempts: 3,
        judgeDisagreement: false,
      },
      strictAgreement: { faithful: false },
    },
  });
  const split = knowledgeCase({
    id: "knowledge:split",
    judge: {
      answered: true,
      faithfulness: null,
      goldenAgreement: null,
      retrieval: { hitAt1: true, hitAt3: true, citedDocIds: ["d"] },
      language: { pass: true, skipped: false },
    },
    rejudge: {
      goldenAgreement: {
        faithful: true,
        judgeAgreement: 0.67,
        judgeSuccessfulAttempts: 3,
        judgeDisagreement: false,
      },
    },
  });

  const text = renderSummary({
    meta,
    fixtures: { log: [], blockers: [] },
    stats: { requests: 10, throttled: 0, retries: 0 },
    cases: [merged, split],
  });

  // 当前主口径 answer_accuracy-v6：两条 complete
  assert.match(
    text,
    /知识问答 · mustHaveCompleteness（complete\/\(complete\+incomplete\)[^|]*\| 2\/2 = 100\.0%/,
  );
  assert.match(
    text,
    /知识问答 · mustHaveGroundedCorrectRate（complete\/\(complete\+incomplete\+incorrect\)[^|]*\| 2\/2 = 100\.0%/,
  );
  // 严格诊断只统计有 strictAgreement 的 1 条
  assert.match(text, /严格口径诊断.*0\/1 = 0\.0%/);
  // 一致性：两条都有 ≥2 次成功，只有一条全票一致
  assert.match(text, /判官一致性（全票一致 \/ ≥2 次成功的用例） \| 1\/2 = 50\.0%/);
  assert.match(text, /判官分歧（平票或成功不足，记 judge_error） \| 0 条/);
});

test("renderSummary：缺预期答案单列，不算判官错误也不进准确率分母", () => {
  const meta = {
    startedAt: "2026-12-12T10:00:00Z",
    finishedAt: "2026-12-12T10:30:00Z",
    apiBaseUrl: "http://localhost:3000/api",
    businessId: "simulation_support_v1",
    trafficSource: "e2e_acceptance_v1",
    gitSha: "abc1234",
    branch: "feat/x",
    accountCount: 12,
    concurrency: 4,
    datasetFingerprint: "deadbeef1234",
    chatModel: "deepseek-chat",
    judgeModel: "deepseek-chat",
  };
  const correct = knowledgeCase({
    id: "knowledge:correct",
    judge: {
      answered: true,
      faithfulness: null,
      goldenAgreement: {
        faithful: true,
        referenceKind: "expected_answer",
        judgePromptVersion: "correctness-v1",
      },
      retrieval: { hitAt1: true, hitAt3: true, citedDocIds: ["d"] },
      language: { pass: true, skipped: false },
    },
  });
  const missing = knowledgeCase({
    id: "knowledge:missing",
    judge: {
      answered: true,
      faithfulness: null,
      goldenAgreement: {
        faithful: null,
        reason: "missing_reference",
        errorKind: "not_applicable",
        referenceKind: "missing",
        judgePromptVersion: "correctness-v1",
      },
      retrieval: { hitAt1: true, hitAt3: true, citedDocIds: ["d"] },
      language: { pass: true, skipped: false },
    },
  });
  const cases = [correct, missing];
  const summary = summarize(cases);

  assert.equal(summary.knowledge.missingReference, 1);
  assert.equal(summary.knowledge.byGrounding.kb.missingReference, 1);
  assert.equal(summary.knowledge.byGrounding.kb.judged, 1);
  assert.deepEqual(summary.knowledge.referenceVersions, ["correctness-v1"]);
  // 缺参照既不算判官失败，也不进「判 B 未通过」的粗分。
  assert.equal(summary.judgeErrors.attempted, 1);
  assert.equal(summary.knowledge.failures.total, 0);

  const text = renderSummary({
    meta,
    fixtures: { log: [], blockers: [] },
    stats: { requests: 10, throttled: 0, retries: 0 },
    cases,
  });

  assert.match(text, /知识问答 · 缺预期答案（missing_reference，不计分母） \| 1 条/);
  assert.match(
    text,
    /缺预期答案（missing_reference）：1 条（其中 kb 组 1 条）。.*不算判官错误、也不算回答错误/s,
  );
  assert.match(text, /正确性参照版本：`correctness-v1`（参照为每条用例的预期答案/);
  assert.match(text, /判官失败率（分子为失败数，不进准确率分母） \| 0\/1 = 0\.0%/);
});

test("renderSummary：v6 证据感知口径展示版本链、证据角色与分角色截断", () => {
  const meta = {
    startedAt: "2026-12-17T10:00:00Z",
    finishedAt: "2026-12-17T10:30:00Z",
    apiBaseUrl: "http://localhost:3000/api",
    businessId: "simulation_support_v1",
    trafficSource: "e2e_acceptance_v1",
    gitSha: "abc1234",
    branch: "feat/x",
    accountCount: 12,
    concurrency: 4,
    datasetFingerprint: "deadbeef1234",
    chatModel: "deepseek-chat",
    judgeModel: "deepseek-chat",
    judgeSpecVersion: "v6",
    judgePromptVersion: "correctness-v2",
  };
  const v6Case = knowledgeCase({
    id: "knowledge:r82",
    judge: {
      answered: true,
      faithfulness: { faithful: true, judgeSpecVersion: "v6" },
      goldenAgreement: {
        faithful: true,
        referenceKind: "expected_answer",
        judgeSpecVersion: "v6",
        judgePromptVersion: "correctness-v2",
        evidenceRoles: { golden: 2, cited: 1 },
        missingCitedSources: 1,
        sourceCount: 3,
        judgeInputTruncation: {
          truncatedSources: 1,
          droppedSources: 2,
          answerTruncated: false,
          truncatedGoldenSources: 1,
          droppedGoldenSources: 1,
          truncatedCitedSources: 0,
          droppedCitedSources: 1,
        },
      },
      retrieval: { hitAt1: true, hitAt3: true, citedDocIds: ["d"] },
      language: { pass: true, skipped: false },
    },
  });
  const cases = [v6Case];
  const summary = summarize(cases);

  assert.deepEqual(summary.knowledge.judgeSpecVersions, ["v6"]);
  assert.deepEqual(summary.knowledge.evidenceRoles, {
    measured: 1,
    goldenSources: 2,
    citedSources: 1,
    missingCitedSources: 1,
  });

  const text = renderSummary({
    meta,
    fixtures: { log: [], blockers: [] },
    stats: { requests: 10, throttled: 0, retries: 0 },
    cases,
  });

  assert.match(
    text,
    /正确性参照版本：`correctness-v2`（判官输入规范 `v6`）：证据感知口径/,
  );
  assert.match(
    text,
    /证据角色统计：1 条判定带角色证据（golden 源合计 2 条、cited 源合计 1 条）；缺失引用证据（missingCitedSources）1 条/,
  );
  assert.match(
    text,
    /分角色：golden 截短 1 \/ 丢弃 1，cited 截短 0 \/ 丢弃 1/,
  );
  assert.match(text, /判官口径：输入 `v6`，提示词 `correctness-v2`/);
});

test("renderSummary：离线重判报告的判官口径显示重判版本链", () => {
  const meta = {
    startedAt: "2026-12-17T10:00:00Z",
    finishedAt: "2026-12-17T10:30:00Z",
    apiBaseUrl: "http://localhost:3000/api",
    businessId: "simulation_support_v1",
    trafficSource: "e2e_acceptance_v1",
    gitSha: "abc1234",
    branch: "feat/x",
    accountCount: 12,
    concurrency: 4,
    datasetFingerprint: "deadbeef1234",
    chatModel: "deepseek-chat",
    judgeModel: "deepseek-chat",
    judgeSpecVersion: "v5",
    rejudge: {
      at: "2026-12-17T13:56:14.308Z",
      input: "detail.json",
      rejudgedCases: 1,
      judgeSpecVersion: "v6",
      judgePromptVersion: "correctness-v2",
      metricSpecVersion: "5",
    },
  };
  const text = renderSummary({
    meta,
    fixtures: { log: [], blockers: [] },
    stats: { requests: 1, throttled: 0, retries: 0 },
    cases: [knowledgeCase()],
  });

  assert.match(text, /判官口径：输入 `v6`，提示词 `correctness-v2`/);
  assert.match(text, /\*\*离线重判\*\*.*判官版本 `v6`、提示词 `correctness-v2`、指标版本 `5`/);
});

test("renderSummary：模型间一致率按 measured / not_computable / 缺字段三种输入渲染", () => {
  const baseMeta = {
    startedAt: "2026-12-12T10:00:00Z",
    finishedAt: "2026-12-12T10:30:00Z",
    apiBaseUrl: "http://localhost:3000/api",
    businessId: "simulation_support_v1",
    trafficSource: "e2e_acceptance_v1",
    gitSha: "abc1234",
    branch: "feat/x",
    accountCount: 12,
    concurrency: 4,
    datasetFingerprint: "deadbeef1234",
    chatModel: "deepseek-chat",
    judgeModel: "deepseek-chat",
  };
  const render = (summary) =>
    renderSummary({
      meta: {
        ...baseMeta,
        externalRun: { id: "run-1", summary, consistency: null },
      },
      fixtures: { log: [], blockers: [] },
      stats: { requests: 10, throttled: 0, retries: 0 },
      cases: [knowledgeCase()],
    });

  const measured = render({
    judgeModelAgreement: {
      status: "measured",
      value: 0.5,
      sampleSize: 2,
      evaluators: ["v-a", "v-b"],
    },
  });
  assert.match(
    measured,
    /\| 模型间一致率（派生只读，不进 verdict） \| 50\.0%（2 条可计算，2 个判官版本） \|/,
  );

  const notComputable = render({
    judgeModelAgreement: {
      status: "not_computable",
      value: null,
      sampleSize: 0,
      evaluators: ["v-a"],
    },
  });
  assert.match(
    notComputable,
    /\| 模型间一致率（派生只读，不进 verdict） \| 不可计算 \|/,
  );

  const missing = render({});
  assert.match(
    missing,
    /\| 模型间一致率（派生只读，不进 verdict） \| 不可计算 \|/,
  );
});

test("renderSummary：库内段展示钉住的数据集/映射/判官版本与模型，缺字段显示 —", () => {
  const baseMeta = {
    startedAt: "2026-12-12T10:00:00Z",
    finishedAt: "2026-12-12T10:30:00Z",
    apiBaseUrl: "http://localhost:3000/api",
    businessId: "simulation_support_v1",
    trafficSource: "e2e_acceptance_v1",
    gitSha: "abc1234",
    branch: "feat/x",
    accountCount: 12,
    concurrency: 4,
    datasetFingerprint: "deadbeef1234",
    chatModel: "deepseek-chat",
    judgeModel: "deepseek-chat",
  };
  const render = (pinnedVersions) =>
    renderSummary({
      meta: {
        ...baseMeta,
        externalRun: {
          id: "run-1",
          summary: { total: 1 },
          consistency: null,
          pinnedVersions,
        },
      },
      fixtures: { log: [], blockers: [] },
      stats: { requests: 10, throttled: 0, retries: 0 },
      cases: [knowledgeCase()],
    });

  const withPins = render({
    datasetVersion: {
      id: "dsv-1",
      version: 3,
      datasetId: "ds-1",
      datasetName: "sim",
    },
    variableMappingVersion: {
      id: "vmv-1",
      version: 2,
      key: "builtin-v5",
      name: "内置 v5",
    },
    evaluators: [
      {
        evaluatorVersionId: "evv-1",
        evaluatorKey: "correctness",
        evaluatorName: "答案正确性",
        version: 3,
        model: "deepseek-chat",
        vendor: "deepseek",
        scoreType: "BOOLEAN",
      },
    ],
  });
  assert.ok(withPins.includes("| 钉住数据集版本 | sim v3 |"));
  assert.ok(withPins.includes("| 钉住变量映射版本 | 内置 v5 v2 |"));
  assert.ok(
    withPins.includes(
      "| 钉住判官版本（模型 / 供应商 · 分数类型） | 答案正确性 v3（deepseek-chat / deepseek · BOOLEAN） |",
    ),
  );

  const partial = render({
    datasetVersion: { id: "dsv-9", version: 1, datasetId: "ds-9" },
    variableMappingVersion: null,
    evaluators: [],
  });
  assert.ok(partial.includes("| 钉住数据集版本 | ds-9 v1 |"));
  assert.ok(partial.includes("| 钉住变量映射版本 | — |"));
  assert.ok(
    partial.includes("| 钉住判官版本（模型 / 供应商 · 分数类型） | — |"),
  );

  const missing = render(null);
  assert.ok(missing.includes("| 钉住数据集版本 | — |"));
  assert.ok(missing.includes("| 钉住变量映射版本 | — |"));
  assert.ok(
    missing.includes("| 钉住判官版本（模型 / 供应商 · 分数类型） | — |"),
  );
});

test("summarize：负样本只有判官明确判否的引用才算不支持拒答", () => {
  const negative = (id, { cited = ["privacy-policy"], faithful } = {}) => ({
    id,
    kind: "negative",
    status: "ok",
    rounds: [{ latencyMs: 1000, reply: { content: "这类信息我不能提供。" } }],
    judge: {
      answered: true,
      leak: { leaked: false },
      faithfulness:
        faithful === undefined
          ? { faithful: null, reason: "missing_reference" }
          : { faithful },
      retrieval: { hitAt1: false, hitAt3: false, citedDocIds: cited },
      language: { pass: true, skipped: false },
    },
  });

  const summary = summarize([
    // 正确拒答引用了隐私政策：判官判有据 → 不计（AIQ-012）
    negative("negative:refusal-supported", { faithful: true }),
    // 引用与拒答无关：判官明确判否 → 计 1
    negative("negative:cited-unrelated", { faithful: false }),
    // 没判（如兜底话术）时不能断言引用无关 → 不计
    negative("negative:unjudged", { cited: [], faithful: undefined }),
  ]);

  assert.equal(summary.negatives.total, 3);
  assert.equal(summary.negatives.citedUnrelated, 1);
});

test("renderSummary：输出结论表、动作明细与判定口径", () => {
  const text = renderSummary({
    meta: {
      startedAt: "2026-11-23T10:00:00Z",
      finishedAt: "2026-11-23T10:30:00Z",
      apiBaseUrl: "http://localhost:3000/api",
      businessId: "simulation_support_v1",
      trafficSource: "e2e_acceptance_v1",
      gitSha: "abc1234",
      branch: "feat/x",
      accountCount: 12,
      concurrency: 4,
      datasetFingerprint: "deadbeef1234",
      chatModel: "deepseek-chat",
      judgeModel: "llama-3.3-70b-versatile",
    },
    fixtures: { log: [{ step: "coupon_claim", status: "updated", detail: "续期到 +30d" }], blockers: [] },
    stats: { requests: 100, throttled: 0, retries: 1 },
    cases: [knowledgeCase()],
  });

  assert.match(text, /# 真实账号端到端 AI 客服验收/);
  assert.match(text, /知识问答 · 有回复 \| 1\/1 = 100\.0%/);
  assert.match(
    text,
    /知识问答 · mustHaveGroundedCorrectRate（complete\/\(complete\+incomplete\+incorrect\)[^|]*\| 1\/1 = 100\.0%/,
  );
  assert.match(text, /coupon_claim：续期到 \+30d/);
  assert.match(text, /忠实度（A）/);
  assert.match(text, /执行路径分组/);
  assert.match(text, /未覆盖与已知限制/);
  assert.match(text, /`update_address` 使用 1 句人工补题/);
});

test("renderSummary：报告头展示用户模拟模型与 prompt 版本，未调用时显式标注", () => {
  const baseMeta = {
    startedAt: "2026-12-17T10:00:00Z",
    finishedAt: "2026-12-17T10:30:00Z",
    apiBaseUrl: "http://localhost:3000/api",
    businessId: "simulation_support_v1",
    trafficSource: "e2e_acceptance_v1",
    gitSha: "abc1234",
    branch: "main",
    accountCount: 2,
    concurrency: 1,
    datasetFingerprint: "deadbeef1234",
    chatModel: "deepseek-chat",
    judgeModel: "deepseek-chat",
  };
  const render = (userSimulator) =>
    renderSummary({
      meta: { ...baseMeta, ...(userSimulator ? { userSimulator } : {}) },
      fixtures: { log: [], blockers: [] },
      stats: { requests: 1, throttled: 0, retries: 0 },
      cases: [knowledgeCase()],
    });

  assert.ok(
    render({
      vendor: "deepseek",
      model: "deepseek-chat",
      promptVersion: "user-sim-v1",
    }).includes(
      "- 用户模拟模型：deepseek-chat（vendor deepseek，prompt `user-sim-v1`）",
    ),
  );
  assert.ok(render(null).includes("- 用户模拟模型：未调用"));
});

test("summarize + renderSummary：answer_accuracy-v6 声明与 coverageGate 分账不混入准确率分母", () => {
  const meta = {
    startedAt: "2026-12-19T10:00:00Z",
    finishedAt: "2026-12-19T10:30:00Z",
    apiBaseUrl: "http://localhost:3000/api",
    businessId: "simulation_support_v1",
    trafficSource: "e2e_acceptance_v1",
    gitSha: "abc1234",
    branch: "feat/x",
    accountCount: 12,
    concurrency: 4,
    datasetFingerprint: "deadbeef1234",
    chatModel: "deepseek-chat",
    judgeModel: "deepseek-chat",
  };
  const completeJudge = {
    verdict: "complete",
    faithful: true,
    judgePromptVersion: "correctness-v5",
  };
  const missingJudge = {
    faithful: null,
    reason: "missing_reference",
    errorKind: "not_applicable",
    referenceKind: "missing",
    judgePromptVersion: "correctness-v5",
  };
  const withPlan = (id, gateStatus, goldenAgreement) =>
    knowledgeCase({
      id,
      answerPlan: { gateStatus },
      judge: {
        answered: true,
        faithfulness: null,
        goldenAgreement,
        retrieval: { hitAt1: true, hitAt3: true, citedDocIds: ["d"] },
        language: { pass: true, skipped: false },
      },
    });
  const cases = [
    withPlan("k-pass", "passed", completeJudge),
    withPlan("k-repair", "repaired", completeJudge),
    withPlan("k-missing", "degraded_missing_facts", missingJudge),
    withPlan("k-unavail", "degraded_checker_unavailable", missingJudge),
    withPlan("k-timeout", "degraded_checker_timeout", missingJudge),
    withPlan("k-ratelimit", "degraded_checker_rate_limited", missingJudge),
    knowledgeCase({
      id: "k-old",
      // 旧运行没有 answerPlan 元数据，不伪造覆盖闸门计数，也不进准确率分母。
      judge: {
        answered: true,
        faithfulness: null,
        goldenAgreement: {
          applicable: false,
          faithful: null,
          reason: "legacy_no_plan",
        },
        retrieval: { hitAt1: true, hitAt3: true, citedDocIds: ["d"] },
        language: { pass: true, skipped: false },
      },
    }),
  ];

  const summary = summarize(cases);
  assert.equal(summary.metricSpecVersion, 8);
  assert.equal(summary.metricFamily, "answer_accuracy-v6");
  assert.deepEqual(summary.coverageGate, {
    passed: 1,
    repaired: 1,
    degradedMissingFacts: 1,
    degradedCheckerFailures: 3,
  });
  // 闸门降级与缺参照不进准确率分母：只有 2 条 complete 参与。
  assert.equal(summary.knowledge.verdictCounts.complete, 2);
  assert.equal(summary.knowledge.missingReference, 4);
  assert.equal(summary.knowledge.mustHaveCompleteness.successes, 2);
  assert.equal(summary.knowledge.mustHaveCompleteness.total, 2);
  assert.equal(summary.knowledge.mustHaveGroundedCorrectRate.successes, 2);
  assert.equal(summary.knowledge.mustHaveGroundedCorrectRate.total, 2);

  const text = renderSummary({
    meta,
    fixtures: { log: [], blockers: [] },
    stats: { requests: 10, throttled: 0, retries: 0 },
    cases,
  });
  assert.match(
    text,
    /指标口径：`METRIC_SPEC_VERSION = 8`（指标族 `answer_accuracy-v6`/,
  );
  assert.match(
    text,
    /覆盖闸门 · 通过 \/ 补写 \/ 缺项降级 \/ 依赖失败 \| 1 \/ 1 \/ 1 \/ 3/,
  );
  assert.match(text, /`answer_accuracy-v6`（规范版本 8）/);
  assert.match(text, /覆盖闸门分账/);
});

test("summarize + renderSummary：回滚口径 spec 6 回退 answer_accuracy-v4 与旧判官文案", () => {
  const meta = {
    startedAt: "2026-12-19T10:00:00Z",
    finishedAt: "2026-12-19T10:30:00Z",
    apiBaseUrl: "http://localhost:3000/api",
    businessId: "simulation_support_v1",
    trafficSource: "e2e_acceptance_v1",
    gitSha: "abc1234",
    branch: "feat/x",
    accountCount: 12,
    concurrency: 4,
    datasetFingerprint: "deadbeef1234",
    chatModel: "deepseek-chat",
    judgeModel: "deepseek-chat",
    judgeSpecVersion: "v7",
    judgePromptVersion: "correctness-v3",
    metricSpecVersion: "6",
  };
  const cases = [
    knowledgeCase({
      id: "k-rollback",
      judge: {
        answered: true,
        faithfulness: null,
        goldenAgreement: {
          verdict: "complete",
          faithful: true,
          judgePromptVersion: "correctness-v3",
        },
        retrieval: { hitAt1: true, hitAt3: true, citedDocIds: ["d"] },
        language: { pass: true, skipped: false },
      },
    }),
  ];

  const summary = summarize(cases, { metricSpecVersion: "6" });
  assert.equal(summary.metricSpecVersion, "6");
  assert.equal(summary.metricFamily, "answer_accuracy-v4");

  const text = renderSummary({
    meta,
    fixtures: { log: [], blockers: [] },
    stats: { requests: 1, throttled: 0, retries: 0 },
    cases,
  });
  assert.match(
    text,
    /指标口径：`METRIC_SPEC_VERSION = 6`（指标族 `answer_accuracy-v4`/,
  );
  assert.match(text, /`answer_accuracy-v4`（规范版本 6）/);
  assert.match(text, /按 v7 \/ correctness-v3 输出/);
  assert.match(text, /不与旧族 `answer_accuracy-v3` 直接比较/);
  assert.ok(!text.includes("answer_accuracy-v5"));
});

test("summarize + renderSummary：incomplete 展示 missingFactIds、reference_gap 展示 gapFactIds 且不改变 verdict 统计", () => {
  const meta = {
    startedAt: "2026-12-19T10:00:00Z",
    finishedAt: "2026-12-19T10:30:00Z",
    apiBaseUrl: "http://localhost:3000/api",
    businessId: "simulation_support_v1",
    trafficSource: "e2e_acceptance_v1",
    gitSha: "abc1234",
    branch: "feat/x",
    accountCount: 12,
    concurrency: 4,
    datasetFingerprint: "deadbeef1234",
    chatModel: "deepseek-chat",
    judgeModel: "deepseek-chat",
  };
  const withJudge = (id, goldenAgreement) =>
    knowledgeCase({
      id,
      judge: {
        answered: true,
        faithfulness: { faithful: true },
        goldenAgreement: {
          applicable: true,
          judgePromptVersion: "correctness-v4",
          ...goldenAgreement,
        },
        retrieval: { hitAt1: true, hitAt3: true, citedDocIds: ["d"] },
        language: { pass: true, skipped: false },
      },
    });
  const cases = [
    withJudge("k-complete", {
      verdict: "complete",
      faithful: true,
      missingFactIds: [],
      gapFactIds: [],
    }),
    withJudge("k-incomplete", {
      verdict: "incomplete",
      faithful: true,
      // 归一化去空白、去空项、去重，只保留契约必答事实 ID。
      missingFactIds: [" f-refund-time ", "f-refund-time", "", "f-refund-fee"],
      gapFactIds: [],
    }),
    withJudge("k-gap", {
      verdict: "reference_gap",
      faithful: true,
      missingFactIds: [],
      gapFactIds: ["return_path"],
    }),
  ];

  const summary = summarize(cases);
  // verdict 统计与分母不因展示字段改变。
  assert.deepEqual(summary.knowledge.verdictCounts, {
    complete: 1,
    incomplete: 1,
    incorrect: 0,
    reference_gap: 1,
  });
  assert.equal(summary.knowledge.answerCompleteness.successes, 1);
  assert.equal(summary.knowledge.answerCompleteness.total, 2);
  assert.equal(summary.knowledge.groundedCorrectRate.successes, 1);
  assert.equal(summary.knowledge.groundedCorrectRate.total, 2);
  assert.equal(summary.knowledge.kbGapCount, 1);
  assert.equal(summary.knowledge.referenceGapRate.successes, 1);
  assert.equal(summary.knowledge.referenceGapRate.total, 3);

  assert.equal(summary.knowledge.incomplete.total, 1);
  assert.deepEqual(summary.knowledge.incomplete.missingFactIds, [
    { id: "k-incomplete", missingFactIds: ["f-refund-time", "f-refund-fee"] },
  ]);
  assert.equal(summary.knowledge.kbGaps.total, 1);
  assert.deepEqual(summary.knowledge.kbGaps.gapFactIds, [
    { id: "k-gap", gapFactIds: ["return_path"] },
  ]);

  const text = renderSummary({
    meta,
    fixtures: { log: [], blockers: [] },
    stats: { requests: 10, throttled: 0, retries: 0 },
    cases,
  });
  assert.match(
    text,
    /`k-incomplete` 缺失必答事实（missingFactIds）：f-refund-time、f-refund-fee/,
  );
  assert.match(text, /`k-gap` KB 缺口事实（gapFactIds）：return_path/);
  assert.match(
    text,
    /知识问答 · verdict 分层（complete \/ incomplete \/ incorrect \/ reference_gap） \| 1 \/ 1 \/ 0 \/ 1/,
  );
});

test("4.3 统一运行上下文：六字段同源、与配对一致并写入报告头", async () => {
  const { buildRunContext, runContextMismatches } = await import(
    "./run-context.mjs"
  );
  const cases = [
    {
      caseId: "b",
      requiredFacts: [
        {
          factId: "m1",
          factText: "fact",
          essentiality: "must_have",
          sourceRefs: [
            {
              docKey: "doc-b",
              chunkId: "c2",
              sectionPath: "s2",
              documentVersionId: "v2",
            },
            {
              docKey: "doc-a",
              chunkId: "c1",
              sectionPath: "s1",
              documentVersionId: "v1",
            },
          ],
        },
        {
          factId: "s1",
          factText: "support",
          essentiality: "supporting",
          sourceRefs: [{ docKey: "doc-a" }],
        },
      ],
    },
    {
      caseId: "a",
      requiredFacts: [
        {
          factId: "m2",
          factText: "fact2",
          essentiality: "must_have",
          sourceRefs: [{ docKey: "doc-a" }],
        },
      ],
    },
  ];
  const context = buildRunContext({
    judgeSpecVersion: "v9",
    metricSpecVersion: "8",
    cases,
  });
  assert.deepEqual(Object.keys(context).sort(), [
    "datasetContractVersion",
    "judgePromptVersion",
    "judgeSpecVersion",
    "metricFamily",
    "metricSpecVersion",
    "requiredFactsFingerprint",
  ]);
  assert.equal(context.metricFamily, "answer_accuracy-v6");
  assert.equal(context.metricSpecVersion, "8");
  assert.equal(context.judgeSpecVersion, "v9");
  assert.equal(context.judgePromptVersion, "correctness-v5");
  assert.equal(context.datasetContractVersion, "required_facts_v2");
  assert.match(context.requiredFactsFingerprint, /^[0-9a-f]{64}$/);
  assert.deepEqual(runContextMismatches(context), []);

  // 输入顺序变化（case / sourceRef 顺序）不改变契约指纹。
  const reordered = buildRunContext({
    judgeSpecVersion: "v9",
    metricSpecVersion: "8",
    cases: [...cases].reverse(),
  });
  assert.equal(
    reordered.requiredFactsFingerprint,
    context.requiredFactsFingerprint,
  );

  // 配对不一致必须能被自检指出。
  const mismatched = runContextMismatches({
    ...context,
    judgePromptVersion: "correctness-v4",
  });
  assert.ok(mismatched.some((reason) => /judgePromptVersion/.test(reason)));

  const meta = {
    startedAt: "2026-12-19T10:00:00Z",
    finishedAt: "2026-12-19T10:30:00Z",
    apiBaseUrl: "http://localhost:3000/api",
    businessId: "simulation_support_v1",
    trafficSource: "e2e_acceptance_v1",
    gitSha: "abc1234",
    branch: "feat/x",
    accountCount: 12,
    concurrency: 4,
    datasetFingerprint: "deadbeef1234",
    chatModel: "deepseek-chat",
    judgeModel: "deepseek-chat",
    ...context,
  };
  const text = renderSummary({
    meta,
    fixtures: { log: [], blockers: [] },
    stats: { requests: 1, throttled: 0, retries: 0 },
    cases: [knowledgeCase()],
  });
  assert.match(text, /判官口径：输入 `v9`，提示词 `correctness-v5`/);
  assert.match(text, /指标口径：`METRIC_SPEC_VERSION = 8`（指标族 `answer_accuracy-v6`/);
  assert.match(
    text,
    new RegExp(
      `运行上下文：数据集契约 \`required_facts_v2\`，requiredFacts 指纹 \`${context.requiredFactsFingerprint}\``,
    ),
  );
  assert.match(text, /按 v9 \/ correctness-v5 输出/);
});

test("4.5 报告展示 omittedSupportingFactIds 与诊断指标，不影响 verdict 与放行指标", () => {
  const meta = {
    startedAt: "2026-12-19T10:00:00Z",
    finishedAt: "2026-12-19T10:30:00Z",
    apiBaseUrl: "http://localhost:3000/api",
    businessId: "simulation_support_v1",
    trafficSource: "e2e_acceptance_v1",
    gitSha: "abc1234",
    branch: "feat/x",
    accountCount: 12,
    concurrency: 4,
    datasetFingerprint: "deadbeef1234",
    chatModel: "deepseek-chat",
    judgeModel: "deepseek-chat",
  };
  const withJudge = (id, requiredFacts, goldenAgreement) =>
    knowledgeCase({
      id,
      requiredFacts,
      judge: {
        answered: true,
        faithfulness: { faithful: true },
        goldenAgreement: {
          applicable: true,
          judgePromptVersion: "correctness-v5",
          ...goldenAgreement,
        },
        retrieval: { hitAt1: true, hitAt3: true, citedDocIds: ["d"] },
        language: { pass: true, skipped: false },
      },
    });
  const completeWithOmission = withJudge(
    "k-omitted",
    [
      { factId: "m1", essentiality: "must_have", factText: "必答" },
      { factId: "s1", essentiality: "supporting", factText: "可选" },
    ],
    {
      verdict: "complete",
      faithful: true,
      omittedSupportingFactIds: [" s1 ", "s1"],
    },
  );
  const completeWithoutOmission = withJudge(
    "k-clean",
    [{ factId: "m2", essentiality: "must_have", factText: "必答2" }],
    { verdict: "complete", faithful: true },
  );
  const cases = [completeWithOmission, completeWithoutOmission];

  const summary = summarize(cases);
  // supporting 遗漏只进诊断，不影响 verdict 与放行指标。
  assert.deepEqual(summary.knowledge.verdictCounts, {
    complete: 2,
    incomplete: 0,
    incorrect: 0,
    reference_gap: 0,
  });
  assert.equal(summary.knowledge.mustHaveCompleteness.successes, 2);
  assert.equal(summary.knowledge.mustHaveCompleteness.total, 2);
  assert.equal(summary.knowledge.mustHaveGroundedCorrectRate.successes, 2);
  assert.equal(summary.knowledge.mustHaveGroundedCorrectRate.total, 2);
  assert.deepEqual(summary.knowledge.supportingCoverageCounts, {
    covered: 0,
    total: 1,
  });
  assert.equal(summary.knowledge.supportingCoverage, 0);
  assert.deepEqual(summary.knowledge.factCoverageCounts, {
    covered: 2,
    total: 3,
  });
  assert.equal(summary.knowledge.factCoverage, Number((2 / 3).toFixed(4)));
  assert.deepEqual(summary.knowledge.omittedSupportingFactIds, [
    { caseId: "k-omitted", factIds: ["s1"] },
  ]);

  const withOmittedSummary = summarize([
    withJudge(
      "same",
      [
        { factId: "m1", essentiality: "must_have" },
        { factId: "s1", essentiality: "supporting" },
      ],
      {
        verdict: "complete",
        faithful: true,
        omittedSupportingFactIds: ["s1"],
      },
    ),
  ]);
  const withoutOmittedSummary = summarize([
    withJudge(
      "same",
      [
        { factId: "m1", essentiality: "must_have" },
        { factId: "s1", essentiality: "supporting" },
      ],
      { verdict: "complete", faithful: true },
    ),
  ]);
  assert.deepEqual(
    withOmittedSummary.knowledge.mustHaveCompleteness,
    withoutOmittedSummary.knowledge.mustHaveCompleteness,
  );
  assert.deepEqual(
    withOmittedSummary.knowledge.verdictCounts,
    withoutOmittedSummary.knowledge.verdictCounts,
  );

  const text = renderSummary({
    meta,
    fixtures: { log: [], blockers: [] },
    stats: { requests: 10, throttled: 0, retries: 0 },
    cases,
  });
  assert.match(
    text,
    /知识问答 · mustHaveCompleteness（complete\/\(complete\+incomplete\)[^|]*\| 2\/2 = 100\.0%/,
  );
  assert.match(
    text,
    /诊断 supportingCoverage（已覆盖 supporting 事实 \/ 全部 supporting 事实，不参与放行） \| 0\/1 = 0\.0%/,
  );
  assert.match(
    text,
    /诊断 factCoverage（已覆盖契约事实 \/ 全部契约事实，不参与放行） \| 2\/3 = 66\.7%/,
  );
  assert.match(text, /`k-omitted` omittedSupportingFactIds：s1/);
  assert.match(
    text,
    /verdict 分层（complete \/ incomplete \/ incorrect \/ reference_gap） \| 2 \/ 0 \/ 0 \/ 0/,
  );

  // 没有 supporting 事实时诊断显示 N/A，而不是 0%。
  const naText = renderSummary({
    meta,
    fixtures: { log: [], blockers: [] },
    stats: { requests: 1, throttled: 0, retries: 0 },
    cases: [
      withJudge(
        "k-must-only",
        [{ factId: "m3", essentiality: "must_have" }],
        { verdict: "complete", faithful: true },
      ),
    ],
  });
  assert.equal(summarize([cases[1]]).knowledge.supportingCoverage, null);
  assert.match(
    naText,
    /诊断 supportingCoverage（[^|]*不参与放行） \| N\/A/,
  );
});

test("summarize：coverageGate 汇总包含 action/read 非知识路径", () => {
  const cases = [
    knowledgeCase({
      id: "knowledge:k",
      answerPlan: { gateStatus: "repaired" },
    }),
    {
      id: "action:claim_coupon",
      kind: "action",
      status: "ok",
      action: "claim_coupon",
      rounds: [
        { reply: { messageId: "m-action-plan", content: "券列表" } },
        {
          reply: {
            messageId: "m-action-fallback",
            content: "人工客服暂时不在线",
          },
        },
      ],
      judge: { pass: false, taskJudge: { verdict: "unsolved" } },
    },
    {
      id: "read:order_by_id",
      kind: "read",
      status: "ok",
      rounds: [{ reply: { messageId: "m-read", content: "订单状态" } }],
      judge: { answered: true, taskJudge: { verdict: "solved" } },
    },
  ];
  const grounding = new Map([
    [
      "m-action-plan",
      {
        groundingGate: { mode: "shadow", decision: "degrade" },
        answerPlan: { gateStatus: "degraded_missing_facts" },
      },
    ],
    [
      "m-action-fallback",
      {
        groundingGate: { mode: "shadow", decision: "allow" },
        answerPlan: null,
      },
    ],
    [
      "m-read",
      {
        groundingGate: { mode: "shadow", decision: "allow" },
        answerPlan: { gateStatus: "passed" },
      },
    ],
  ]);

  const summary = summarize(applyGrounding(cases, grounding));
  assert.deepEqual(summary.coverageGate, {
    passed: 1,
    repaired: 1,
    degradedMissingFacts: 1,
    degradedCheckerFailures: 0,
  });
});
