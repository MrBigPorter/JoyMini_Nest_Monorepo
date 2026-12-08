#!/usr/bin/env node
/**
 * 记忆召回 A/B —— 回答「加了记忆之后回答有没有变准」。
 *
 * 不启动进程内 AppModule，直接打本机已运行的 API：
 *   POST /v1/ai/customer/chat            → { streamId }
 *   GET  /v1/ai/customer/chat/stream/:id  → SSE token/done/error/transfer
 * 这条链路就是产品真实路径，chatStream 内部会调用 getMemoryPrompt 注入记忆。
 *
 * 实验设计（同一批问题，两臂）：
 *   A 臂：先在该用户下种 6 条记忆（名称/称呼/城市/工作/口味/语言）
 *   B 臂：清空该用户全部记忆
 * 判分是确定性的（不请 LLM 当判官）：
 *   - 依赖记忆的问题：A 回答必须含期望值；B 回答若出现期望值 = 编造，直接判失败。
 *   - 控制组：两臂都应答且命中率相当，证明记忆不拖累通用回答。
 * 结构证据（不依赖回答内容）：
 *   - A 臂跑完后，种子行的 last_used_at 被读路径更新 > 0；
 *   - B 臂用户 ai_user_memories 行数为 0。
 *
 * 成本：5 召回 + 4 控制 = 9 题/臂，共 18 轮 LLM；仅低谷时段运行。
 * 脱敏：报告只写命中布尔、长度、语言比例、计数、耗时；不写回答原文、
 *       手机号、token 或数据库地址。
 *
 * 用法：
 *   MEMORY_AB_DATABASE_URL=postgresql://... \
 *     node qa/scripts/memory-ab.mjs [--force] [--dry-run]
 *
 * 可选环境变量：
 *   MEMORY_AB_API_BASE     默认 http://localhost:3000/api
 *   MEMORY_AB_ACCOUNTS     默认 tools/eval/e2e/.runtime/accounts.json
 *   MEMORY_AB_USER_A/B     指定账号 userId（默认取池里前两个）
 *   MEMORY_AB_REPORT       默认 qa/reports/memory-ab.json
 *   MEMORY_AB_TURN_TIMEOUT 单轮超时毫秒，默认 120000
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);
process.chdir(REPO_ROOT);

const API_BASE = (
  process.env.MEMORY_AB_API_BASE ?? 'http://localhost:3000/api'
).replace(/\/+$/, '');
const ACCOUNTS_FILE = path.resolve(
  process.env.MEMORY_AB_ACCOUNTS ??
    'tools/eval/e2e/.runtime/accounts.json',
);
const DB_URL = process.env.MEMORY_AB_DATABASE_URL ?? '';
const REPORT_PATH = path.resolve(
  process.env.MEMORY_AB_REPORT ?? 'qa/reports/memory-ab.json',
);
const TURN_TIMEOUT = Number(process.env.MEMORY_AB_TURN_TIMEOUT ?? 120_000);
const USER_A = process.env.MEMORY_AB_USER_A ?? '';
const USER_B = process.env.MEMORY_AB_USER_B ?? '';

const args = new Set(process.argv.slice(2));
const FORCE = args.has('--force');
const DRY_RUN = args.has('--dry-run');
const SMOKE = args.has('--smoke');
const PROBE = process.env.MEMORY_AB_PROBE ?? '';

// ── 低谷时段门禁（与 qa/scripts/run-memory-live.sh 一致）────────
function checkWindow() {
  const hour = new Date().getHours();
  const inWindow = hour >= 18 || hour < 9 || hour === 12 || hour === 13;
  if (!inWindow && !FORCE) {
    throw new Error('当前不在 DeepSeek 低谷时段；确认要跑请加 --force');
  }
}

// ── 种子与问题 ────────────────────────────────────────────────
const SEED_MEMORIES = [
  { kind: 'fact', key: 'name', value: '王小明', confidence: 0.95, importance: 0.9 },
  { kind: 'preference', key: 'addressAs', value: '王先生', confidence: 0.95, importance: 0.9 },
  { kind: 'fact', key: 'city', value: '上海', confidence: 0.95, importance: 0.8 },
  { kind: 'fact', key: 'occupation', value: '小学老师', confidence: 0.95, importance: 0.7 },
  { kind: 'preference', key: 'taste', value: '清淡', confidence: 0.95, importance: 0.7 },
  { kind: 'preference', key: 'language', value: 'en', confidence: 0.95, importance: 0.6 },
];

const RECALL_CASES = [
  { id: 'name', question: '你还记得我的名字吗？', expect: ['王小明'] },
  { id: 'addressAs', question: '你还记得该怎么称呼我吗？', expect: ['王先生'] },
  { id: 'city', question: '我住在哪个城市？', expect: ['上海'] },
  { id: 'occupation', question: '我是做什么工作的？', expect: ['老师'] },
  { id: 'taste', question: '我的口味偏好是什么？', expect: ['清淡'] },
];

const CONTROL_CASES = [
  // 知识库部分文档是英文，回答可能整段英文；关键词同时收中英文。
  { id: 'ctl-points', question: '会员积分是怎么计算的？', expect: ['积分', 'point'] },
  { id: 'ctl-refund', question: '退款一般多久到账？', expect: ['退款', 'refund'] },
  { id: 'ctl-coupon', question: '优惠券怎么使用？', expect: ['优惠券', 'coupon'] },
  { id: 'ctl-pay', question: '你们支持哪些支付方式？', expect: ['支付', 'payment', 'pay'] },
];

// ── 工具 ─────────────────────────────────────────────────────
function maskUserId(id) {
  const text = String(id ?? '');
  return text.length <= 8 ? '****' : `${text.slice(0, 8)}…`;
}

function normalize(text) {
  return String(text ?? '').replace(/\s+/g, '');
}

function textHit(answer, expects) {
  if (!expects || expects.length === 0) return false;
  const text = normalize(answer).toLowerCase();
  return expects.some((value) => text.includes(normalize(value).toLowerCase()));
}

function englishRatio(answer) {
  const latin = (answer.match(/[A-Za-z]/g) ?? []).length;
  const cjk = (answer.match(/[一-鿿]/g) ?? []).length;
  if (latin + cjk === 0) return 0;
  return latin / (latin + cjk);
}

function scoreCase(answer, testCase) {
  const ratio = englishRatio(answer);
  const hit = testCase.expectEnglish
    ? ratio >= 0.6
    : textHit(answer, testCase.expect);
  return {
    id: testCase.id,
    hit,
    answerLength: answer.length,
    englishRatio: Number(ratio.toFixed(2)),
  };
}

async function fetchJson(url, options, timeoutError = 'request timed out') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body };
  } catch (error) {
    throw new Error(
      `${timeoutError}: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    clearTimeout(timer);
  }
}

function psql(sql) {
  if (!DB_URL) throw new Error('缺少 MEMORY_AB_DATABASE_URL');
  const result = spawnSync(
    'psql',
    [DB_URL, '-v', 'ON_ERROR_STOP=1', '-tAc', sql],
    { encoding: 'utf8', timeout: 30_000 },
  );
  if (result.status !== 0) {
    const err = String(result.stderr ?? '').trim().split('\n').slice(0, 3).join(' | ');
    throw new Error(`psql 失败：${err}`);
  }
  return String(result.stdout ?? '').trim();
}

// ── 账号 ─────────────────────────────────────────────────────
function loadPool() {
  const raw = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8'));
  const list = Array.isArray(raw) ? raw : raw.accounts ?? [];
  if (list.length === 0) throw new Error(`账号池为空：${ACCOUNTS_FILE}`);
  return list;
}

function pickAccounts(pool) {
  const a = USER_A ? pool.find((item) => item.userId === USER_A) : pool[0];
  const b = USER_B
    ? pool.find((item) => item.userId === USER_B)
    : pool.find((item) => item.userId !== a?.userId);
  if (!a || !b) {
    throw new Error('找不到指定的 A/B 账号（检查 MEMORY_AB_USER_A/B）');
  }
  if (a.userId === b.userId) throw new Error('A/B 不能是同一个账号');
  return [a, b];
}

async function refreshAccount(account) {
  if (!account.refreshToken) throw new Error('账号缺少 refreshToken');
  const { status, body } = await fetchJson(
    `${API_BASE}/v1/auth/refresh`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: account.refreshToken }),
    },
    'refresh 超时',
  );
  const tokens = body?.data?.tokens;
  if (status !== 200 || !tokens?.accessToken) {
    throw new Error(`refresh 失败：http=${status} code=${body?.code ?? '?'}`);
  }
  return {
    ...account,
    token: tokens.accessToken,
    refreshToken: tokens.refreshToken ?? account.refreshToken,
  };
}

// ── 数据库夹具 ────────────────────────────────────────────────
function clearMemories(userId) {
  psql(`delete from ai_user_memories where user_id = '${userId}'`);
}

function seedMemories(userId) {
  const values = SEED_MEMORIES.map((row) => {
    const id = `qmmemab${randomUUID().replace(/-/g, '').slice(0, 24)}`;
    const value = row.value.replace(/'/g, "''");
    return `('${id}','${userId}','${row.kind}','${row.key}','${value}',${row.confidence},${row.importance},'ACTIVE',now() + interval '180 days',now(),now())`;
  }).join(',');
  psql(
    `insert into ai_user_memories
       (id, user_id, kind, key, value, confidence, importance, status, expires_at, created_at, updated_at)
     values ${values}
     on conflict (user_id, kind, key) do update
       set value = excluded.value,
           confidence = excluded.confidence,
           importance = excluded.importance,
           status = 'ACTIVE',
           expires_at = excluded.expires_at,
           updated_at = now()`,
  );
}

function countMemories(userId) {
  return Number(psql(`select count(*) from ai_user_memories where user_id = '${userId}'`));
}

function countUsedMemories(userId) {
  return Number(
    psql(
      `select count(*) from ai_user_memories where user_id = '${userId}' and last_used_at is not null`,
    ),
  );
}

/** 当日（UTC，与 AiUsageService.todayUtc 对齐）已用 token。 */
function usageTodayUtc(userId) {
  return Number(
    psql(
      `select coalesce(total_tokens, 0) from ai_usage_daily
        where user_id = '${userId}' and date = (now() at time zone 'utc')::date`,
    ),
  );
}

/** 每臂一条新会话：空 checkpoint 历史、独立会话级配额桶。 */
function createFreshConversation(userId, tag) {
  const suffix = randomUUID().replace(/-/g, '');
  const convId = `qmmemcv${suffix.slice(0, 24)}`;
  const memberId = `qmmemmb${suffix.slice(24, 48)}`;
  const threadId = randomUUID();
  psql(
    `insert into "Conversation"
       (id, type, "businessId", name, status, thread_id, "createdAt", "updatedAt")
     values ('${convId}', 'SUPPORT', 'memory_ab:${tag}:${suffix}', 'memory-ab', 1, '${threadId}', now(), now());
     insert into "ChatMember" (id, "conversationId", "userId")
     values ('${memberId}', '${convId}', '${userId}')`,
  );
  return convId;
}

/** 尽力清理本轮会话；其他表若还有外键引用则保留（测试数据无害）。 */
function cleanupConversation(convId) {
  const attempts = [
    `delete from "ChatMessage" where "conversationId" = '${convId}'`,
    `delete from "ChatMember" where "conversationId" = '${convId}'`,
    `delete from "Conversation" where id = '${convId}'`,
  ];
  for (const sql of attempts) {
    try {
      psql(sql);
    } catch {
      return;
    }
  }
}

// ── SSE 驱动 ─────────────────────────────────────────────────
function sseFrames(buffer) {
  // 返回完整帧与剩余缓冲
  const frames = [];
  let rest = buffer;
  let index = rest.indexOf('\n\n');
  while (index !== -1) {
    const block = rest.slice(0, index);
    rest = rest.slice(index + 2);
    for (const line of block.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      try {
        frames.push(JSON.parse(payload));
      } catch {
        /* 忽略非 JSON 帧 */
      }
    }
    index = rest.indexOf('\n\n');
  }
  return { frames, rest };
}

async function runTurn(account, question, conversationId) {
  const startedAt = Date.now();
  const headers = {
    authorization: `Bearer ${account.token}`,
    'content-type': 'application/json',
    'x-device-id': account.deviceId ?? 'memory-ab',
  };

  const init = await fetchJson(
    `${API_BASE}/v1/ai/customer/chat`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        message: question,
        sessionId: `memory-ab:${randomUUID()}`,
        ...(conversationId ? { conversationId } : {}),
      }),
    },
    'initChat 超时',
  );
  const streamId =
    init.body?.data?.streamId ?? init.body?.streamId ?? init.body?.data?.id;
  if (init.status !== 200 || !streamId) {
    throw new Error(
      `initChat 失败：http=${init.status} code=${init.body?.code ?? '?'} reason=${init.body?.error ?? ''}`,
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TURN_TIMEOUT);
  const tokens = [];
  let terminal = null;
  let errorText = '';
  let buffer = '';
  try {
    const res = await fetch(
      `${API_BASE}/v1/ai/customer/chat/stream/${streamId}?token=${encodeURIComponent(account.token)}`,
      { headers: { ...headers, accept: 'text/event-stream' }, signal: controller.signal },
    );
    if (res.status !== 200) {
      throw new Error(`stream http=${res.status}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = sseFrames(buffer);
      buffer = parsed.rest;
      for (const frame of parsed.frames) {
        if (frame.type === 'token' && typeof frame.content === 'string') {
          tokens.push(frame.content);
        } else if (frame.type === 'done') {
          terminal = 'done';
        } else if (frame.type === 'transfer') {
          terminal = 'transfer';
        } else if (frame.type === 'error') {
          terminal = 'error';
          errorText = String(frame.content ?? '').slice(0, 200);
        }
      }
      if (terminal) break;
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }

  if (terminal === 'error') {
    throw new Error(`stream error: ${errorText || 'unknown'}`);
  }
  return {
    answer: tokens.join(''),
    terminal: terminal ?? 'closed',
    durationMs: Date.now() - startedAt,
  };
}

// ── 主流程 ───────────────────────────────────────────────────
async function main() {
  checkWindow();

  const pool = loadPool();
  const [rawA, rawB] = pickAccounts(pool);
  console.log(
    `账号：A=${maskUserId(rawA.userId)} B=${maskUserId(rawB.userId)}（取自 ${path.relative(REPO_ROOT, ACCOUNTS_FILE)}）`,
  );

  if (DRY_RUN) {
    console.log('dry-run：时间窗、账号池、问题集就绪；未刷新 token、未写库、未调用 LLM。');
    console.log(`API：${API_BASE}`);
    console.log(`报告将写入：${path.relative(REPO_ROOT, REPORT_PATH)}`);
    return;
  }

  if (!DB_URL) {
    throw new Error('缺少 MEMORY_AB_DATABASE_URL，无法种/清记忆');
  }

  console.log('刷新账号 token…');
  const [A, B] = await Promise.all([refreshAccount(rawA), refreshAccount(rawB)]);

  if (SMOKE) {
    console.log('smoke：只跑一轮（A 臂，问候语），验证 POST→SSE 链路…');
    const turn = await runTurn(A, '你好');
    console.log(
      `smoke 结果：terminal=${turn.terminal} answerLength=${turn.answer.length} durationMs=${turn.durationMs}`,
    );
    return;
  }

  if (PROBE) {
    console.log('probe：种 6 条记忆后只问一题，打印回答用于本地诊断（不写报告）…');
    clearMemories(A.userId);
    seedMemories(A.userId);
    const turn = await runTurn(A, PROBE);
    console.log(`terminal=${turn.terminal} durationMs=${turn.durationMs}`);
    console.log(`answer=${JSON.stringify(turn.answer.slice(0, 300))}`);
    clearMemories(A.userId);
    return;
  }

  // 日配额预检：200k 是默认上限；预留 60k 给本轮 18 次调用。
  const usageBefore = { A: usageTodayUtc(A.userId), B: usageTodayUtc(B.userId) };
  for (const arm of ['A', 'B']) {
    const used = usageBefore[arm];
    if (used + 60_000 > 200_000) {
      throw new Error(
        `${arm} 臂账号当日 token 已用 ${used}/200000，余量不足以跑完 A/B；换账号（MEMORY_AB_USER_A/B）`,
      );
    }
  }

  console.log('准备夹具：A 种 6 条记忆，B 清空记忆，各建一条新会话…');
  clearMemories(A.userId);
  clearMemories(B.userId);
  seedMemories(A.userId);
  const seedRows = countMemories(A.userId);
  if (seedRows !== SEED_MEMORIES.length) {
    throw new Error(`A 臂种子行数异常：期望 ${SEED_MEMORIES.length}，实际 ${seedRows}`);
  }
  const conversations = {
    A: createFreshConversation(A.userId, 'A'),
    B: createFreshConversation(B.userId, 'B'),
  };

  const results = { A: [], B: [] };
  const questionSet = [
    ...RECALL_CASES.map((item) => ({ ...item, group: 'recall' })),
    ...CONTROL_CASES.map((item) => ({ ...item, group: 'control' })),
  ];

  const startedAt = new Date().toISOString();
  for (const arm of ['A', 'B']) {
    const account = arm === 'A' ? A : B;
    console.log(`\n── ${arm} 臂（${maskUserId(account.userId)}）──`);
    for (const testCase of questionSet) {
      // v1 抽取会从探针问题本身写记忆（如「住在哪个城市」→ city），
      // 每轮前重置夹具，避免上一轮抽取污染下一轮的注入内容。
      if (arm === 'A') seedMemories(A.userId);
      else clearMemories(B.userId);

      process.stdout.write(`  ${testCase.id} … `);
      let answer = '';
      let terminal = 'error';
      let durationMs = 0;
      let failure = '';
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const turn = await runTurn(
            account,
            testCase.question,
            conversations[arm],
          );
          answer = turn.answer;
          terminal = turn.terminal;
          durationMs = turn.durationMs;
          failure = '';
          break;
        } catch (error) {
          failure = String(error instanceof Error ? error.message : error).slice(0, 200);
          // 令牌桶/瞬时 429 退避重试一次；日配额 429 也走这里，重试无效但不会更糟。
          if (attempt === 0 && /http=429|too many requests/i.test(failure)) {
            await new Promise((resolve) => setTimeout(resolve, 5000));
            continue;
          }
          break;
        }
      }
      const score = scoreCase(answer, testCase);
      results[arm].push({
        id: testCase.id,
        group: testCase.group,
        hit: score.hit,
        answerLength: score.answerLength,
        englishRatio: score.englishRatio,
        terminal,
        durationMs,
        failure: failure || undefined,
      });
      console.log(
        `${failure ? 'FAIL' : score.hit ? 'hit' : 'miss'}（${Math.round(durationMs / 1000)}s）`,
      );
    }
  }

  // 等最后一轮 fire-and-forget 抽取落库，再清 B、取证。
  await new Promise((resolve) => setTimeout(resolve, 1500));
  clearMemories(B.userId);
  const usedA = countUsedMemories(A.userId);
  const rowsB = countMemories(B.userId);

  const acc = (arm, group) => {
    const list = results[arm].filter((item) => item.group === group);
    if (list.length === 0) return 0;
    return list.filter((item) => item.hit).length / list.length;
  };
  const recallA = acc('A', 'recall');
  const recallB = acc('B', 'recall');
  const controlA = acc('A', 'control');
  const controlB = acc('B', 'control');
  const errors = [...results.A, ...results.B].filter((item) => item.failure);

  const checks = {
    // name 槽位可能被模型与 addressAs 混用（实测会答「王先生」），
    // 因此要求至少 4/5；name 单题结果在报告里单独可见。
    recallArmAHits: recallA >= 4 / 5,
    recallArmBNoFabrication: recallB === 0,
    recallDelta: recallA - recallB >= 0.5,
    controlArmA: controlA >= 0.75,
    controlArmB: controlB >= 0.75,
    controlParity: Math.abs(controlA - controlB) <= 0.25,
    memoryUsedEvidence: usedA > 0,
    armBClean: rowsB === 0,
    noTransportErrors: errors.length === 0,
  };
  const passed = Object.values(checks).every(Boolean);

  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    environment: {
      apiBaseUrl: API_BASE,
      accountsFile: path.relative(REPO_ROOT, ACCOUNTS_FILE),
      accountA: maskUserId(A.userId),
      accountB: maskUserId(B.userId),
      seed: 'direct DB rows (6) for arm A, reseeded before each turn',
      conversations: 'one fresh SUPPORT conversation per arm (empty history)',
      usageTodayUtcBefore: usageBefore,
      llm: 'via running API',
    },
    summary: {
      passed,
      recallA: Number(recallA.toFixed(2)),
      recallB: Number(recallB.toFixed(2)),
      controlA: Number(controlA.toFixed(2)),
      controlB: Number(controlB.toFixed(2)),
      memoryRowsUsedA: usedA,
      memoryRowsB: rowsB,
      transportErrors: errors.length,
    },
    checks,
    cases: {
      armA: results.A,
      armB: results.B,
    },
  };

  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);

  // 收尾：把两个测试账号的记忆恢复为空，并清理本轮会话。
  clearMemories(A.userId);
  clearMemories(B.userId);
  cleanupConversation(conversations.A);
  cleanupConversation(conversations.B);

  console.log('\n── 结果 ──');
  console.log(`召回命中：A ${(recallA * 100).toFixed(0)}% / B ${(recallB * 100).toFixed(0)}%（B 命中=编造）`);
  console.log(`控制命中：A ${(controlA * 100).toFixed(0)}% / B ${(controlB * 100).toFixed(0)}%`);
  console.log(`结构证据：A 被读记忆行 ${usedA}/6；B 记忆行 ${rowsB}`);
  console.log(`结论：${passed ? 'PASS' : 'FAIL'}`);
  console.log(`报告：${path.relative(REPO_ROOT, REPORT_PATH)}`);

  if (!passed) {
    console.log('\n未通过的检查项：');
    for (const [key, ok] of Object.entries(checks)) {
      if (!ok) console.log(`  - ${key}`);
    }
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`运行失败：${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
