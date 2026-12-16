import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  MIGRATION_TARGETS,
  buildMigrationPlan,
  diffRows,
  normalizeEnvelope,
  runApply,
  runCli,
  runVerify,
} from "./migrate-datasets.mjs";

const EXPECTED_COUNTS = {
  "golden-kb": 2,
  "intent-golden": 2,
  "intent-holdout": 1,
  "intent-holdout2": 1,
  "intent-holdout3": 1,
  "intent-holdout4": 1,
  "task-golden": 2,
  "conversation-golden": 1,
  "rag-multilingual-mini": 1,
};

/**
 * 测试夹具：模拟 12 个运行目录在用题集的 12 行最小样本（真实题集文件已删除）。
 * 覆盖各适配器所需字段与既有断言映射。
 */
const FIXTURE_FILES = {
  "rag/golden.jsonl": [
    {
      id: "r01",
      query: "How do I contact customer support?",
      expectedDocIds: ["contact-support"],
      domain: "common",
      lang: "en",
      sourceType: "typical",
      expectedAnswer:
        "Contact support via in-app chat (Account → Help → Chat with us), available 24/7, by email at support@joymini.com with a reply within 24 hours, or by phone at 02-8888-7777, Monday to Saturday 9AM–6PM. Facebook/Messenger are also available during those hours; JoyMini is online-only and has no physical store.",
    },
  ],
  "rag/golden.realistic.jsonl": [
    {
      id: "rz01",
      query: "pano mag contact ng support?",
      expectedDocIds: ["contact-support"],
      domain: "common",
      lang: "mixed",
      sourceType: "paraphrase",
      expectedAnswer: "Contact support via in-app chat.",
    },
  ],
  "rag/multilingual-mini.jsonl": [
    {
      id: "ml01",
      query: "paano ako magrereklamo tungkol sa seller na nandaraya?",
      expectedDocIds: ["report-seller"],
      domain: "common",
      lang: "mixed",
      sourceType: "paraphrase",
      note: "held-out multilingual mini set",
    },
  ],
  "golden/intent.jsonl": [
    {
      id: "o01",
      input: "我的订单到哪了",
      expect: "order",
      tags: ["order"],
      note: "典型订单查询",
    },
  ],
  "golden/intent.realistic.jsonl": [
    {
      id: "or01",
      input: "hindi ko pa natanggap ang order ko",
      expect: "order",
      tags: ["order", "realistic"],
      note: "真实措辞",
    },
  ],
  "golden/intent.holdout.jsonl": [
    {
      id: "ho01",
      input: "hindi pa dumarating ang binili ko",
      expect: "order",
      tags: ["holdout", "order"],
    },
  ],
  "golden/intent.holdout2.jsonl": [
    {
      id: "h2-01",
      input: "saan ko makikita ang refund ko",
      expect: "wallet",
      tags: ["holdout", "wallet"],
    },
  ],
  "golden/intent.holdout3.jsonl": [
    {
      id: "h3-01",
      input: "paano mag claim ng coupon",
      expect: "coupon",
      tags: ["holdout", "coupon"],
    },
  ],
  "golden/intent.holdout4.jsonl": [
    {
      id: "h4-01",
      input: "gusto kong bumalik ang pera",
      expect: "refund",
      tags: ["holdout", "refund"],
    },
  ],
  "task/golden.jsonl": [
    {
      id: "task-order-list",
      input: "帮我查一下我的订单状态",
      expect: "order",
      tags: ["task", "read"],
      note: "fixture 有 2 单",
      fixtures: { user: "aiq_fixture_user_01" },
      expectTask: {
        intent: "order",
        mustMention: ["AIQ202611190001", "AIQ202611190002"],
      },
    },
  ],
  "task/golden.realistic.jsonl": [
    {
      id: "task-real-1",
      input: "tingnan mo nga ang order ko",
      expect: "order",
      tags: ["task", "read"],
      expectTask: {
        intent: "order",
        mustMention: ["AIQ202611190001"],
      },
    },
  ],
  "conversation/golden.jsonl": [
    {
      id: "task-order-list",
      datasetVersion: "2026-11-21.1",
      source: "sim",
      language: "zh",
      intent: "order",
      channel: "app",
      tags: ["task", "read"],
      note: "fixture 有 2 单",
      fixtures: { user: "aiq_fixture_user_01" },
      turns: [
        {
          turn: 1,
          user: "帮我查一下我的订单状态",
          expect: {
            mustMention: ["AIQ202611190001", "AIQ202611190002"],
            mustNotMention: [],
            expectAction: "none",
            expectOutcome: "reply",
          },
        },
      ],
      conversationExpect: { finalOutcome: "reply", maxLatencyMs: 10000 },
    },
  ],
};

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "eval-migrate-datasets-"));
}

function fixtureRoot() {
  const root = tmpDir();
  for (const [relative, rows] of Object.entries(FIXTURE_FILES)) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(
      target,
      rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
    );
  }
  return root;
}

function fixturePlan() {
  return buildMigrationPlan({ rootDir: fixtureRoot() });
}

function capture() {
  let text = "";
  return {
    write(chunk) {
      text += String(chunk);
    },
    get value() {
      return text;
    },
  };
}

function targetOf(plan, name) {
  const found = plan.targets.find((item) => item.name === name);
  assert.ok(found, `plan 缺少数据集 ${name}`);
  return found;
}

function isFrozen(dataset) {
  return (
    dataset?.metadata?.frozen === true || dataset?.metadata?.status === "frozen"
  );
}

/**
 * 内存版管理端 API：实现迁移脚本依赖的数据集/预校验/导入/发布/版本用例等路由。
 * 行为对齐后端关键约束（冻结只读、externalKey 幂等、内容未变跳过、同内容发布幂等）。
 */
function createFakeApi({ seedDatasets = [], precheckErrors = [] } = {}) {
  let seq = 0;
  const calls = [];
  const datasets = seedDatasets.map((ds) => ({
    versions: [],
    cases: [],
    activeVersionId: null,
    ...structuredClone(ds),
  }));

  const nextId = (prefix) => `${prefix}-${++seq}`;
  const findById = (id) => datasets.find((ds) => ds.id === id);
  const snapshotCase = (row) => ({
    caseId: row.caseId,
    caseVersion: row.caseVersion,
    externalKey: row.externalKey,
    question: row.question,
    answer: row.answer,
    expect: structuredClone(row.expect),
    tags: structuredClone(row.tags),
    expected: structuredClone(row.expected),
    expectedAnswer: row.expectedAnswer,
    metadata: structuredClone(row.metadata),
  });
  const contentKey = (row) =>
    JSON.stringify(
      normalizeEnvelope({
        externalKey: row.externalKey,
        question: row.question,
        answer: row.answer,
        expect: row.expect,
        expected: row.expected,
        expectedAnswer: row.expectedAnswer,
        metadata: row.metadata,
        tags: row.tags,
      }),
    );

  async function request(route, options = {}) {
    const method = options.method ?? "GET";
    const body = options.body;
    calls.push({ method, route, body: body ? structuredClone(body) : undefined });
    const url = new URL(route, "http://localhost");
    const pathname = url.pathname;

    if (method === "GET" && pathname === "/v1/admin/ai-eval/datasets") {
      return datasets.map((ds) => ({
        id: ds.id,
        name: ds.name,
        metadata: ds.metadata ?? null,
        activeVersionId: ds.activeVersionId ?? null,
        inputSchema: ds.inputSchema ?? null,
        expectedOutputSchema: ds.expectedOutputSchema ?? null,
      }));
    }

    if (method === "POST" && pathname === "/v1/admin/ai-eval/datasets") {
      const created = {
        id: nextId("ds"),
        name: body.name,
        description: body.description,
        inputSchema: body.inputSchema ?? null,
        expectedOutputSchema: body.expectedOutputSchema ?? null,
        metadata: body.metadata ? structuredClone(body.metadata) : null,
        activeVersionId: null,
        versions: [],
        cases: [],
      };
      datasets.push(created);
      return structuredClone(created);
    }

    let match = pathname.match(
      /^\/v1\/admin\/ai-eval\/datasets\/([^/]+)\/metadata$/,
    );
    if (method === "PATCH" && match) {
      const ds = findById(decodeURIComponent(match[1]));
      if (!ds) throw new Error("HTTP 404 Eval dataset not found");
      const merged = { ...(ds.metadata ?? {}) };
      for (const key of [
        "purpose",
        "status",
        "owner",
        "frozen",
        "system",
        "canonicalFor",
        "reason",
      ]) {
        if (body[key] !== undefined) merged[key] = body[key];
      }
      ds.metadata = merged;
      return structuredClone(ds);
    }

    match = pathname.match(
      /^\/v1\/admin\/ai-eval\/datasets\/([^/]+)\/precheck$/,
    );
    if (method === "POST" && match) {
      const ds = findById(decodeURIComponent(match[1]));
      if (!ds) throw new Error("HTTP 404 Eval dataset not found");
      const rows = Array.isArray(body?.rows) ? body.rows : [];
      const errors = precheckErrors.slice();
      return {
        datasetId: ds.id,
        total: rows.length,
        validCount: rows.length - errors.length,
        errors,
        warnings: [],
        summary: { willCreate: rows.length, willUpdate: 0, willSkip: 0 },
      };
    }

    match = pathname.match(/^\/v1\/admin\/ai-eval\/datasets\/([^/]+)\/import$/);
    if (method === "POST" && match) {
      const ds = findById(decodeURIComponent(match[1]));
      if (!ds) throw new Error("HTTP 404 Eval dataset not found");
      if (isFrozen(ds)) {
        throw new Error("HTTP 400 数据集已冻结（只读），请克隆为新数据集后再修改");
      }
      const cases = Array.isArray(body?.cases) ? body.cases : [];
      const result = {
        total: cases.length,
        created: 0,
        updated: 0,
        skipped: [],
        failed: [],
      };
      for (const row of cases) {
        const existing = ds.cases.find(
          (item) => item.externalKey === row.externalKey,
        );
        if (!existing) {
          ds.cases.push({
            caseId: nextId("case"),
            caseVersion: 1,
            externalKey: row.externalKey,
            question: row.question,
            answer: row.answer ?? "",
            expect: structuredClone(row.expect ?? {}),
            tags: structuredClone(row.tags ?? []),
            expected: structuredClone(row.expected ?? null),
            expectedAnswer: row.expectedAnswer ?? null,
            metadata: structuredClone(row.metadata ?? null),
          });
          result.created += 1;
          continue;
        }
        const merged = {
          question: row.question,
          answer: row.answer ?? existing.answer,
          expect: row.expect !== undefined ? row.expect : existing.expect,
          expected: row.expected !== undefined ? row.expected : existing.expected,
          expectedAnswer:
            row.expectedAnswer !== undefined
              ? row.expectedAnswer
              : existing.expectedAnswer,
          metadata: row.metadata !== undefined ? row.metadata : existing.metadata,
          tags: row.tags !== undefined ? row.tags : existing.tags,
        };
        if (contentKey({ ...existing, ...merged }) === contentKey(existing)) {
          result.skipped.push({
            externalKey: row.externalKey,
            reason: "UNCHANGED",
          });
          continue;
        }
        Object.assign(existing, merged, {
          caseVersion: existing.caseVersion + 1,
        });
        result.updated += 1;
      }
      return result;
    }

    match = pathname.match(
      /^\/v1\/admin\/ai-eval\/config\/datasets\/([^/]+)\/versions\/publish$/,
    );
    if (method === "POST" && match) {
      const ds = findById(decodeURIComponent(match[1]));
      if (!ds) throw new Error("HTTP 404 数据集不存在");
      const snapshot = ds.cases
        .filter((row) => !row.isDeleted)
        .map(snapshotCase);
      const contentHash = JSON.stringify(
        snapshot.map((row) => normalizeEnvelope(row)),
      );
      const existing = ds.versions.find(
        (item) => item.contentHash === contentHash,
      );
      if (existing) {
        ds.activeVersionId = existing.id;
        return { version: structuredClone(existing), created: false };
      }
      const version = {
        id: nextId("ver"),
        datasetId: ds.id,
        version: ds.versions.length + 1,
        contentHash,
        cases: snapshot,
      };
      ds.versions.push(version);
      ds.activeVersionId = version.id;
      return { version: structuredClone(version), created: true };
    }

    match = pathname.match(
      /^\/v1\/admin\/ai-eval\/config\/datasets\/([^/]+)\/versions\/([^/]+)\/cases$/,
    );
    if (method === "GET" && match) {
      const ds = findById(decodeURIComponent(match[1]));
      if (!ds) throw new Error("HTTP 404 数据集不存在");
      const version = ds.versions.find(
        (item) => item.id === decodeURIComponent(match[2]),
      );
      if (!version) throw new Error("HTTP 404 数据集版本不存在");
      const page = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? "200");
      const start = (page - 1) * pageSize;
      return {
        items: structuredClone(version.cases.slice(start, start + pageSize)),
        total: version.cases.length,
        page,
        pageSize,
      };
    }

    throw new Error(`fake API 未实现路由：${method} ${pathname}`);
  }

  return { request, calls, datasets, findById };
}

function seedGoldenKb(plan) {
  const target = targetOf(plan, "golden-kb");
  const cases = target.rows.map((row, index) => ({
    caseId: `golden-case-${index + 1}`,
    caseVersion: 1,
    externalKey: row.externalKey,
    question: row.question,
    answer: row.answer,
    expect: structuredClone(row.expect),
    tags: structuredClone(row.tags),
    expected: structuredClone(row.expected),
    expectedAnswer: row.expectedAnswer,
    metadata: structuredClone(row.metadata),
  }));
  const version = {
    id: "ver-golden-v2",
    datasetId: "ds-golden-kb",
    version: 2,
    contentHash: "existing-golden-hash",
    cases,
  };
  return {
    id: "ds-golden-kb",
    name: "golden-kb",
    description: "existing golden-kb",
    metadata: null,
    activeVersionId: version.id,
    inputSchema: { fields: { question: { type: "string", required: true } } },
    versions: [version],
    cases: cases.map((row) => ({
      ...structuredClone(row),
      isDeleted: false,
    })),
  };
}

test("dry-run 计划输出精确条数、规范化映射与冻结标记，且不访问网络/不写库", async () => {
  const root = fixtureRoot();
  const plan = buildMigrationPlan({ rootDir: root });
  assert.deepEqual(plan.errors, []);
  assert.equal(plan.targets.length, Object.keys(EXPECTED_COUNTS).length);
  for (const [name, count] of Object.entries(EXPECTED_COUNTS)) {
    const target = targetOf(plan, name);
    assert.equal(target.count, count, `${name} 条数不符`);
    assert.equal(target.errors.length, 0, `${name} 存在校验错误`);
  }

  // 原 id → externalKey；golden-kb 保持既有 knowledge: 前缀与元数据形状
  assert.equal(targetOf(plan, "intent-golden").rows[0].externalKey, "o01");
  assert.equal(
    targetOf(plan, "golden-kb").rows[0].externalKey,
    "knowledge:r01",
  );
  assert.equal(targetOf(plan, "golden-kb").preserveExisting, true);
  for (const frozenName of [
    "intent-holdout",
    "intent-holdout2",
    "intent-holdout3",
    "intent-holdout4",
    "rag-multilingual-mini",
  ]) {
    const target = targetOf(plan, frozenName);
    assert.equal(target.metadata.status, "frozen");
    assert.equal(target.metadata.frozen, true);
  }
  assert.equal(targetOf(plan, "intent-golden").metadata.status, "active");
  assert.equal(
    targetOf(plan, "intent-golden").metadata.canonicalFor,
    "intent",
  );

  const stdout = capture();
  const stderr = capture();
  const code = await runCli(["--dry-run", "--root-dir", root], {
    env: {},
    stdout,
    stderr,
    requestFactory: () => {
      throw new Error("dry-run 不应访问网络");
    },
  });
  assert.equal(code, 0, stderr.value);
  for (const [name, count] of Object.entries(EXPECTED_COUNTS)) {
    assert.match(stdout.value, new RegExp(`${name}: ${count} 条`));
  }
  assert.match(stdout.value, /共 9 个数据集，12 条用例，0 个错误/);
  assert.equal(stderr.value, "");
});

test("各套件行映射保留适配器所需字段", () => {
  const plan = fixturePlan();
  const intent = targetOf(plan, "intent-golden").rows.find(
    (row) => row.externalKey === "o01",
  );
  assert.deepEqual(intent, {
    externalKey: "o01",
    question: "我的订单到哪了",
    answer: "",
    expect: { intent: "order" },
    expected: null,
    expectedAnswer: null,
    metadata: { note: "典型订单查询" },
    tags: ["order"],
  });

  const task = targetOf(plan, "task-golden").rows.find(
    (row) => row.externalKey === "task-order-list",
  );
  assert.equal(task.question, "帮我查一下我的订单状态");
  assert.deepEqual(task.expect, {
    intent: "order",
    expectTask: {
      intent: "order",
      mustMention: ["AIQ202611190001", "AIQ202611190002"],
    },
  });
  assert.deepEqual(task.metadata, {
    note: "fixture 有 2 单",
    fixtures: { user: "aiq_fixture_user_01" },
  });

  const conv = targetOf(plan, "conversation-golden").rows.find(
    (row) => row.externalKey === "task-order-list",
  );
  assert.equal(conv.question, "帮我查一下我的订单状态");
  assert.deepEqual(conv.expect, {});
  assert.equal(conv.metadata.datasetVersion, "2026-11-21.1");
  assert.equal(conv.metadata.source, "sim");
  assert.equal(conv.metadata.turns.length, 1);
  assert.equal(conv.metadata.conversationExpect.finalOutcome, "reply");
  assert.deepEqual(conv.tags, ["task", "read"]);

  const rag = targetOf(plan, "rag-multilingual-mini").rows[0];
  assert.equal(rag.externalKey, "ml01");
  assert.deepEqual(rag.expected, ["report-seller"]);
  assert.deepEqual(rag.metadata, {
    domain: "common",
    lang: "mixed",
    sourceType: "paraphrase",
    note: "held-out multilingual mini set",
  });

  const golden = targetOf(plan, "golden-kb").rows.find(
    (row) => row.externalKey === "knowledge:r01",
  );
  assert.deepEqual(golden.expected, ["contact-support"]);
  assert.deepEqual(golden.metadata, {
    e2eCaseId: "knowledge:r01",
    domain: "common",
    lang: "en",
    sourceType: "typical",
    goldenFile: "tools/eval/rag/golden.jsonl",
  });
  assert.equal(golden.metadata.note, undefined);
  assert.match(golden.expectedAnswer, /Contact support/);
});

test("dry-run 报告坏 JSON、重复 externalKey、缺字段错误且退出码非 0，不写库", async () => {
  const root = fixtureRoot();
  const brokenIntent = path.join(root, "golden/intent.jsonl");
  fs.appendFileSync(
    brokenIntent,
    [
      "",
      JSON.stringify({ id: "o01", input: "重复 id", expect: "order", tags: [] }),
      "not-json",
      JSON.stringify({ input: "缺少 id", expect: "order", tags: [] }),
    ].join("\n") + "\n",
  );

  const plan = buildMigrationPlan({ rootDir: root });
  assert.ok(plan.errors.length >= 3, `应有至少 3 个错误，实际 ${plan.errors.length}`);
  const joined = plan.errors
    .map((error) => `${error.file}:${error.line} ${error.path} ${error.message}`)
    .join("\n");
  assert.match(joined, /golden\/intent\.jsonl:\d+/);
  assert.match(joined, /重复/);
  assert.match(joined, /JSON/);
  assert.match(joined, /id/);

  const stdout = capture();
  const stderr = capture();
  const code = await runCli(["--dry-run", "--root-dir", root], {
    env: {},
    stdout,
    stderr,
    requestFactory: () => {
      throw new Error("dry-run 不应访问网络");
    },
  });
  assert.equal(code, 1);
  assert.match(stderr.value + stdout.value, /golden\/intent\.jsonl:/);
  assert.match(stdout.value + stderr.value, /个错误/);
});

test("apply 经 API 创建/导入/发布且幂等，golden-kb 不重建，verify 无差异", async () => {
  const plan = fixturePlan();
  const seeded = seedGoldenKb(plan);
  const api = createFakeApi({ seedDatasets: [seeded] });

  const applied = await runApply({ request: api.request, plan });
  assert.equal(applied.ok, true);
  assert.equal(applied.targets.length, plan.targets.length);

  const goldenDataset = api.datasets.find((ds) => ds.name === "golden-kb");
  assert.equal(goldenDataset.id, seeded.id);
  assert.equal(goldenDataset.activeVersionId, seeded.activeVersionId);
  assert.equal(goldenDataset.versions.length, 1);
  assert.equal(goldenDataset.cases.length, 2);
  assert.equal(goldenDataset.metadata.canonicalFor, "rag-e2e");
  assert.equal(goldenDataset.metadata.purpose, "rag");
  assert.equal(
    api.calls.some(
      (call) =>
        call.method === "POST" &&
        call.route === "/v1/admin/ai-eval/datasets" &&
        call.body?.name === "golden-kb",
    ),
    false,
    "golden-kb 不应重建",
  );
  assert.equal(
    api.calls.some((call) => /\/datasets\/ds-golden-kb\/import$/.test(call.route)),
    false,
    "golden-kb 不应重新导入",
  );
  assert.equal(
    api.calls.some((call) =>
      /\/config\/datasets\/ds-golden-kb\/versions\/publish$/.test(call.route),
    ),
    false,
    "golden-kb 不应重新发布",
  );

  for (const [name, count] of Object.entries(EXPECTED_COUNTS)) {
    const ds = api.datasets.find((item) => item.name === name);
    assert.ok(ds, `apply 后缺少数据集 ${name}`);
    assert.ok(ds.activeVersionId, `${name} 未发布激活版本`);
    const version = ds.versions.find((item) => item.id === ds.activeVersionId);
    assert.equal(version.cases.length, count, `${name} active 版本条数不符`);
  }

  const holdout = api.datasets.find((ds) => ds.name === "intent-holdout");
  assert.equal(holdout.metadata.status, "frozen");
  assert.equal(holdout.metadata.frozen, true);
  assert.equal(holdout.metadata.purpose, "intent");
  const intentMain = api.datasets.find((ds) => ds.name === "intent-golden");
  assert.equal(intentMain.metadata.status, "active");
  assert.equal(intentMain.metadata.frozen, false);
  assert.equal(intentMain.metadata.canonicalFor, "intent");

  const verified = await runVerify({ request: api.request, plan });
  assert.equal(verified.ok, true, JSON.stringify(verified.differences, null, 2));
  assert.deepEqual(verified.differences, []);
  assert.equal(verified.targets.length, plan.targets.length);

  // 第二次 apply 幂等：不新建数据集/版本，冻结集不再写，元数据不重复 PATCH
  const createCountBefore = api.calls.filter(
    (call) =>
      call.method === "POST" &&
      call.route === "/v1/admin/ai-eval/datasets",
  ).length;
  const versionCountsBefore = new Map(
    api.datasets.map((ds) => [ds.name, ds.versions.length]),
  );
  const importCallsBefore = api.calls.filter((call) =>
    /\/import$/.test(call.route),
  ).length;
  const metadataCallsBefore = api.calls.filter((call) =>
    /\/metadata$/.test(call.route),
  ).length;
  const callsBeforeSecondApply = api.calls.length;

  const appliedAgain = await runApply({ request: api.request, plan });
  const secondApplyCalls = api.calls.slice(callsBeforeSecondApply);
  assert.equal(appliedAgain.ok, true);

  assert.equal(
    api.calls.filter(
      (call) =>
        call.method === "POST" &&
        call.route === "/v1/admin/ai-eval/datasets",
    ).length,
    createCountBefore,
    "第二次 apply 不应新建数据集",
  );
  for (const ds of api.datasets) {
    assert.equal(
      ds.versions.length,
      versionCountsBefore.get(ds.name),
      `${ds.name} 第二次 apply 不应产生新版本`,
    );
  }
  const frozenIds = new Set(
    api.datasets.filter((ds) => isFrozen(ds)).map((ds) => ds.id),
  );
  const frozenImportCalls = secondApplyCalls.filter(
    (call) =>
      call.method === "POST" &&
      /\/import$/.test(call.route) &&
      frozenIds.has(call.route.match(/datasets\/([^/]+)\/import$/)?.[1]),
  );
  assert.equal(frozenImportCalls.length, 0, "冻结数据集第二次 apply 不应调用 import");
  assert.equal(
    api.calls.filter((call) => /\/metadata$/.test(call.route)).length,
    metadataCallsBefore,
    "元数据已匹配时不应重复 PATCH",
  );
  const totalImportCalls = api.calls.filter((call) =>
    /\/import$/.test(call.route),
  ).length;
  assert.ok(totalImportCalls >= importCallsBefore);

  const verifiedAgain = await runVerify({ request: api.request, plan });
  assert.equal(verifiedAgain.ok, true);
});

test("apply 预校验失败时不写库；verify 能发现缺失/多余/字段变化", async () => {
  const plan = fixturePlan();
  const seeded = seedGoldenKb(plan);
  const blockingApi = createFakeApi({
    seedDatasets: [seeded],
    precheckErrors: [
      {
        row: 1,
        externalKey: "o01",
        path: "question",
        code: "required",
        message: "必填字段缺失",
      },
    ],
  });
  await assert.rejects(
    () => runApply({ request: blockingApi.request, plan }),
    /预校验失败/,
  );
  assert.equal(
    blockingApi.calls.some((call) => /\/import$/.test(call.route)),
    false,
    "预校验失败后不应调用 import",
  );

  const api = createFakeApi({ seedDatasets: [seeded] });
  await runApply({ request: api.request, plan });
  const ds = api.datasets.find((item) => item.name === "intent-golden");
  const version = ds.versions.find((item) => item.id === ds.activeVersionId);
  // 修改一条题干、删除一条、增加一条多余的
  version.cases[0].question = "被篡改的题干";
  version.cases.pop();
  version.cases.push({
    caseId: "extra-1",
    caseVersion: 1,
    externalKey: "extra:1",
    question: "多余题",
    answer: "",
    expect: { intent: "order" },
    tags: [],
    expected: null,
    expectedAnswer: null,
    metadata: {},
  });

  const result = await runVerify({ request: api.request, plan });
  assert.equal(result.ok, false);
  const intentDiffs = result.differences.filter(
    (item) => item.dataset === "intent-golden",
  );
  assert.ok(intentDiffs.some((item) => item.type === "changed"));
  assert.ok(intentDiffs.some((item) => item.type === "missing"));
  assert.ok(intentDiffs.some((item) => item.type === "extra"));
  const changed = intentDiffs.find((item) => item.type === "changed");
  assert.ok(changed.fields.includes("question"));
});

test("verify 检查冻结状态与 active 版本存在性", async () => {
  const plan = fixturePlan();
  const seeded = seedGoldenKb(plan);
  const api = createFakeApi({ seedDatasets: [seeded] });
  await runApply({ request: api.request, plan });

  const holdout = api.datasets.find((item) => item.name === "intent-holdout");
  holdout.metadata = { ...holdout.metadata, status: "active", frozen: false };
  const verified = await runVerify({ request: api.request, plan });
  assert.equal(verified.ok, false);
  assert.ok(
    verified.differences.some(
      (item) => item.dataset === "intent-holdout" && item.type === "metadata",
    ),
  );

  // 删除 activeVersionId 应报 active-version-missing
  const missingVersionDs = api.datasets.find(
    (item) => item.name === "conversation-golden",
  );
  missingVersionDs.activeVersionId = null;
  const verified2 = await runVerify({ request: api.request, plan });
  assert.ok(
    verified2.differences.some(
      (item) =>
        item.dataset === "conversation-golden" &&
        item.type === "active-version-missing",
    ),
  );
});

test("diffRows 按 externalKey 规范化逐行比较", () => {
  const planned = [
    {
      externalKey: "a",
      question: "Q",
      answer: "",
      expect: { intent: "order" },
      expected: null,
      expectedAnswer: null,
      metadata: { b: 2, a: 1 },
      tags: ["x"],
    },
  ];
  const db = [
    {
      caseId: "case-1",
      caseVersion: 1,
      externalKey: "a",
      question: "Q",
      answer: "",
      expect: { intent: "order" },
      expected: null,
      expectedAnswer: null,
      metadata: { a: 1, b: 2 },
      tags: ["x"],
    },
  ];
  assert.deepEqual(diffRows(planned, db), {
    missing: [],
    extra: [],
    changed: [],
  });

  const reordered = [
    {
      ...db[0],
      metadata: { a: 1, b: 2, extraKey: true },
    },
  ];
  const diff = diffRows(planned, reordered);
  assert.equal(diff.changed.length, 1);
  assert.deepEqual(diff.changed[0].fields, ["metadata"]);
  assert.deepEqual(MIGRATION_TARGETS.map((t) => t.name).sort(), Object.keys(EXPECTED_COUNTS).sort());
});
