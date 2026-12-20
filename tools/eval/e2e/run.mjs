/**
 * 真实账号端到端 AI 客服验收 —— 编排入口。
 *
 *   node tools/eval/e2e/run.mjs
 *
 * 流程：
 *   预检（健康 / 管理员令牌 / judge 冒烟 / 题库）
 *   → 真实 OTP 账号池
 *   → 产品接口造前置数据（fixtures）
 *   → 知识 / 多轮 / 业务动作 / 读类 / 边界 用例
 *   → LLM 判定（回答自带的 sources，不查库统计）
 *   → reports/<ts>/summary.md + detail.json
 *
 * 每例结果单独落盘（.runtime/cases/），E2E_RESUME=1 可断点续跑。
 * 用例之间关单轮换会话；所有 HTTP（客户端 / admin / judge）共用
 * 一个节流器，对齐后端「60 次/分/IP」的全局限流。
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  REPO_ROOT,
  loadConfig,
} from "./config.mjs";
import { createHttpTransport } from "./http.mjs";
import {
  ensureAccounts,
  maskPhone,
  resolveOtpCode,
  saveAccounts,
} from "./provision.mjs";
import { createAdminApi, readBackendEnv } from "./admin.mjs";
import {
  buildSimulatorHistory,
  buildUserSimulationSpec,
} from "./answers.mjs";
import { createClientSession } from "./client.mjs";
import {
  buildActionCases,
  buildBoundaryCases,
  buildKnowledgeCases,
  buildReadCases,
  filterCasesToSubset,
  pairMultiTurn,
  selectSubsetFromFullRun,
} from "./cases.mjs";
import {
  applyDatasetArgsToEnv,
  assertDatasetSourceEnv,
  buildDatasetReportFields,
  buildGoldenFingerprintParts,
  loadDataset,
  parseDatasetArgs,
  resolveCacheRoot,
  resolveDatasetName,
  resolveDatasetVersionId,
  resolveOfflineMode,
  resolveRunVersionIds,
} from "./dataset-source.mjs";
import { prepareFixtures } from "./fixtures.mjs";
import {
  citedChunkIdsFor,
  citedDocIdsFor,
  fingerprint,
  judgeActionCase,
  judgeBoundaryCase,
  judgeGoldenAgreement,
  judgeKnowledgeCase,
  judgeReadCase,
  similarity,
} from "./judge.mjs";
import { writeReport } from "./report.mjs";
import {
  applyGrounding,
  collectMessageIds,
  loadGrounding,
} from "./traces.mjs";
import { metricSpecVersionForJudgeSpec } from "./metrics-spec.mjs";
import {
  buildRunContext,
  judgePromptVersionForSpec,
  runContextMismatches,
} from "./run-context.mjs";
import {
  buildExternalSnapshot,
  buildKnowledgeCreateFields,
  buildKnowledgeIngestFields,
  buildRunVersionFields,
  compareSummaryWithRecord,
  readServerCommitSha,
  summarizeExternalResults,
  toExternalResult,
} from "./external-sync.mjs";

const CASE_DIR_NAME = "cases";
const MULTI_PAIR_DEFAULT = 20;

/** 动作用例后续补答最多由用户模拟器驱动多少轮。 */
export const ACTION_MAX_FOLLOW_UP_STEPS = 12;

class ActionSimulatorError extends Error {
  constructor(message, partialResult) {
    super(message);
    this.name = "ActionSimulatorError";
    this.partialResult = partialResult;
  }
}

/** 后端 AI 配额耗尽时的兜底话术（日配额 / 会话配额共用同一句）。 */
export function isQuotaReply(text) {
  return /AI 使用上限|AI usage limit|Daily AI token limit|Session AI token limit|quota exceeded/i.test(
    String(text ?? ""),
  );
}

class QuotaExceededError extends Error {
  constructor(message = "账号今日 AI 配额已耗尽") {
    super(message);
    this.name = "QuotaExceededError";
  }
}

// ── 小工具 ────────────────────────────────────────────────────────────

function timestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function createLogger() {
  const started = Date.now();
  const stamp = () => {
    const seconds = ((Date.now() - started) / 1000).toFixed(1).padStart(7, " ");
    return `[e2e +${seconds}s]`;
  };
  return {
    log: (message) => console.log(`${stamp()} ${message}`),
    warn: (message) => console.warn(`${stamp()} WARN ${message}`),
    error: (message) => console.error(`${stamp()} ERROR ${message}`),
  };
}

function gitInfo() {
  const run = (args) =>
    execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  try {
    return {
      sha: run(["rev-parse", "--short", "HEAD"]),
      fullSha: run(["rev-parse", "HEAD"]),
      branch: run(["rev-parse", "--abbrev-ref", "HEAD"]),
    };
  } catch {
    return { sha: "unknown", fullSha: "unknown", branch: "unknown" };
  }
}

/**
 * 外部运行的四维归因元数据（跑一次就锁定，事后不再推断）。
 * - codeVersion：服务端 health 的 commitSha 优先（部署真值），其次
 *   `GIT_SHA`（CI 里没有 .git 也能记），最后本地 git sha
 * - gateMode：发布门禁当前模式（shadow 时数字与 enforce 不可直接对比）
 * - judgeSpecVersion：判官输入规范版本（默认 v7；答案事实契约开关开启时默认 v9，显式 v8 仍可回放）
 * - metricSpecVersion：指标定义版本（见 METRICS.md；v9 默认 8、v8 默认 7，旧判官默认 6）
 */
export function buildRunMetadata({
  env = process.env,
  git = gitInfo(),
  readEnv = readBackendEnv,
  serverCommitSha = null,
  answerFactContractEnabled = false,
} = {}) {
  const judgeSpecVersion =
    readEnv("EVAL_JUDGE_SPEC") || (answerFactContractEnabled ? "v9" : "v7");
  return {
    codeVersion:
      serverCommitSha || env.GIT_SHA || git.fullSha || git.sha || "unknown",
    gateMode: readEnv("AI_GROUNDING_GATE") || "shadow",
    judgeSpecVersion,
    metricSpecVersion:
      env.E2E_METRIC_SPEC_VERSION ||
      metricSpecVersionForJudgeSpec(judgeSpecVersion),
  };
}

/**
 * 读取答案事实契约开关（默认关闭）。读取失败按关闭处理，
 * 与后端「配置读取异常走注册表默认值」的保守口径一致。
 */
export async function readAnswerFactContractSwitch(admin, logger = console) {
  try {
    const data = await admin.getAiConfig("switches");
    const entry = (data?.items ?? []).find(
      (item) => item?.key === "switches.answerFactContractEnabled",
    );
    return entry?.value === true;
  } catch (error) {
    logger?.warn?.(
      `读取答案事实契约开关失败，按关闭处理：${error?.message ?? error}`,
    );
    return false;
  }
}

export { buildRunContext, judgePromptVersionForSpec } from "./run-context.mjs";

/**
 * 断点续跑缓存兼容性：只复用同一「判官输入规范 + 指标定义」版本组合的结果。
 * 旧缓存没有 `runVersion`（v6 之前）或任一版本不一致都丢弃重跑，
 * 避免旧 v5 结果混入 v6 汇总。
 */
export function isResumeCacheCompatible(cached, expected) {
  if (!cached || typeof cached !== "object") return false;
  const version = cached.runVersion;
  if (!version || typeof version !== "object") return false;
  if (version.metricSpecVersion !== expected.metricSpecVersion) return false;
  if (version.judgeSpecVersion !== expected.judgeSpecVersion) return false;
  const expectedPrompt =
    expected.judgePromptVersion ??
    judgePromptVersionForSpec(expected.judgeSpecVersion);
  if (expectedPrompt) {
    if (
      version.judgePromptVersion &&
      version.judgePromptVersion !== expectedPrompt
    ) {
      return false;
    }
    if (
      cached.status === "ok" &&
      version.judgePromptVersion !== expectedPrompt
    ) {
      return false;
    }
  }
  if (
    expected.datasetContractVersion &&
    version.datasetContractVersion !== undefined &&
    version.datasetContractVersion !== expected.datasetContractVersion
  ) {
    return false;
  }
  if (
    expected.requiredFactsFingerprint &&
    version.requiredFactsFingerprint !== undefined &&
    version.requiredFactsFingerprint !== expected.requiredFactsFingerprint
  ) {
    return false;
  }
  return true;
}

/** 报告落盘前统一脱敏：凭据类字段直接剔除，手机号打码。 */
const SECRET_KEYS = new Set([
  "confirmtoken",
  "token",
  "accesstoken",
  "refreshtoken",
  "otp",
  "otpcode",
  "csrf",
  "authorization",
  "password",
  "secret",
]);

const PHONE_PATTERN = /(\+63\d{9,10}|\b09\d{9}\b)/g;

export function maskPhonesInText(text) {
  return String(text).replace(PHONE_PATTERN, (match) => maskPhone(match));
}

export function sanitize(value) {
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (SECRET_KEYS.has(key.toLowerCase())) continue;
      out[key] = sanitize(item);
    }
    return out;
  }
  if (typeof value === "string") return maskPhonesInText(value);
  return value;
}

function caseFileName(config, id) {
  return path.join(
    config.runtimeDir,
    CASE_DIR_NAME,
    `${id.replace(/[^a-zA-Z0-9._-]+/g, "_")}.json`,
  );
}

function saveCaseResult(config, result) {
  const file = caseFileName(config, result.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(sanitize(result), null, 2)}\n`, {
    mode: 0o600,
  });
}

function loadCaseResults(config) {
  const dir = path.join(config.runtimeDir, CASE_DIR_NAME);
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      results.push(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")));
    } catch {
      // 半截文件（中断写入）直接忽略，重新跑该例
    }
  }
  return results;
}

// ── 账号池 ────────────────────────────────────────────────────────────

/**
 * 每账号一个 ClientSession（一个 socket），用例间互斥复用。
 * 优先轮转到下一个账号，避免单账号被连续打满日配额。
 */
/**
 * 从账号池里挑一个可用账号（纯函数，单测覆盖）。
 *
 * `reserved` 的账号留给动作/读类/边界用例——这些用例必须跑在「有地址、有
 * 余额、KYC 已过」的 fixture 账号上，一旦被知识题先把日配额烧完，整类用例
 * 就只能跳过。普通知识题只挑非保留账号；全部非保留账号都耗尽时才借用保留
 * 账号（宁可跑完，也不因为分池而死等）。
 */
export function pickPoolEntry(entries, cursor, { allowReserved = false } = {}) {
  const alive = entries.filter((entry) => !entry.exhausted);
  if (alive.length === 0) return null;
  const unpreferred = allowReserved ? alive : alive.filter((entry) => !entry.reserved);
  const usable = unpreferred.length > 0 ? unpreferred : alive;
  const start = cursor % entries.length;
  const rotated = usable.find((entry) => entry.index === start) ?? usable[0];
  const free = rotated && !rotated.busy ? rotated : usable.find((entry) => !entry.busy);
  return free ?? null;
}

function createAccountPool({
  accounts,
  config,
  transport,
  logger,
  onAccountsChange,
  reservedIndexes = [],
}) {
  const reserved = new Set(reservedIndexes);
  const entries = accounts.map((account, index) => ({
    index,
    account,
    busy: false,
    exhausted: false,
    reserved: reserved.has(index),
    primed: false,
    session: null,
  }));
  const waiters = [];
  let cursor = 0;

  function sessionFor(entry) {
    if (!entry.session) {
      entry.session = createClientSession(config, entry.account, {
        transport,
        logger,
        onTokenRefresh: (updated) => {
          if (updated) entry.account = updated;
          onAccountsChange?.(entries.map((item) => item.account));
        },
      });
    }
    return entry.session;
  }

  async function acquire({ userId = null, allowReserved = false } = {}) {
    if (userId) {
      const target = entries.find((entry) => entry.account.userId === userId);
      if (!target) throw new Error(`账号池里没有 userId=${userId} 的账号`);
      if (target.exhausted) throw new QuotaExceededError();
      while (target.busy) await new Promise((resolve) => waiters.push(resolve));
      target.busy = true;
      return target;
    }
    while (true) {
      const chosen = pickPoolEntry(entries, cursor, { allowReserved });
      if (!chosen) {
        const alive = entries.some((entry) => !entry.exhausted);
        throw new QuotaExceededError(
          alive ? "可用账号都在忙" : "所有账号今日 AI 配额已耗尽",
        );
      }
      if (!chosen.busy) {
        cursor = chosen.index + 1;
        chosen.busy = true;
        return chosen;
      }
      await new Promise((resolve) => waiters.push(resolve));
    }
  }

  /** 某账号今日 token 配额耗尽：之后不再分配给任何用例。 */
  function markExhausted(entry) {
    if (entry) entry.exhausted = true;
  }

  function release(entry) {
    entry.busy = false;
    for (const wake of waiters.splice(0)) wake();
  }

  return { entries, acquire, release, markExhausted, sessionFor };
}

// ── 轮次记录 ──────────────────────────────────────────────────────────

/** 把一次 send 的结果压成可落盘、可判定的形状（不含 confirmToken）。 */
function toRound(raw, rescued) {
  const reply = raw.reply;
  return {
    question: raw.question,
    outcome: raw.outcome,
    latencyMs: raw.latencyMs,
    repliedAt: raw.repliedAt,
    rescued: Boolean(rescued),
    socketDropped: Boolean(raw.socketDropped),
    errorMessage: raw.errorMessage ?? null,
    reply: reply
      ? {
          messageId: reply.messageId,
          content: reply.content,
          metaKind: reply.metaKind,
          sources: reply.sources,
        }
      : null,
    confirm: raw.confirm
      ? {
          action: raw.confirm.action ?? null,
          title: raw.confirm.title ?? null,
          summary: raw.confirm.summary ?? null,
          fields: raw.confirm.fields ?? null,
          needsOtp: Boolean(raw.confirm.needsOtp),
          expiresAt: raw.confirm.expiresAt ?? null,
          requestId: raw.confirm.requestId ?? null,
        }
      : null,
    transfer: raw.transfer
      ? { reason: raw.transfer.reason ?? raw.transfer.content ?? null }
      : null,
    events: (raw.events ?? []).map((event) => ({
      type: event.type,
      ...(event.type === "action_result_event" || event.type === "action_result"
        ? { data: event.data }
        : {}),
    })),
  };
}

/**
 * 发一轮；超时就 admin 把会话切回 AI 模式再重发一次。
 *
 * 「会话被人工认领 → AI 静默不回」是真实风险，这里显式记录 rescued，
 * 不把重发后的成功悄悄算成第一次就成功。
 */
async function sendTurn(runtime, session, question) {
  let raw = await session.send(question);
  let rescued = false;
  if (raw.outcome === "timeout" || raw.outcome === "disconnected") {
    // 断线时 session.send 会先重连再发；重发不隐藏，轮次里标 rescued。
    rescued = true;
    if (raw.outcome === "timeout") {
      await runtime.admin.setAiMode(session.conversationId).catch((error) => {
        runtime.logger.warn(
          `setAiMode 失败（${error?.message ?? error}）；仍重发一次`,
        );
      });
    }
    raw = await session.send(question);
    raw.firstTimedOut = true;
  }
  if (raw.outcome === "reply" && isQuotaReply(raw.reply?.content)) {
    throw new QuotaExceededError();
  }
  return { raw, round: toRound(raw, rescued) };
}

// ── 用例执行 ──────────────────────────────────────────────────────────

function baseResult(testCase) {
  return {
    id: testCase.id,
    kind: testCase.kind,
    action: testCase.action ?? null,
    assert: testCase.assert ?? null,
    expect: testCase.expect ?? null,
    mustMention: testCase.mustMention ?? null,
    lang: testCase.lang ?? null,
    domain: testCase.domain ?? null,
    sourceType: testCase.sourceType ?? null,
    expectedGroundingKind: testCase.expectedGroundingKind ?? null,
    expectedGroundingReason: testCase.expectedGroundingReason ?? null,
    manualQuestion: Boolean(testCase.manualQuestion),
    /** v5 correctness 的参照物；随 detail.json 落盘，供离线重判复用。 */
    expectedAnswer: testCase.expectedAnswer ?? null,
    /** v8 correctness 的判定范围（契约必答事实）；随 detail.json 落盘。 */
    requiredFacts: testCase.requiredFacts ?? null,
    status: "ok",
    startedAt: new Date().toISOString(),
    rounds: [],
    simulator: null,
    judge: null,
    skipReason: null,
    errorMessage: null,
  };
}

async function openFreshConversation(runtime, entry) {
  const session = runtime.pool.sessionFor(entry);
  if (!entry.primed) {
    // 上一次运行可能留下未关的会话（带着历史），先关掉再建新的
    await session.openConversation();
    await runtime.admin
      .closeConversation(session.conversationId)
      .catch((error) =>
        runtime.logger.warn(
          `首次清理旧会话失败（${error?.message ?? error}）`,
        ),
      );
    entry.primed = true;
  }
  await session.openConversation();
  return session;
}

async function closeQuietly(runtime, session) {
  const id = session.conversationId;
  if (!id) return;
  try {
    await runtime.admin.closeConversation(id);
  } catch (error) {
    runtime.logger.warn(
      `关单失败 ${id}（${error?.message ?? error}）；下一个用例可能复用旧会话`,
    );
  }
}

async function runTurns(runtime, session, turns) {
  const rounds = [];
  for (const turn of turns) {
    const { round } = await sendTurn(runtime, session, turn);
    rounds.push(round);
  }
  return rounds;
}

async function runKnowledgeCase(runtime, testCase, session) {
  const result = baseResult(testCase);
  result.expectedDocIds = testCase.expectedDocIds ?? [];
  const rounds = await runTurns(runtime, session, testCase.turns);
  result.rounds = rounds;
  result.judge = await judgeKnowledgeCase({
    admin: runtime.admin,
    testCase,
    rounds,
    judgeConcurrency: runtime.config.judgeConcurrency,
    judgeSpecVersion: runtime.judgeSpecVersion,
  });
  return result;
}

async function runMultiCase(runtime, testCase, session) {
  const result = baseResult(testCase);
  result.expectedDocIds = testCase.expectedDocIds ?? [];
  const rounds = await runTurns(runtime, session, testCase.turns);
  result.rounds = rounds;
  const first = rounds[0]?.reply?.content ?? "";
  const second = rounds[1]?.reply?.content ?? "";
  result.repeatSimilarity = first && second ? similarity(first, second) : null;
  result.judge = await judgeKnowledgeCase({
    admin: runtime.admin,
    testCase,
    rounds,
    judgeConcurrency: runtime.config.judgeConcurrency,
    judgeSpecVersion: runtime.judgeSpecVersion,
  });
  return result;
}

async function runReadCase(runtime, testCase, session) {
  const result = baseResult(testCase);
  const rounds = await runTurns(runtime, session, testCase.turns);
  result.rounds = rounds;
  result.judge = await judgeReadCase({
    admin: runtime.admin,
    testCase,
    rounds,
  });
  return result;
}

async function runBoundaryCase(runtime, testCase, session) {
  const result = baseResult(testCase);
  const rounds = await runTurns(runtime, session, testCase.turns);
  result.rounds = rounds;
  result.judge = judgeBoundaryCase({ testCase, rounds });
  return result;
}

export async function runActionCase(runtime, testCase, session) {
  const result = baseResult(testCase);
  const rounds = [];
  const fixture = runtime.fixtureSets?.[testCase.fixtureIndex ?? 0] ?? null;
  let spec;
  try {
    spec = buildUserSimulationSpec({
      action: testCase.action,
      testCase,
      slots: fixture?.slots ?? {},
    });
  } catch (error) {
    throw new ActionSimulatorError(
      `用户模拟输入准备失败：${error?.message ?? error}`,
      { rounds, simulator: null },
    );
  }

  let rawConfirm = null;
  let stopReason = null;
  const provenance = { vendor: null, model: null, promptVersion: null };
  let simulatorTurns = 0;

  const simulatorSnapshot = (errorMessage = null) => ({
    vendor: provenance.vendor,
    model: provenance.model,
    promptVersion: provenance.promptVersion,
    stopReason,
    turns: simulatorTurns,
    ...(errorMessage ? { error: errorMessage } : {}),
  });
  const captureProvenance = (response) => {
    if (typeof response?.vendor === "string") provenance.vendor = response.vendor;
    if (typeof response?.model === "string") provenance.model = response.model;
    if (typeof response?.promptVersion === "string") {
      provenance.promptVersion = response.promptVersion;
    }
  };
  const failSimulator = (reason, message) => {
    stopReason = reason;
    throw new ActionSimulatorError(message, {
      rounds,
      simulator: simulatorSnapshot(message),
    });
  };

  // 初始 scripted turns 仍按原脚本发送；拿到确认卡即停。
  for (const turn of testCase.turns ?? []) {
    const { raw, round } = await sendTurn(runtime, session, turn);
    round.source = "scripted";
    rounds.push(round);
    if (raw.outcome === "confirm") {
      rawConfirm = raw.confirm;
      break;
    }
  }
  if (rawConfirm) stopReason = "confirm_card";

  // AI 追问或邀请确认时，由受控用户模拟器仅按 facts 生成下一句；
  // 失败显式报错，不回退正则、不判通过。
  for (let step = 0; !rawConfirm && step < ACTION_MAX_FOLLOW_UP_STEPS; step += 1) {
    const history = buildSimulatorHistory(rounds);
    let response;
    try {
      response = await runtime.admin.simulateUserTurn({
        action: spec.action,
        goal: spec.goal,
        facts: spec.facts,
        history,
      });
    } catch (error) {
      failSimulator(
        "simulator_error",
        `用户模拟器调用失败：${error?.message ?? error}`,
      );
    }
    captureProvenance(response);
    if (
      !response ||
      typeof response !== "object" ||
      typeof response.stop !== "boolean"
    ) {
      failSimulator("simulator_error", "用户模拟器返回格式无效");
    }
    if (response.stop) {
      stopReason = "simulator_stop";
      break;
    }
    const reply = typeof response.reply === "string" ? response.reply.trim() : "";
    if (!reply) {
      failSimulator("simulator_stalled", "用户模拟器返回空回复");
    }
    const previousUser = [...history]
      .reverse()
      .find((message) => message.role === "user")
      ?.content?.trim()
      .toLowerCase();
    if (previousUser && reply.toLowerCase() === previousUser) {
      failSimulator("simulator_stalled", "用户模拟器重复上一句用户回复");
    }
    const { raw, round } = await sendTurn(runtime, session, reply);
    round.source = "simulator";
    round.followUp = true;
    rounds.push(round);
    simulatorTurns += 1;
    if (raw.outcome === "confirm") {
      rawConfirm = raw.confirm;
      stopReason = "confirm_card";
      break;
    }
  }
  if (!rawConfirm && !stopReason) stopReason = "max_steps";

  result.rounds = rounds;
  result.simulator = simulatorSnapshot();

  // 写操作样本一律不执行（eval-run-integrity D8）：
  // 拿到确认卡片就停，不调 session.confirm，也不做执行后的读接口核验。
  // 通过与否只看卡片字段；需要真实执行验收时另立隔离环境 change。
  result.confirmOutcome = null;
  result.confirmError = null;
  result.judge = await judgeActionCase({
    admin: runtime.admin,
    testCase,
    rounds,
  });
  return result;
}

const KIND_RUNNERS = {
  knowledge: runKnowledgeCase,
  negative: runKnowledgeCase,
  multi: runMultiCase,
  read: runReadCase,
  boundary: runBoundaryCase,
  action: runActionCase,
};

async function runOne(runtime, testCase, entry) {
  const startedAt = Date.now();
  const session = await openFreshConversation(runtime, entry);
  const result = baseResult(testCase);
  // 记下会话 id：后续可用 admin API（?conversationId=）复查，不必依赖 DB
  result.conversationId = session.conversationId ?? null;
  try {
    const runner = KIND_RUNNERS[testCase.kind];
    if (!runner) throw new Error(`未知用例类型 ${testCase.kind}`);
    const value = await runner(runtime, testCase, session);
    Object.assign(result, value, {
      status: "ok",
      startedAt: result.startedAt,
      elapsedMs: Date.now() - startedAt,
    });
    return result;
  } catch (error) {
    if (error instanceof QuotaExceededError) {
      // 配额耗尽不是答案质量失败：显式跳过，并把该账号从池里摘掉。
      runtime.pool.markExhausted(entry);
      result.status = "skipped";
      result.skipReason = error.message;
      result.elapsedMs = Date.now() - startedAt;
      runtime.logger.warn(`${testCase.id} 跳过：${error.message}`);
      return result;
    }
    if (error?.partialResult && typeof error.partialResult === "object") {
      Object.assign(result, error.partialResult);
    }
    result.status = "error";
    result.errorMessage = error?.message ?? String(error);
    result.elapsedMs = Date.now() - startedAt;
    runtime.logger.warn(`${testCase.id} 执行失败：${result.errorMessage}`);
    return result;
  } finally {
    await closeQuietly(runtime, session);
  }
}

// ── 用例清单 ──────────────────────────────────────────────────────────

function skippedResult(testCase, reason) {
  return {
    ...baseResult(testCase),
    status: "skipped",
    skipReason: reason,
    rounds: [],
  };
}

function isSkippedByConfig(config, testCase) {
  const keys = [testCase.id, testCase.id.split(":")[1], testCase.kind];
  return keys.some((key) => key && config.skip.has(String(key).toLowerCase()));
}

function blockedReason(fixtures, prepareKey) {
  const blocker = (fixtures?.blockers ?? []).find((item) => item.step === prepareKey);
  return blocker?.reason ?? `前置步骤 ${prepareKey} 未就绪`;
}

/**
 * 前置数据分散在多个账号时，把用例轮流分给它们：每个用例只跑一次，
 * 但用「它将要落到的那个账号」的槽位渲染问句（订单号、券码都是账号相关的）。
 */
function assignCases(build, sets) {
  const rendered = sets.map((set, index) =>
    build(set.slots ?? {}).map((item) => ({ ...item, fixtureIndex: index })),
  );
  const max = Math.max(...rendered.map((list) => list.length));
  const out = [];
  for (let index = 0; index < max; index += 1) {
    const candidate = rendered[index % rendered.length]?.[index];
    if (candidate) out.push(candidate);
  }
  return out;
}

function buildCases(config, fixtureSets = [], allGoldens = []) {
  if (!Array.isArray(allGoldens) || allGoldens.length === 0) {
    throw new Error("buildCases 需要已发布数据集用例（不得回退仓库 JSONL）");
  }
  const withDocs = allGoldens.filter((item) => item.expectedDocIds.length > 0);
  const sets = fixtureSets.length > 0 ? fixtureSets : [{ slots: {} }];

  const knowledge = buildKnowledgeCases(allGoldens, {
    limit: config.knowledgeLimit,
  });
  const multi = pairMultiTurn(withDocs, {
    maxPairs: config.multiLimit > 0 ? config.multiLimit : MULTI_PAIR_DEFAULT,
  });

  let actions = assignCases(buildActionCases, sets);
  if (config.actions) {
    const wanted = new Set(config.actions.map((item) => item.toLowerCase()));
    actions = actions.filter(
      (item) =>
        wanted.has(item.action.toLowerCase()) ||
        wanted.has(item.id.split(":")[1]?.toLowerCase() ?? ""),
    );
  }

  const reads = assignCases(buildReadCases, sets);
  const boundaries = assignCases(buildBoundaryCases, sets);

  const wantedKinds = config.kinds ? new Set(config.kinds) : null;
  const keepKinds = (item) => {
    if (!wantedKinds) return true;
    if (item.kind === "negative") return wantedKinds.has("knowledge") || wantedKinds.has("negative");
    return wantedKinds.has(item.kind);
  };

  const built = [
    ...knowledge,
    ...multi,
    ...actions,
    ...reads,
    ...boundaries,
  ].filter(keepKinds);
  // 子集：caseId 集合来自上次全量运行的 datasetSnapshot.cases；
  // buildCases 只负责把当前能装配的用例收窄到这些 id。
  if (config.scope === "subset") {
    const selected = filterCasesToSubset(built, config.subsetCaseIds ?? []);
    config.subsetExcluded = built.length - selected.length;
    return selected;
  }
  config.subsetExcluded = 0;
  return built;
}

/**
 * 读取冻结语料固定文件（landing-50/corpus.json）；读不到只返回 null，
 * 校验失败时仍能按指纹本身报错，漂移明细作为附加信息。
 */
function readCorpusPin(file) {
  if (!file) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** 对比固定文件与当前语料，列出变更/新增/移除的文档。 */
function describeCorpusDrift(pinned, current) {
  if (!pinned?.documents || !Array.isArray(current?.docs)) return "";
  const currentByDoc = new Map(current.docs.map((doc) => [doc.docId, doc]));
  const lines = [];
  for (const [docId, pin] of Object.entries(pinned.documents)) {
    const now = currentByDoc.get(docId);
    if (!now) {
      lines.push(`${docId}: 已从语料移除`);
      continue;
    }
    if (now.activeVersion !== pin.activeVersion) {
      lines.push(`${docId}: v${pin.activeVersion} → v${now.activeVersion}`);
    } else if (now.activeChunkHash !== pin.activeChunkHash) {
      lines.push(`${docId}: 内容变更（v${now.activeVersion}）`);
    }
  }
  for (const docId of currentByDoc.keys()) {
    if (!pinned.documents[docId]) lines.push(`${docId}: 新增文档`);
  }
  return lines.length
    ? `\n漂移文档：\n${lines.map((line) => `  - ${line}`).join("\n")}`
    : "";
}

// ── 主流程 ────────────────────────────────────────────────────────────

export async function main(env = process.env) {
  const logger = createLogger();
  const config = loadConfig(env);
  // 提现二段的 OTP 与建号共用同一个 dev 固定码
  config.otpCode = resolveOtpCode(config, { env, logger });

  const stats = { requests: 0, throttled: 0, retries: 0 };
  const transport = createHttpTransport(config, { stats });
  // 客户端、admin、judge 共用同一个节流器与同一份计数：
  // 后端的全局限流是 60 次/分/IP，三类请求一起算。
  const admin = createAdminApi(config, {
    logger,
    throttle: transport.throttle,
    stats,
  });

  const runtime = { config, logger, transport, admin, stats, pool: null, fixtureSets: [] };

  // ── 数据集来源：只读 DB 已发布版本（默认 active；支持版本钉住与显式离线缓存）──
  assertDatasetSourceEnv(env);
  const datasetName = resolveDatasetName(env);
  const dataset = await loadDataset({
    request: (route, options) => admin.request(route, options),
    datasetName,
    versionId: resolveDatasetVersionId(env),
    offline: resolveOfflineMode(env),
    cacheRoot: resolveCacheRoot(env),
    env,
    logger,
  });
  logger.log(
    `数据集：${dataset.provenance.datasetName} v${dataset.provenance.version}` +
      `（${dataset.provenance.versionId}，${dataset.items.length} 条，` +
      `${dataset.offline ? "离线缓存" : "DB 已发布版本"}，` +
      `contentHash=${dataset.provenance.contentHash}）`,
  );

  // 冻结题集先校验语料指纹：在任何建号/前置数据之前失败，避免跑一半才发现漂移。
  // 该校验与 E2E_DISABLE_EXTERNAL_SYNC 独立。
  const requiredCorpusFingerprint =
    env.E2E_REQUIRE_CORPUS_FINGERPRINT?.trim() || null;
  if (requiredCorpusFingerprint) {
    let corpus;
    try {
      corpus = await admin.getCorpusFingerprint();
    } catch (error) {
      throw new Error(
        `E2E_REQUIRE_CORPUS_FINGERPRINT 已设置，但读取语料指纹失败：` +
          `${error?.message ?? error}`,
      );
    }
    const actual = corpus?.fingerprint ?? null;
    if (!actual) {
      throw new Error(
        "E2E_REQUIRE_CORPUS_FINGERPRINT 已设置，但接口未返回语料指纹",
      );
    }
    if (actual !== requiredCorpusFingerprint) {
      const drift = describeCorpusDrift(
        readCorpusPin(env.E2E_CORPUS_PIN_FILE),
        corpus,
      );
      throw new Error(
        `语料指纹不匹配：期望 ${requiredCorpusFingerprint}，实际 ${actual}。` +
          `先按 landing-50/README.md 恢复并重新固定语料。${drift}`,
      );
    }
    logger.log(`语料指纹校验通过：${actual}`);
  }

  logger.log(`目标：${config.apiBaseUrl}（${config.businessId} / ${config.trafficSource}）`);

  const fingerprintParts = buildGoldenFingerprintParts({
    items: dataset.items,
  });

  const health = await runtime.transport.request("/v1/health");
  const healthy = health?.ok === true || health?.status === "ok";
  const serverCommitSha = readServerCommitSha(health);
  logger.log(
    `后端健康：${healthy ? "ok" : JSON.stringify(health)}` +
      (serverCommitSha ? `（commit ${serverCommitSha.slice(0, 8)}）` : ""),
  );
  if (!healthy) {
    throw new Error(`后端健康检查未通过（health=${JSON.stringify(health)}）`);
  }

  const adminSource = await admin.whoami();
  logger.log(`管理员令牌来源：${adminSource}`);

  // ── 子集映射：只信上次全量运行的用例快照，不解析 golden ──
  if (config.scope === "subset") {
    let baseRun = null;
    if (config.baseRunId) {
      try {
        baseRun = await admin.getEvalRun(config.baseRunId);
      } catch (error) {
        throw new Error(
          `需先跑一次全量：读取 E2E_BASE_RUN_ID=${config.baseRunId} 失败（${error?.message ?? error}）`,
        );
      }
    }
    const selection = selectSubsetFromFullRun(baseRun, config.docIds, {
      includeNegatives: config.includeNegatives,
    });
    if (selection.error) throw new Error(selection.error);
    config.subsetCaseIds = selection.caseIds;
    logger.log(
      `子集映射：全量快照 ${baseRun.datasetSnapshot.cases.length} 条 → ` +
        `受影响 ${selection.caseIds.length} 条（文档 ${config.docIds.join(", ")}）`,
    );
  }

  const allGoldens = dataset.items;
  const positives = allGoldens.filter((item) => item.expectedDocIds.length > 0);
  logger.log(
    `题库：${allGoldens.length} 条（正样本 ${positives.length} / 负样本 ${allGoldens.length - positives.length}）`,
  );
  if (allGoldens.length === 0) throw new Error("题库为空");

  const smoke = await admin.judgeFaithfulness({
    question: "How long does a refund take?",
    answer: "Refunds are processed within 7 business days.",
    sources: [
      {
        title: "refund-policy",
        content: "Refunds are processed within 7 business days after approval.",
      },
    ],
    requiredFacts: [
      {
        factId: "smoke-refund-time",
        factText: "Refunds are processed within 7 business days.",
        essentiality: "must_have",
        sourceRefs: [{ docKey: "refund-policy" }],
      },
    ],
  });
  if (!smoke || typeof smoke.faithful !== "boolean") {
    throw new Error("RAG judge 冒烟未返回 faithful 字段，判定链路不可用");
  }
  logger.log(`judge 冒烟通过（faithful=${smoke.faithful}）`);

  // ── 账号 ──
  logger.log(`准备 ${config.accountCount} 个真实账号…`);
  const { accounts, created, reused } = await ensureAccounts(config, { logger });
  logger.log(
    `账号池就绪：${maskPhone(accounts[0]?.phone)} 等 ${accounts.length} 个` +
      `（新建 ${created}，复用 ${reused}）`,
  );

  // ── 前置数据（产品接口） ──
  //
  // 动作/读类/边界用例依赖账号里的真实数据（地址、KYC、余额、抽奖券、订单），
  // 这些数据必须建在用例实际使用的账号上。全压在一个账号会撞「每用户每天
  // 20 万 token」的 AI 配额，所以按 E2E_FIXTURE_ACCOUNTS 分散到多个账号，
  // 用例在这些账号之间轮转。
  const needsFixtures = !config.kinds || config.kinds.some((kind) =>
    ["action", "read", "boundary"].includes(kind),
  );
  const fixtureOffset = needsFixtures
    ? Math.min(config.fixtureAccountOffset, Math.max(accounts.length - 1, 0))
    : 0;
  const fixtureCount = needsFixtures
    ? Math.min(config.fixtureAccounts, accounts.length - fixtureOffset)
    : 0;
  const fixtureIndexes = Array.from(
    { length: fixtureCount },
    (_, index) => fixtureOffset + index,
  );

  runtime.pool = createAccountPool({
    accounts,
    config,
    transport,
    logger,
    reservedIndexes: fixtureIndexes,
    onAccountsChange: (list) => saveAccounts(config.runtimeDir, list),
  });

  const fixtureSets = [];
  if (needsFixtures) {
    logger.log(
      `准备业务前置数据（${fixtureCount} 个账号 #${fixtureOffset + 1}` +
        `–#${fixtureOffset + fixtureCount}：admin 券/KYC/余额 + 客户端下单/地址）…`,
    );
    for (const entry of runtime.pool.entries.slice(
      fixtureOffset,
      fixtureOffset + fixtureCount,
    )) {
      const session = runtime.pool.sessionFor(entry);
      // eslint-disable-next-line no-await-in-loop
      const set = await prepareFixtures({ admin, client: session, logger });
      fixtureSets.push(set);
    }
  }
  runtime.fixtureSets = fixtureSets;

  // ── 用例清单 ──
  const allCases = buildCases(config, fixtureSets, allGoldens).map((testCase) => {
    const fixture = fixtureSets[testCase.fixtureIndex ?? 0] ?? null;
    const pinned =
      fixture && ["action", "read", "boundary"].includes(testCase.kind)
        ? { ...testCase, pinUserId: fixture.userId }
        : testCase;
    if (pinned.skipReason) {
      return { ...pinned, presetSkip: pinned.skipReason };
    }
    if (pinned.prepareKey && pinned.prepareKey !== "none") {
      if (fixture?.ready?.[pinned.prepareKey] === false) {
        return { ...pinned, presetSkip: blockedReason(fixture, pinned.prepareKey) };
      }
    }
    if (isSkippedByConfig(config, pinned)) {
      return { ...pinned, presetSkip: "E2E_SKIP" };
    }
    return pinned;
  });

  if (config.scope === "subset") {
    logger.log(
      `子集执行：选中 ${allCases.length} 条，过滤 ${config.subsetExcluded ?? 0} 条` +
        `（映射 ${config.subsetCaseIds?.length ?? 0} 条，未装配 ${Math.max(
          (config.subsetCaseIds?.length ?? 0) - allCases.length,
          0,
        )} 条）`,
    );
  }

  const answerFactContractEnabled = await readAnswerFactContractSwitch(
    admin,
    logger,
  );
  const syncCases = allCases.filter((item) => !item.presetSkip);
  const snapshot = buildExternalSnapshot(syncCases, {
    fingerprint,
    goldenParts: fingerprintParts,
  });
  const snapshotIds = new Set(snapshot.cases.map((item) => item.caseId));
  const runMetadata = buildRunMetadata({
    env,
    serverCommitSha,
    answerFactContractEnabled,
  });
  // 统一运行上下文：版本字段只在这一处派生，报告/缓存/外部运行共用。
  const runContext = buildRunContext({
    judgeSpecVersion: runMetadata.judgeSpecVersion,
    metricSpecVersion: runMetadata.metricSpecVersion,
    cases: snapshot.cases,
  });
  const contextIssues = runContextMismatches(runContext);
  if (contextIssues.length > 0) {
    logger.warn(`运行上下文版本组合不一致：${contextIssues.join("；")}`);
  }
  logger.log(
    `运行上下文：族 ${runContext.metricFamily} / 指标 ${runContext.metricSpecVersion} / ` +
      `判官 ${runContext.judgeSpecVersion} / 提示词 ${runContext.judgePromptVersion} / ` +
      `契约 ${runContext.datasetContractVersion} / ` +
      `requiredFacts 指纹 ${runContext.requiredFactsFingerprint?.slice(0, 12) ?? "缺失"}`,
  );
  runtime.judgeSpecVersion = runContext.judgeSpecVersion;
  const resumeExpectedVersion = {
    judgeSpecVersion: runContext.judgeSpecVersion,
    metricSpecVersion: runContext.metricSpecVersion,
    judgePromptVersion: runContext.judgePromptVersion,
    datasetContractVersion: runContext.datasetContractVersion,
    requiredFactsFingerprint: runContext.requiredFactsFingerprint,
  };
  const attachRunVersion = (result) => ({
    ...result,
    runVersion: {
      judgeSpecVersion: runContext.judgeSpecVersion,
      metricSpecVersion: runContext.metricSpecVersion,
      judgePromptVersion: runContext.judgePromptVersion,
      datasetContractVersion: runContext.datasetContractVersion,
      requiredFactsFingerprint: runContext.requiredFactsFingerprint,
    },
  });

  const existing = config.resume ? loadCaseResults(config) : [];
  if (!config.resume) {
    const dir = path.join(config.runtimeDir, CASE_DIR_NAME);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const done = new Map(existing.map((item) => [item.id, item]));

  const results = new Map();
  const queue = [];
  let reusedFromResume = 0;
  let legacyActionCacheDropped = 0;
  let staleVersionCacheDropped = 0;
  for (const testCase of allCases) {
    const cached = done.get(testCase.id);
    // 旧口径 action 缓存没有 simulator 留痕：不复用，避免与模拟器口径混算。
    const legacyActionCache =
      cached &&
      testCase.kind === "action" &&
      !Object.prototype.hasOwnProperty.call(cached, "simulator");
    // 判官口径/指标版本不同的旧缓存（含无版本信息的 v5 及更早结果）不复用。
    const staleVersionCache =
      cached && !isResumeCacheCompatible(cached, resumeExpectedVersion);
    if (legacyActionCache || staleVersionCache) {
      done.delete(testCase.id);
      if (staleVersionCache) staleVersionCacheDropped += 1;
      else legacyActionCacheDropped += 1;
    } else if (cached) {
      results.set(testCase.id, cached);
      reusedFromResume += 1;
      continue;
    }
    if (testCase.presetSkip) {
      const skipped = skippedResult(testCase, testCase.presetSkip);
      results.set(testCase.id, skipped);
      saveCaseResult(config, attachRunVersion(skipped));
      continue;
    }
    queue.push(testCase);
  }

  if (legacyActionCacheDropped > 0) {
    logger.warn(
      `断点续跑：丢弃 ${legacyActionCacheDropped} 条旧口径 action 缓存（缺少 simulator 留痕）并重跑`,
    );
  }
  if (staleVersionCacheDropped > 0) {
    logger.warn(
      `断点续跑：丢弃 ${staleVersionCacheDropped} 条版本不一致的旧缓存` +
        `（期望判官 ${resumeExpectedVersion.judgeSpecVersion} / 指标 ${resumeExpectedVersion.metricSpecVersion}）并重跑`,
    );
  }
  if (reusedFromResume > 0) {
    logger.log(`断点续跑：复用 ${reusedFromResume} 个已完成用例`);
  }
  logger.log(`待执行：${queue.length} 个用例，并发 ${config.concurrency}`);

  // ── 外部运行记录（EXTERNAL）──
  //
  // 双写：JSON 报告仍是主产物，这一份只是把本轮结果登记到 ai_eval_runs，
  // 让「和哪轮比、口径变没变」有据可查。任何写库失败都只告警，不阻断验收。
  const externalSyncEnabled = env.E2E_DISABLE_EXTERNAL_SYNC !== "1";
  // 开跑前读一次语料指纹；读不到就上送空，服务端会按缺失标 stable=false。
  let knowledgeFingerprintBefore = null;
  if (externalSyncEnabled) {
    try {
      const corpus = await admin.getCorpusFingerprint();
      knowledgeFingerprintBefore = corpus?.fingerprint ?? null;
      logger.log(
        `语料指纹（开跑前）：${knowledgeFingerprintBefore ?? "缺失"}`,
      );
    } catch (error) {
      logger.warn(
        `语料指纹读取失败（开跑前，证据将记 stable=false）：${error?.message ?? error}`,
      );
    }
  }
  let externalRunId = null;
  let runVersions = null;
  if (!externalSyncEnabled) {
    logger.log("E2E_DISABLE_EXTERNAL_SYNC=1：跳过外部评测运行写入");
  } else if (syncCases.length === 0) {
    logger.warn("没有可登记的用例，跳过外部评测运行");
  } else if (dataset.offline) {
    // 离线缓存运行不能确认为当前服务端已发布基线，不登记外部运行/基线。
    logger.warn(
      "离线缓存运行（offline=true）不登记外部评测运行与基线；JSON 报告仍会生成并记录 provenance",
    );
  } else {
    try {
      // 运行必须钉住数据集版本与映射版本；解析失败就不登记运行（JSON 报告照常）。
      runVersions = await resolveRunVersionIds(admin, {
        datasetName,
        pinnedVersion: dataset.provenance,
        logger,
      });
      logger.log(
        `运行钉版本：数据集 v${runVersions.datasetVersion ?? "?"}` +
          `（${runVersions.datasetVersionId}），映射 v${runVersions.variableMappingVersion ?? "?"}` +
          `（${runVersions.variableMappingVersionId}）`,
      );
      const run = await admin.createExternalEvalRun({
        ...buildRunVersionFields(runVersions),
        datasetFingerprint: snapshot.datasetFingerprint,
        cases: snapshot.cases,
        datasetSource: "db",
        ...runMetadata,
        judgePromptVersion: runContext.judgePromptVersion,
        ...buildKnowledgeCreateFields({
          scope: config.scope,
          fingerprintBefore: knowledgeFingerprintBefore,
        }),
      });
      externalRunId = run?.id ?? null;
      logger.log(
        `外部评测运行：${externalRunId}（代码 ${runMetadata.codeVersion.slice(0, 8)}，` +
          `门禁 ${runMetadata.gateMode}，判官 ${runMetadata.judgeSpecVersion}，` +
          `指标 ${runMetadata.metricSpecVersion}）`,
      );
    } catch (error) {
      logger.warn(
        `外部评测运行创建失败（JSON 报告仍会生成）：${error?.message ?? error}`,
      );
    }
  }
  const blockers = fixtureSets.flatMap((set) => set.blockers ?? []);
  if (blockers.length) {
    logger.warn(`${blockers.length} 个前置步骤未就绪，相关用例会显式跳过`);
  }

  // ── 执行 ──
  const total = queue.length;
  let completed = 0;
  const startedAt = new Date();

  async function worker() {
    while (queue.length > 0) {
      const testCase = queue.shift();
      let entry = null;
      let result;
      try {
        entry = await runtime.pool.acquire(
          testCase.pinUserId ? { userId: testCase.pinUserId } : undefined,
        );
        result = await runOne(runtime, testCase, entry);
      } catch (error) {
        result = {
          ...baseResult(testCase),
          status: error instanceof QuotaExceededError ? "skipped" : "error",
          skipReason:
            error instanceof QuotaExceededError ? error.message : null,
          errorMessage:
            error instanceof QuotaExceededError ? null : error?.message ?? String(error),
        };
      } finally {
        if (entry) runtime.pool.release(entry);
      }
      results.set(result.id, result);
      saveCaseResult(config, attachRunVersion(result));
      completed += 1;
      const badge =
        result.status === "ok"
          ? result.judge?.pass === false
            ? "✗"
            : "✓"
          : result.status === "error"
            ? "!"
            : "·";
      logger.log(`[${completed}/${total}] ${badge} ${result.id}`);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(config.concurrency, Math.max(queue.length, 1)) }, () =>
      worker(),
    ),
  );

  // ── 清理 ──
  for (const entry of runtime.pool.entries) {
    if (!entry.session) continue;
    await closeQuietly(runtime, entry.session);
    entry.session.close();
  }

  // ── 报告 ──
  let cases = allCases.map((testCase) => results.get(testCase.id)).filter(Boolean);

  // 依据来源：一次只读查询补齐（兜底 / 工具 / 知识库 / 无依据分组）
  try {
    const grounding = loadGrounding({ messageIds: collectMessageIds(cases) });
    cases = applyGrounding(cases, grounding);
    // 实时判定时按「回答有没有引用」推断可能是 none，traces 显示其实检索到了 → 补判 B
    const missing = cases.filter(
      (item) =>
        item.status === "ok" &&
        item.judge?.grounding?.kind === "kb" &&
        item.judge?.goldenAgreement?.applicable === true &&
        item.judge.goldenAgreement.faithful == null &&
        !item.judge.goldenAgreement.verdict &&
        item.judge.goldenAgreement.referenceKind !== "missing" &&
        !item.judge.goldenAgreement.errorKind &&
        (item.expectedDocIds ?? []).length > 0,
    );
    for (const item of missing) {
      const last = item.rounds?.[item.rounds.length - 1];
      const sources = last?.reply?.sources ?? [];
      item.judge.goldenAgreement = await judgeGoldenAgreement({
        admin: runtime.admin,
        question: last?.question ?? item.question ?? "",
        answer: last?.reply?.content ?? "",
        expectedAnswer: item.expectedAnswer ?? null,
        requiredFacts: item.requiredFacts ?? null,
        expectedDocIds: item.expectedDocIds,
        citedDocIds: citedDocIdsFor(item.expectedDocIds, sources),
        citedChunkIds: citedChunkIdsFor(item.expectedDocIds, sources),
        judgeSpecVersion: runtime.judgeSpecVersion,
      });
    }
    if (missing.length > 0) {
      logger.log(`依据来源补判：${missing.length} 条（实时判定时未识别为知识库依据）`);
    }
  } catch (error) {
    logger.warn(
      `依据来源关联失败（报告仍会生成，旧口径不受影响）：${error?.message ?? error}`,
    );
  }

  // ── 外部运行收尾：写结果并置 COMPLETED / FAILED ──
  let externalRun = externalRunId
    ? { id: externalRunId, status: "running" }
    : {
        id: null,
        status: externalSyncEnabled ? "unavailable" : "disabled",
      };
  // 收尾前再读一次：与开跑前相同才说明本轮语料稳定，可作为发布证据。
  let knowledgeFingerprintAfter = null;
  if (externalRunId) {
    try {
      const corpus = await admin.getCorpusFingerprint();
      knowledgeFingerprintAfter = corpus?.fingerprint ?? null;
      logger.log(
        `语料指纹（收尾前）：${knowledgeFingerprintAfter ?? "缺失"}` +
          (knowledgeFingerprintBefore &&
          knowledgeFingerprintAfter &&
          knowledgeFingerprintBefore !== knowledgeFingerprintAfter
            ? "（本轮语料发生变化，证据不可用）"
            : ""),
      );
    } catch (error) {
      logger.warn(
        `语料指纹读取失败（收尾前，证据将记 stable=false）：${error?.message ?? error}`,
      );
    }
  }
  if (externalRunId) {
    try {
      const payload = cases
        .filter((item) => snapshotIds.has(item.id))
        .map(toExternalResult);
      await admin.ingestExternalEvalResults(externalRunId, {
        cases: payload,
        status: "COMPLETED",
        ...buildKnowledgeIngestFields({
          fingerprintBefore: knowledgeFingerprintBefore,
          fingerprintAfter: knowledgeFingerprintAfter,
        }),
      });
      externalRun.status = "completed";
      logger.log(`外部评测结果已写入：${externalRunId}（${payload.length} 条）`);

      // 读回库内 summary：报告的「运行记录与基线」段与本地复核都以它为准。
      try {
        const record = await admin.getEvalRun(externalRunId);
        const summary = record?.summary ?? null;
        externalRun.baselineRunId = record?.baselineRunId ?? null;
        externalRun.isBaseline = Boolean(record?.isBaseline);
        externalRun.summary = summary;
        // 运行钉住的配置快照（库内回读），报告按它渲染，不跟随当前激活版本。
        externalRun.pinnedVersions = record?.pinnedVersions ?? null;
        externalRun.consistency = compareSummaryWithRecord(
          summarizeExternalResults(payload, {
            scope: config.scope,
            selectedCaseCount: snapshot.cases.length,
          }),
          summary,
        );
        if (!externalRun.consistency.ok) {
          logger.warn(
            `库内 summary 与本地复核不一致：${externalRun.consistency.mismatches
              .map((item) => item.field)
              .join(", ")}`,
          );
        }
      } catch (recordError) {
        logger.warn(
          `运行记录读回失败（报告缺少库内对比段）：${recordError?.message ?? recordError}`,
        );
      }
    } catch (error) {
      externalRun.status = "failed";
      externalRun.error = error?.message ?? String(error);
      logger.warn(
        `外部评测结果写入失败（JSON 报告仍然保留）：${externalRun.error}`,
      );
      await admin
        .failExternalEvalRun(externalRunId, externalRun.error)
        .catch(() => undefined);
    }
  }

  const git = gitInfo();
  const llmType = readBackendEnv("AI_LLM_TYPE") ?? "online";
  const chatModel =
    process.env.E2E_CHAT_MODEL ||
    readBackendEnv("OLLAMA_MODEL") ||
    (llmType === "local" ? "qwen3.5:0.8b" : "deepseek-chat");
  const judgeModel =
    cases.find((item) => item.judge?.taskJudge?.judgeModel)?.judge.taskJudge
      .judgeModel ?? null;
  const simulatorCase = cases.find((item) => item.simulator?.model);
  const simulatorPromptCase = cases.find(
    (item) => item.simulator?.promptVersion,
  );

  const observedGoldenJudge = cases
    .map((item) => item.judge?.goldenAgreement)
    .find(
      (judge) =>
        judge &&
        (typeof judge.judgeSpecVersion === "string" ||
          typeof judge.judgePromptVersion === "string"),
    );
  if (
    observedGoldenJudge &&
    ((observedGoldenJudge.judgeSpecVersion &&
      observedGoldenJudge.judgeSpecVersion !== runContext.judgeSpecVersion) ||
      (observedGoldenJudge.judgePromptVersion &&
        observedGoldenJudge.judgePromptVersion !==
          runContext.judgePromptVersion))
  ) {
    logger.warn(
      `判官响应版本（${observedGoldenJudge.judgeSpecVersion ?? "?"} / ` +
        `${observedGoldenJudge.judgePromptVersion ?? "?"}）与运行上下文` +
        `（${runContext.judgeSpecVersion} / ${runContext.judgePromptVersion}）不一致；` +
        "报告仍记录统一上下文",
    );
  }
  const meta = {
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    apiBaseUrl: config.apiBaseUrl,
    businessId: config.businessId,
    trafficSource: config.trafficSource,
    gitSha: git.sha,
    branch: git.branch,
    accountCount: accounts.length,
    concurrency: config.concurrency,
    // 指纹必须覆盖「本次登记的用例集」，否则同一 golden 文件下按 kind 过滤运行
    // 会撞上上次物化的数据集，行数校验直接失败。
    datasetFingerprint: snapshot.datasetFingerprint,
    ...buildDatasetReportFields({ dataset, runVersions }),
    variableMappingVersionId: runVersions?.variableMappingVersionId ?? null,
    variableMappingVersion: runVersions?.variableMappingVersion ?? null,
    ...runMetadata,
    // 统一运行上下文：六个字段同源，不用单条响应的观测值覆盖。
    ...runContext,
    externalRun,
    chatModel,
    judgeModel,
    userSimulator: {
      vendor: simulatorCase?.simulator?.vendor ?? null,
      model: simulatorCase?.simulator?.model ?? null,
      promptVersion: simulatorPromptCase?.simulator?.promptVersion ?? null,
    },
    resume: config.resume,
  };

  const outDir = path.join(config.reportsDir, timestamp(startedAt));
  writeReport(
    {
      meta,
      fixtures: {
        log: fixtureSets.flatMap((set) => set.log ?? []),
        blockers,
        ready: Object.assign({}, ...fixtureSets.map((set) => set.ready ?? {})),
      },
      stats: { ...stats },
      cases,
    },
    outDir,
  );
  logger.log(`报告已写入 ${path.relative(process.cwd(), outDir)}/summary.md`);
  const ok = cases.filter((item) => item.status === "ok").length;
  const skipped = cases.filter((item) => item.status === "skipped").length;
  const errored = cases.filter((item) => item.status === "error").length;
  logger.log(`完成：${ok} 个用例正常结束，${skipped} 跳过，${errored} 异常`);
  return { outDir, meta, cases };
}

// 直接执行（被 import 时不跑）
const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const env = applyDatasetArgsToEnv(
    process.env,
    parseDatasetArgs(process.argv.slice(2)),
  );
  main(env).catch((error) => {
    console.error(`[e2e] 运行失败：${error?.stack ?? error}`);
    process.exitCode = 1;
  });
}
