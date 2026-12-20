import assert from "node:assert/strict";
import test from "node:test";

import {
  applyGrounding,
  collectMessageIds,
  groundingSql,
  parseAnswerPlan,
  parseGroundingRows,
} from "./traces.mjs";
import {
  annotateJudgeError,
  buildCalibration,
  judgeRejudgeCase,
  parseRejudgeArgs,
  REJUDGE_VERSION,
  selectRejudgeCases,
  stashV1,
} from "./rejudge.mjs";
import { CANNED_REPLIES } from "./judge.mjs";

function knowledgeCase(id, { messageId, content, sources = [], golden = null }) {
  return {
    id,
    kind: "knowledge",
    status: "ok",
    expectedDocIds: ["doc-1"],
    rounds: [
      {
        question: "问题",
        reply: { messageId, content, sources },
      },
    ],
    judge: {
      answered: Boolean(content),
      retrieval: { citedDocIds: sources.map((item) => item.docId) },
      goldenAgreement: golden,
    },
  };
}

test("groundingSql：只接受安全 id，空集合返回 null", () => {
  assert.equal(groundingSql([]), null);
  assert.equal(groundingSql(["bad id; drop table x"]), null);
  const sql = groundingSql(["cmwth31nk0285om4420tibi9e"]);
  assert.match(sql, /in \('cmwth31nk0285om4420tibi9e'\)/);
});

test("parseGroundingRows：跳过 SET 行，解析意图/flow/来源数/工具", () => {
  const map = parseGroundingRows(
    [
      "SET",
      "m1|kyc|GENERAL|0|getIdTypes|tool|shadow|allow",
      "m2|rag|POLICY|3||kb||",
      "m3|order|GENERAL|0|||shadow|degrade",
      "",
    ].join("\n"),
  );
  assert.equal(map.size, 3);
  assert.deepEqual(map.get("m1"), {
    intent: "kyc",
    flow: "GENERAL",
    ragSourceCount: 0,
    tools: ["getIdTypes"],
    grounding: "tool",
    groundingGate: { mode: "shadow", decision: "allow" },
    answerPlan: null,
  });
  assert.deepEqual(map.get("m2"), {
    intent: "rag",
    flow: "POLICY",
    ragSourceCount: 3,
    tools: [],
    grounding: "kb",
    groundingGate: null,
    answerPlan: null,
  });
  // 旧 trace 没写 grounding：保持 null，交给回退推断；门禁决定单独解析
  assert.equal(map.get("m3").grounding, null);
  assert.deepEqual(map.get("m3").groundingGate, {
    mode: "shadow",
    decision: "degrade",
  });
});

test("collectMessageIds：多轮取全部回答 id", () => {
  const cases = [
    knowledgeCase("a", { messageId: "m1", content: "答" }),
    {
      ...knowledgeCase("b", { messageId: "m2", content: "答" }),
      rounds: [
        { question: "q1", reply: { messageId: "m2", content: "x" } },
        { question: "q2", reply: { messageId: "m3", content: "y" } },
      ],
    },
  ];
  assert.deepEqual(collectMessageIds(cases), ["m1", "m2", "m3"]);
});

test("applyGrounding：工具类不判 B，兜底不算回答", () => {
  const toolCase = knowledgeCase("tool", {
    messageId: "m1",
    content: "SSS ID 等 11 种",
    golden: { applicable: true, faithful: false },
  });
  const fallbackCase = knowledgeCase("fb", {
    messageId: "m2",
    content: CANNED_REPLIES[0].text,
    golden: { applicable: true, faithful: true },
  });
  const map = new Map([
    ["m1", { intent: "kyc", flow: "GENERAL", ragSourceCount: 0, tools: ["getIdTypes"] }],
    ["m2", { intent: "rag", flow: "POLICY", ragSourceCount: 2, tools: [] }],
  ]);
  const [tool, fallback] = applyGrounding([toolCase, fallbackCase], map);

  assert.equal(tool.judge.grounding.kind, "tool");
  assert.equal(tool.judge.goldenAgreement.applicable, false);
  assert.equal(tool.judge.goldenAgreement.reason, "tool_data_not_in_sources");

  assert.equal(fallback.judge.grounding.kind, "fallback");
  assert.equal(fallback.judge.answered, false);
  assert.equal(fallback.judge.goldenAgreement.reason, "canned_reply");
});

test("applyGrounding：kb 组保持可判，classify 优先级 tool > kb", () => {
  const item = knowledgeCase("kb", {
    messageId: "m1",
    content: "TLS 1.3",
    sources: [{ docId: "doc-1" }],
    golden: { applicable: true, faithful: true },
  });
  const [result] = applyGrounding(
    [item],
    new Map([["m1", { intent: "rag", ragSourceCount: 3, tools: [] }]]),
  );
  assert.equal(result.judge.grounding.kind, "kb");
  assert.equal(result.judge.goldenAgreement.applicable, true);

  const [withTool] = applyGrounding(
    [item],
    new Map([["m1", { intent: "rag", ragSourceCount: 3, tools: ["getBalance"] }]]),
  );
  assert.equal(withTool.judge.grounding.kind, "tool");
});

test("stashV1 + selectRejudgeCases：只重判「知识库依据」的真实回答", () => {
  const cases = [
    knowledgeCase("kb", { messageId: "m1", content: "答", golden: { faithful: true } }),
    knowledgeCase("tool", { messageId: "m2", content: "答", golden: { faithful: false } }),
    knowledgeCase("canned", {
      messageId: "m3",
      content: CANNED_REPLIES[1].text,
      golden: { faithful: true },
    }),
  ];
  const map = new Map([
    ["m1", { ragSourceCount: 2, tools: [] }],
    ["m2", { ragSourceCount: 0, tools: ["getBalance"] }],
    ["m3", { ragSourceCount: 2, tools: [] }],
  ]);
  const stashed = stashV1(applyGrounding(cases, map));
  const targets = selectRejudgeCases(stashed).map((item) => item.id);
  assert.deepEqual(targets, ["kb"]);
  assert.equal(stashed[0].judge.goldenAgreementV1.faithful, true);
});

test("buildCalibration：对照组一致率与翻真/翻假清单", () => {
  const make = (id, v1, v2, docs = ["doc-1"]) => ({
    id,
    expectedDocIds: docs,
    rounds: [{ question: "q", reply: { content: "a" } }],
    judge: { goldenAgreementV1: { faithful: v1 } },
    rejudge: { goldenAgreement: { faithful: v2, reason: "r" } },
  });
  const calibration = buildCalibration(
    [
      make("same", true, true),
      make("flip-up", false, true),
      make("flip-down", true, false),
      make("multi", true, false, ["doc-1", "doc-2"]),
    ],
    new Map([["doc-1", 5]]),
  );
  assert.equal(calibration.compared, 4);
  assert.equal(calibration.control.total, 3);
  assert.equal(calibration.control.agree, 1);
  assert.deepEqual(calibration.control.disagree.map((row) => row.id), [
    "flip-up",
    "flip-down",
  ]);
  assert.deepEqual(calibration.flippedToFaithful.map((row) => row.id), ["flip-up"]);
  assert.deepEqual(calibration.flippedToUnfaithful.map((row) => row.id), [
    "flip-down",
    "multi",
  ]);
});

test("judgeRejudgeCase：默认合并 golden+引用，严格口径按需另跑", async () => {
  const calls = [];
  const judge = async (input) => {
    calls.push(input);
    return {
      faithful: true,
      judgeRepeats: 3,
      judgeAgreement: 1,
      judgeSuccessfulAttempts: 3,
      judgeDisagreement: false,
      judgePromptVersion: "strict-v1",
    };
  };
  const item = {
    expectedDocIds: ["doc-1"],
    judge: { grounding: { kind: "kb" } },
  };
  const last = {
    question: "q",
    reply: {
      content: "a",
      sources: [{ docId: "doc-1" }, { docId: "doc-2" }],
    },
  };

  const merged = await judgeRejudgeCase({ admin: {}, item, last, judge });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].expectedDocIds, ["doc-1"]);
  assert.deepEqual(calls[0].citedDocIds, ["doc-2"]);
  assert.equal(merged.version, REJUDGE_VERSION);
  assert.equal(merged.goldenAgreement.judgeRepeats, 3);
  assert.equal(merged.judgeAgreement, 1);
  assert.equal("strictAgreement" in merged, false);

  calls.length = 0;
  const strict = await judgeRejudgeCase({
    admin: {},
    item,
    last,
    withStrict: true,
    judge,
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].expectedDocIds, ["doc-1"]);
  assert.deepEqual(calls[1].citedDocIds, []);
  assert.equal(strict.strictAgreement.faithful, true);
  assert.equal(strict.goldenAgreement.judgePromptVersion, "strict-v1");
});

test("parseRejudgeArgs：输入、输出、并发与严格诊断开关", () => {
  assert.deepEqual(parseRejudgeArgs(["in.json", "--out", "o", "--concurrency", "2"]), {
    input: "in.json",
    out: "o",
    concurrency: 2,
    limit: 0,
    withStrict: false,
  });
  assert.equal(
    parseRejudgeArgs(["in.json", "--with-strict"]).withStrict,
    true,
  );
});

test("applyGrounding：优先用 trace metadata 的分型，缺失时回退推断", () => {
  const item = knowledgeCase("kb", {
    messageId: "m1",
    content: "TLS 1.3",
    golden: { applicable: true, faithful: true },
  });

  // metadata 明确写了 tool：即使 ragSourceCount>0 也以运行时记录为准
  const [declared] = applyGrounding(
    [item],
    new Map([
      [
        "m1",
        {
          intent: "rag",
          ragSourceCount: 3,
          tools: [],
          grounding: "tool",
        },
      ],
    ]),
  );
  assert.equal(declared.judge.grounding.kind, "tool");
  assert.equal(declared.judge.grounding.source, "trace_metadata");
  assert.equal(declared.judge.goldenAgreement.applicable, false);

  // 旧 trace 没写 grounding：退回按来源数/工具推断
  const [inferred] = applyGrounding(
    [item],
    new Map([
      [
        "m1",
        {
          intent: "rag",
          ragSourceCount: 3,
          tools: [],
          grounding: null,
        },
      ],
    ]),
  );
  assert.equal(inferred.judge.grounding.kind, "kb");
  assert.equal(inferred.judge.grounding.source, "inferred");
});

test("applyGrounding：无 golden 文档的负样本不得伪造判官适用", () => {
  const item = {
    ...knowledgeCase("neg", {
      messageId: "m1",
      content: "今天天气怎么样",
      sources: [{ docId: "doc-x" }],
      golden: null,
    }),
    kind: "negative",
    expectedDocIds: [],
  };
  const [result] = applyGrounding(
    [item],
    new Map([["m1", { intent: "rag", ragSourceCount: 3, tools: [] }]]),
  );

  assert.equal(result.judge.grounding.kind, "kb");
  assert.equal(result.judge.goldenAgreement.applicable, false);
  assert.equal(result.judge.goldenAgreement.faithful, null);
  assert.equal(result.judge.goldenAgreement.reason, "no_golden_documents");
});

test("applyGrounding：有 golden 文档的 kb 仍重开适用供补判", () => {
  const item = knowledgeCase("kb", {
    messageId: "m1",
    content: "TLS 1.3",
    golden: { applicable: false, reason: "no_grounding" },
  });
  const [result] = applyGrounding(
    [item],
    new Map([["m1", { intent: "rag", ragSourceCount: 2, tools: [] }]]),
  );

  assert.equal(result.judge.grounding.kind, "kb");
  assert.equal(result.judge.goldenAgreement.applicable, true);
  assert.equal(result.judge.goldenAgreement.reason, "no_grounding");
});

test("annotateJudgeError：只给判官失败补 errorKind", () => {
  assert.equal(annotateJudgeError(null), null);
  assert.deepEqual(annotateJudgeError({ faithful: true }), { faithful: true });
  // 服务端已给出结构化错误类型：不覆盖
  const structured = { faithful: null, errorKind: "auth", reason: "judge_error: 401" };
  assert.equal(annotateJudgeError(structured), structured);
  // harness 端点异常：按 reason 归类
  const timeout = annotateJudgeError({
    faithful: null,
    reason: "judge_error: timed out after 30s",
  });
  assert.equal(timeout.errorKind, "timeout");
  // 不适用（not_applicable）没有 reason 前缀，不加错误类型
  const notApplicable = { faithful: null, errorKind: "not_applicable", reason: "tool" };
  assert.equal(annotateJudgeError(notApplicable), notApplicable);
});


test("parseAnswerPlan + applyGrounding：读取 answerPlan 并区分缺项与依赖失败", () => {
  assert.equal(parseAnswerPlan(""), null);
  assert.equal(parseAnswerPlan("{not json"), null);

  const missing = {
    planId: "plan-1",
    knowledgeVersionId: "kv-1",
    factIds: ["f1", "f2"],
    gateStatus: "degraded_missing_facts",
    missingFactIds: ["f2"],
    repairAttempts: 1,
    degradedReason: "missing_facts",
    checkerVersion: "coverage-check-v1",
  };
  const timeout = {
    ...missing,
    gateStatus: "degraded_checker_timeout",
    missingFactIds: [],
    repairAttempts: 0,
    degradedReason: "checker_timeout",
  };
  const row = (id, plan) =>
    `${id}|rag|POLICY|2||kb|||${JSON.stringify(plan)}`;
  const map = parseGroundingRows([
    row("m-missing", missing),
    row("m-timeout", timeout),
    "m-legacy|rag|POLICY|2||kb|||",
  ].join("\n"));

  assert.deepEqual(map.get("m-missing").answerPlan, missing);
  assert.deepEqual(map.get("m-timeout").answerPlan, timeout);
  assert.equal(map.get("m-legacy").answerPlan, null);
  // 依赖失败不得被当成回答缺项
  assert.deepEqual(map.get("m-timeout").answerPlan.missingFactIds, []);
  assert.notEqual(
    map.get("m-timeout").answerPlan.degradedReason,
    map.get("m-missing").answerPlan.degradedReason,
  );

  const cases = [
    knowledgeCase("missing", { messageId: "m-missing", content: "答" }),
    knowledgeCase("timeout", { messageId: "m-timeout", content: "请稍后再试" }),
    knowledgeCase("legacy", { messageId: "m-legacy", content: "答" }),
  ];
  const [missingCase, timeoutCase, legacyCase] = applyGrounding(cases, map);
  assert.deepEqual(missingCase.answerPlan, missing);
  assert.deepEqual(missingCase.grounding.answerPlan, missing);
  assert.equal(missingCase.answerPlan.gateStatus, "degraded_missing_facts");
  assert.equal(timeoutCase.answerPlan.gateStatus, "degraded_checker_timeout");
  assert.equal(timeoutCase.answerPlan.degradedReason, "checker_timeout");
  assert.equal(legacyCase.answerPlan, null);
});

test("applyGrounding：action/read 非 golden 路径也附着 answerPlan 与 groundingGate", () => {
  const actionPlan = {
    planId: "plan-action",
    gateStatus: "degraded_missing_facts",
    missingFactIds: ["f-1"],
    repairAttempts: 1,
    degradedReason: "missing_facts",
  };
  const readPlan = { planId: "plan-read", gateStatus: "passed" };
  const action = {
    id: "action:claim_coupon",
    kind: "action",
    status: "ok",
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
  };
  const read = {
    id: "read:order_by_id",
    kind: "read",
    status: "ok",
    rounds: [{ reply: { messageId: "m-read", content: "订单状态" } }],
    judge: { answered: true, taskJudge: { verdict: "solved" } },
  };
  const map = new Map([
    [
      "m-action-plan",
      {
        intent: "coupon",
        flow: "COUPON_QUERY",
        ragSourceCount: 1,
        tools: ["getCoupons"],
        grounding: "tool",
        groundingGate: { mode: "shadow", decision: "degrade" },
        answerPlan: actionPlan,
      },
    ],
    [
      "m-action-fallback",
      {
        intent: "coupon",
        flow: "COUPON_QUERY",
        ragSourceCount: 0,
        tools: [],
        grounding: "fallback",
        groundingGate: { mode: "shadow", decision: "allow" },
        answerPlan: null,
      },
    ],
    [
      "m-read",
      {
        intent: "order",
        flow: "ORDER_QUERY",
        ragSourceCount: 0,
        tools: ["getOrder"],
        grounding: "tool",
        groundingGate: { mode: "shadow", decision: "allow" },
        answerPlan: readPlan,
      },
    ],
  ]);

  const [actionOut, readOut] = applyGrounding([action, read], map);
  assert.deepEqual(actionOut.answerPlan, actionPlan);
  assert.deepEqual(actionOut.groundingGate, {
    mode: "shadow",
    decision: "allow",
  });
  assert.equal("goldenAgreement" in actionOut.judge, false);
  assert.equal(actionOut.judge.taskJudge.verdict, "unsolved");
  assert.deepEqual(readOut.answerPlan, readPlan);
  assert.equal(readOut.judge.answered, true);
});
