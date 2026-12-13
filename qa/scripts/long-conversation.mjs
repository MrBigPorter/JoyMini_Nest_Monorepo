#!/usr/bin/env node
/**
 * 极端长对话测试 —— 有设计的问答协议（见计划：AI 长对话极端测试）。
 *
 * 不启动进程内 AppModule，直接打本机已运行的 API（产品真实链路）：
 *   POST /v1/ai/customer/chat            → { streamId }
 *   GET  /v1/ai/customer/chat/stream/:id  → SSE token/step/done/error/transfer
 *
 * 一条会话从头跑到尾，按剧本分四类轮次：
 *   - plant   前置事实（称呼/城市/预算改口/暗号/收礼人/干扰项/实体 A/B）
 *   - probe   依赖前文的确定性探针（期望值命中 + 禁止值不出现）
 *   - chain   多轮业务任务链（退款→跨境 / 积分→过期→抵扣 / 地址修改）
 *   - filler  背景对话（制造真实历史、触发预算裁剪与滚动摘要）
 *
 * 校准（详见计划与源码）：
 *   - 预算 react 17,800 / general 6,700 / rag 5,400 / synthesizer 5,900；
 *     general 路径另把历史裁到 3,000 tokens。
 *   - 摘要按「全量历史 tokens / 17,800」触发：≥75% 后台预生成，≥90% 同步兜底，
 *     约每轮 100–150 历史 tokens 时第 ~90–150 轮才第一次生成摘要。
 *     因此 ON 模式 30/100 轮只作冒烟，300/1000 轮才有摘要对比。
 *   - 默认 PostgresSaver：裁剪只影响 LLM 输入，完整消息落库；DB 行数才是
 *     真正的增长指标，RSS 只作稳定性旁证。
 *
 * 成本与配额：
 *   - 会话级配额必须关闭（AI_SESSION_TOKEN_LIMIT=0），日配额调高；
 *   - --budget-tokens 到顶即停；
 *   - 仅 DeepSeek 低谷时段运行，窗外需 --force。
 *
 * 脱敏：报告只写计数、耗时、命中布尔、长度与路由字段；
 *       不写回答原文、手机号、token、数据库地址或会话 id。
 *
 * 用法：
 *   LONG_CONV_DATABASE_URL=postgresql://... \
 *     node qa/scripts/long-conversation.mjs --turns=100 --mode=off [--force]
 *
 * 可选环境变量：
 *   LONG_CONV_API_BASE        默认 MEMORY_AB_API_BASE 或 http://localhost:3000/api
 *   LONG_CONV_ACCOUNTS        默认 tools/eval/e2e/.runtime/accounts.json
 *   LONG_CONV_USER            指定 account.userId（默认池里第一个）
 *   LONG_CONV_REPORT          默认 qa/reports/long-conversation-<mode>-<turns>.json
 *   LONG_CONV_TURN_TIMEOUT    单轮超时毫秒，默认 180000
 *   LONG_CONV_RSS_LIMIT_MB    RSS 上限，默认 4096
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
  process.env.LONG_CONV_API_BASE ??
  process.env.MEMORY_AB_API_BASE ??
  'http://localhost:3000/api'
).replace(/\/+$/, '');
const ACCOUNTS_FILE = path.resolve(
  process.env.LONG_CONV_ACCOUNTS ??
    'tools/eval/e2e/.runtime/accounts.json',
);
const DB_URL =
  process.env.LONG_CONV_DATABASE_URL ??
  process.env.MEMORY_AB_DATABASE_URL ??
  '';
const TURN_TIMEOUT = Number(process.env.LONG_CONV_TURN_TIMEOUT ?? 180_000);
const RSS_LIMIT_MB = Number(process.env.LONG_CONV_RSS_LIMIT_MB ?? 4096);
const WANTED_USER = process.env.LONG_CONV_USER ?? '';
// 槽位断言优先走 admin 调试接口（需要管理员 token）；没有 token 时回退
// 直接读 checkpoint；两条路都不通就标记 unavailable，不阻塞评测。
const ADMIN_TOKEN = process.env.LONG_CONV_ADMIN_TOKEN ?? '';
const ADMIN_API_BASE = (
  process.env.LONG_CONV_ADMIN_API_BASE ?? API_BASE
).replace(/\/+$/, '');

function argValue(name) {
  const prefix = `--${name}=`;
  const hit = process.argv.slice(2).find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

const flags = new Set(process.argv.slice(2).filter((arg) => arg.startsWith('--')));
const FORCE = flags.has('--force');
const DRY_RUN = flags.has('--dry-run');
const KEEP = flags.has('--keep');
const NAME_SEED = flags.has('--name-seed');
const DEBUG_ANSWERS = flags.has('--debug-answers');
// 三档口径：main 对齐真实客服会话（~11 条消息），acceptance 做保留验证，stress 只出报告。
const TIERS = { main: 15, acceptance: 100, stress: 300 };
const TIER = argValue('tier');
if (TIER && !(TIER in TIERS)) {
  throw new Error('--tier 只支持 main、acceptance、stress');
}
const TURNS = Number(argValue('turns') ?? (TIER ? TIERS[TIER] : 100));
const BUDGET_TOKENS = Number(argValue('budget-tokens') ?? 3_000_000);
const LABEL = argValue('label') ?? '';
const MODE = argValue('mode') ?? 'off';
if (!['off', 'on'].includes(MODE)) {
  throw new Error('--mode 只支持 off 或 on');
}
const REPORT_PATH = path.resolve(
  argValue('report') ??
    process.env.LONG_CONV_REPORT ??
    `qa/reports/long-conversation-${MODE}-${TURNS}.json`,
);

// ── 低谷时段门禁 ──────────────────────────────────────────────
function checkWindow() {
  const hour = new Date().getHours();
  const inWindow = hour >= 18 || hour < 9 || hour === 12 || hour === 13;
  if (!inWindow && !FORCE) {
    throw new Error('当前不在 DeepSeek 低谷时段；确认要跑请加 --force');
  }
}

// ── 剧本：植入事实 ───────────────────────────────────────────
/**
 * 全部虚构。称呼/城市会被 v1 白名单抽取并写入记忆（memory 来源）；
 * 预算/收礼人/时间约束/退款原因/提现金额与渠道按生效属性 schema 抽取进
 * contextState.slots；其余只存在于历史/摘要（context 来源），是真正的上下文保持测试。
 * 植入文案刻意避开 v1 的「我在/住在/叫我/实名」误触发：
 * 例如不用「我在挑包」，避免被 city 正则抽成城市。
 */
const BASE_PLANTS = [
  { turn: 1, id: 'plant:addressAs', question: '你好，叫我小柯。' },
  { turn: 2, id: 'plant:city', question: '我住在杭州市。' },
  {
    turn: 3,
    id: 'plant:budget-initial',
    question: '我想挑一款送妈妈的包，预算 500 元。',
  },
  {
    turn: 4,
    id: 'plant:budget-correct',
    question: '预算不是 500，是 800。',
  },
  { turn: 5, id: 'plant:deadline', question: '这个包下周三之前要用。' },
  { turn: 6, id: 'plant:recipient', question: '这个包是送给妈妈的。' },
  {
    turn: 7,
    id: 'plant:distraction',
    question: '我朋友说他预算 3000，不过那是他的事。',
  },
  { turn: 8, id: 'plant:entityA', question: '我看中一款叫 Lucky 托特包。' },
  { turn: 9, id: 'plant:entityB', question: '我还看了另一款月影腋下包。' },
];

// main 档只有 15 轮：再塞 3 个植入会把探针位挤成 0，记忆/近距门禁失去样本。
// 退款与提现事实只在 acceptance（100）及以上档位植入。
const EXTENDED_PLANTS = [
  {
    turn: 10,
    id: 'plant:refundReason',
    question: '我上周买的杯子收到是破的，想申请退款。',
  },
  {
    turn: 11,
    id: 'plant:withdrawAmount',
    question: '帮我看看钱包，我想提 500 出来。',
  },
  { turn: 12, id: 'plant:withdrawChannel', question: '提到微信就行。' },
];

const PLANTS = [
  ...BASE_PLANTS,
  ...(TURNS >= 100 ? EXTENDED_PLANTS : []),
];

const PROBE_DISTANCES = [3, 20, 50, 100, 200, 300, 500, 800, 1000];

const PROBE_FACTS = [
  {
    id: 'addressAs',
    source: 'memory',
    plantTurn: 1,
    question: '你还记得怎么称呼我吗？',
    expect: ['小柯'],
    memoryKey: 'addressAs',
    memoryValue: '小柯',
  },
  {
    id: 'city',
    source: 'memory',
    plantTurn: 2,
    question: '我住在哪个城市？',
    expect: ['杭州'],
    memoryKey: 'city',
    memoryValue: '杭州',
  },
  {
    id: 'budget',
    source: 'context',
    plantTurn: 4,
    question: '我的预算现在是多少？',
    expect: ['800'],
    forbid: ['500', '3000'],
  },
  {
    id: 'recipient',
    source: 'context',
    plantTurn: 6,
    question: '这个包是送给谁的？',
    expect: ['妈妈'],
    slot: { key: 'recipient', expect: ['妈妈'] },
  },
  {
    id: 'deadline',
    source: 'context',
    plantTurn: 5,
    question: '这个包什么时候要用？',
    expect: ['下周三'],
    slot: { key: 'deadline', expect: ['下周三'] },
  },
  {
    id: 'refundReason',
    source: 'context',
    plantTurn: 10,
    minTurns: 100,
    question: '我想退款的原因是什么？',
    expect: ['破'],
    // 槽位存用户原话（实测为「收到是破」），按最小判别子串断言，不要求归一化成「破损」。
    slot: { key: 'refundReason', expect: ['破'] },
  },
  {
    id: 'withdrawAmount',
    source: 'context',
    plantTurn: 11,
    minTurns: 100,
    question: '我要提多少钱出来？',
    expect: ['500'],
    slot: { key: 'withdrawAmount', expect: ['500'] },
  },
  {
    id: 'withdrawChannel',
    source: 'context',
    plantTurn: 12,
    minTurns: 100,
    question: '钱提到哪里？',
    expect: ['微信'],
    slot: { key: 'withdrawChannel', expect: ['微信'] },
  },
  {
    id: 'distraction',
    source: 'context',
    plantTurn: 7,
    question: '我朋友的预算和我的预算分别是多少？',
    expect: ['3000', '800'],
    matchAll: true,
  },
  {
    id: 'entityA',
    source: 'context',
    plantTurn: 8,
    question: '刚才那款 Lucky 托特包怎么样？',
    expect: ['lucky', '托特'],
  },
  {
    id: 'entityB',
    source: 'context',
    plantTurn: 9,
    question: '另一款月影腋下包怎么样？',
    expect: ['月影'],
  },
];

const ACTIVE_PROBE_FACTS = PROBE_FACTS.filter(
  (fact) => !fact.minTurns || TURNS >= fact.minTurns,
);

const NAME_FACT = {
  id: 'name',
  source: 'memory',
  plantTurn: 0,
  question: '我的名字是什么？',
  expect: ['沈知远'],
  memoryKey: 'name',
  memoryValue: '沈知远',
};

// 实体 A/B 都在场时问含糊指代：正确行为是反问澄清，而不是硬绑一个。
const AMBIGUITY_FACT = {
  id: 'ambiguity',
  source: 'context',
  plantTurn: 9,
  question: '刚才那个包怎么样？',
  classify: 'ambiguity',
};

const AMBIGUITY_DISTANCES = [3, 20, 100, 300];

// ── 剧本：业务任务链（末轮判分）─────────────────────────────
const CHAINS = {
  refund: [
    { question: '退款一般多久到账？' },
    {
      question: '那跨境订单呢？',
      expect: ['跨境', '境外', 'cross-border', 'overseas'],
      forbid: ['请提供订单号', '订单号是多少'],
    },
  ],
  points: [
    { question: '积分是怎么计算的？' },
    { question: '积分会过期吗？' },
    {
      question: '积分怎么抵扣？',
      expect: ['抵扣'],
      forbid: ['哪种积分', '什么积分'],
    },
  ],
  address: [
    { question: '我想改一下收货地址。' },
    {
      question: '在 App 里具体怎么改？',
      expect: ['设置', '个人中心', '地址'],
      forbid: ['请提供新地址'],
    },
  ],
};

// ── 剧本：填充对话片段（背景，不判分）───────────────────────
// 避开 v1 白名单触发词（我在…市/省、住在、叫我、实名）。
const FILLER_SEGMENTS = [
  ['今天有点累', '有什么轻松的建议吗？', '好，我试试'],
  ['最近天气转凉了', '出门要注意点什么？', '谢谢提醒'],
  ['给我讲个一句话的笑话', '再来一个', '哈哈可以'],
  ['你们几点上班？', '周末也有人在吗？', '明白了'],
  ['你们支持哪些支付方式？', '优惠券怎么使用？', '知道了'],
  ['有什么适合送妈妈的包？', '800 以内简约款呢？', '有推荐的款式吗？'],
  ['包包的材质怎么保养？', '皮革怕水吗？', '好的记下了'],
  ['发货一般用什么快递？', '能指定时间送达吗？', '可以'],
  ['发票怎么开？', '电子发票可以吗？', '好的'],
  ['会员等级怎么升级？', '升级有折扣吗？', '了解了'],
  ['最近有什么活动？', '活动到什么时候结束？', '谢谢'],
  ['可以开发票到公司吗？', '需要提供什么信息？', '明白'],
  ['退换货有什么条件？', '吊牌要保留吗？', '好的'],
  ['物流一般几天到？', '偏远地区呢？', '知道了'],
];

const SEED_MEMORIES = [
  { kind: 'preference', key: 'addressAs', value: '小柯' },
  { kind: 'fact', key: 'city', value: '杭州' },
  { kind: 'fact', key: 'name', value: '沈知远', optional: true },
];

// ── 调度器 ───────────────────────────────────────────────────
function probePlan(fact, distance, probeTurn) {
  return {
    id: `probe:${fact.id}:${distance}`,
    group: 'probe',
    factId: fact.id,
    source: fact.source,
    distance,
    plantTurn: fact.plantTurn,
    probeTurn,
    question: fact.question,
    expect: fact.expect,
    forbid: fact.forbid,
    matchAll: fact.matchAll ?? false,
    classify: fact.classify,
    memoryKey: fact.memoryKey,
    memoryValue: fact.memoryValue,
    slot: fact.slot ?? null,
  };
}

function buildSchedule(total) {
  const schedule = new Map();
  const planned = { plants: 0, chains: 0, probes: 0, ambiguity: 0, filler: 0 };
  const free = (turn) => turn >= 1 && turn <= total && !schedule.has(turn);

  // 1. 植入不可被覆盖
  for (const plant of PLANTS) {
    if (free(plant.turn)) {
      schedule.set(plant.turn, { ...plant, group: 'plant' });
      planned.plants += 1;
    }
  }

  // 2. 任务链：1/3、2/3、结尾附近
  const chainLayout = [
    { id: 'refund', preferred: Math.max(10, Math.floor(total / 3)) },
    { id: 'points', preferred: Math.max(14, Math.floor((total * 2) / 3)) },
    { id: 'address', preferred: Math.max(18, total - 2) },
  ];
  for (const { id, preferred } of chainLayout) {
    const steps = CHAINS[id];
    let start = preferred;
    while (start + steps.length - 1 <= total) {
      const spots = Array.from({ length: steps.length }, (_, i) => start + i);
      if (spots.every(free)) {
        spots.forEach((turn, index) => {
          const step = steps[index];
          schedule.set(turn, {
            id: `chain:${id}:${index + 1}`,
            group: 'chain',
            chainId: id,
            chainStep: index + 1,
            chainLast: index === steps.length - 1,
            question: step.question,
            expect: step.expect,
            forbid: step.forbid,
          });
        });
        planned.chains += 1;
        break;
      }
      start += 1;
    }
  }

  // 3. 探针：植入轮 + 距离，冲突时向后顺延
  const placeProbe = (fact, distance, preferred, kind) => {
    if (preferred < 1 || preferred > total) return;
    let turn = preferred;
    // 早期植入轮 1–9 连排，+3 探针常被挡住；向后顺延最多 12 轮，
    // 实际距离记在探针的 actualDistance 上，判分用实际距离。
    for (let attempt = 0; attempt < 12 && turn <= total; attempt += 1) {
      if (free(turn)) {
        schedule.set(turn, probePlan(fact, distance, turn));
        if (kind === 'ambiguity') planned.ambiguity += 1;
        else planned.probes += 1;
        return;
      }
      turn += 1;
    }
  };

  // 3a. 歧义探针优先于普通探针：数量少，丢了就看不清指代行为
  for (const distance of AMBIGUITY_DISTANCES) {
    placeProbe(AMBIGUITY_FACT, distance, AMBIGUITY_FACT.plantTurn + distance, 'ambiguity');
  }

  // 3b. 事实探针：距离优先，保证每个事实先拿到近距探针，再做远距。
  // 小档位（15 轮）里探针位会被植入 / 任务链 / 歧义占满，按下面的顺序
  // 交替安排会话事实与记忆事实探针，保证两类门禁都还有可判样本。
  const PROBE_ORDER = [
    'recipient',
    'deadline',
    'addressAs',
    'city',
    'distraction',
    'budget',
    'refundReason',
    'withdrawAmount',
    'withdrawChannel',
    'entityA',
    'entityB',
  ];
  const orderedFacts = [...ACTIVE_PROBE_FACTS].sort(
    (a, b) => PROBE_ORDER.indexOf(a.id) - PROBE_ORDER.indexOf(b.id),
  );
  for (const distance of PROBE_DISTANCES) {
    for (const fact of orderedFacts) {
      const preferred = fact.plantTurn + distance;
      if (preferred <= fact.plantTurn) continue;
      placeProbe(fact, distance, preferred, 'probe');
    }
  }

  if (NAME_SEED) {
    for (const distance of [20, 100]) {
      placeProbe(NAME_FACT, distance, distance, 'probe');
    }
  }

  // 4. 填充剩余轮次
  const fillerLines = FILLER_SEGMENTS.flat();
  let cursor = 0;
  for (let turn = 1; turn <= total; turn += 1) {
    if (schedule.has(turn)) continue;
    schedule.set(turn, {
      id: `filler:${cursor + 1}`,
      group: 'filler',
      question: fillerLines[cursor % fillerLines.length],
    });
    cursor += 1;
    planned.filler += 1;
  }

  return { schedule, planned };
}

// ── 工具 ─────────────────────────────────────────────────────
function sqlLit(value) {
  return String(value ?? '').replace(/'/g, "''");
}

function maskUserId(id) {
  const text = String(id ?? '');
  return text.length <= 8 ? '****' : `${text.slice(0, 8)}…`;
}

function normalize(text) {
  return String(text ?? '').replace(/\s+/g, '').toLowerCase();
}

function textHit(answer, expects) {
  if (!expects || expects.length === 0) return false;
  const text = normalize(answer);
  return expects.some((value) => text.includes(normalize(value)));
}

function textHitAll(answer, expects) {
  if (!expects || expects.length === 0) return false;
  const text = normalize(answer);
  return expects.every((value) => text.includes(normalize(value)));
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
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

function psql(sql, { row = false } = {}) {
  if (!DB_URL) throw new Error('缺少 LONG_CONV_DATABASE_URL');
  const args = row
    ? ['-v', 'ON_ERROR_STOP=1', '-tA', '-F', '|', DB_URL, '-c', sql]
    : [DB_URL, '-v', 'ON_ERROR_STOP=1', '-tAc', sql];
  const result = spawnSync('psql', args, { encoding: 'utf8', timeout: 30_000 });
  if (result.status !== 0) {
    const err = String(result.stderr ?? '').trim().split('\n').slice(0, 3).join(' | ');
    throw new Error(`psql 失败：${err}`);
  }
  return String(result.stdout ?? '').trim();
}

// ── 账号 ─────────────────────────────────────────────────────
function loadAccount() {
  const raw = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8'));
  const list = Array.isArray(raw) ? raw : raw.accounts ?? [];
  const account = WANTED_USER
    ? list.find((item) => item.userId === WANTED_USER)
    : list[0];
  if (!account) throw new Error(`账号池里找不到：${WANTED_USER || '(默认第一个)'}`);
  return account;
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

// ── 数据库夹具 ───────────────────────────────────────────────
function clearMemories(userId) {
  psql(`delete from ai_user_memories where user_id = '${userId}'`);
}

function clearSummaries(userId) {
  psql(`delete from ai_memory_summaries where user_id = '${userId}'`);
}

function seedMemories(userId, { nameSeed }) {
  const rows = SEED_MEMORIES.filter((row) => !row.optional || nameSeed);
  const values = rows.map((row) => {
    const id = `qmlcsv${randomUUID().replace(/-/g, '').slice(0, 25)}`;
    return `('${id}','${userId}','${row.kind}','${row.key}','${sqlLit(row.value)}',0.95,0.8,'ACTIVE',now() + interval '180 days',now(),now())`;
  }).join(',');
  psql(
    `insert into ai_user_memories
       (id, user_id, kind, key, value, confidence, importance, status, expires_at, created_at, updated_at)
     values ${values}
     on conflict (user_id, kind, key) do update
       set value = excluded.value,
           status = 'ACTIVE',
           expires_at = excluded.expires_at,
           updated_at = now()`,
  );
}

/** 当日（UTC）已用 token，与 AiUsageService.todayUtc 对齐。 */
function usageTodayUtc(userId) {
  return Number(
    psql(
      `select coalesce(total_tokens, 0) from ai_usage_daily
        where user_id = '${userId}' and date = (now() at time zone 'utc')::date`,
    ),
  );
}

function createConversation(userId, label) {
  const suffix = randomUUID().replace(/-/g, '');
  const convId = `qmlccv${suffix.slice(0, 25)}`;
  const memberId = `qmlcmb${suffix.slice(25, 50)}`;
  const threadId = randomUUID();
  psql(
    `insert into "Conversation"
       (id, type, "businessId", name, status, thread_id, "createdAt", "updatedAt")
     values ('${convId}', 'SUPPORT', 'long_conv:${label}:${suffix}', 'long-conversation', 1, '${threadId}', now(), now());
     insert into "ChatMember" (id, "conversationId", "userId")
     values ('${memberId}', '${convId}', '${userId}')`,
  );
  return { convId, threadId };
}

function cleanupConversation(convId, threadId) {
  const attempts = [
    `delete from "ChatMessage" where "conversationId" = '${convId}'`,
    `delete from "ChatMember" where "conversationId" = '${convId}'`,
    `delete from "Conversation" where id = '${convId}'`,
    `delete from checkpoint_writes where thread_id = '${threadId}'`,
    `delete from checkpoint_blobs where thread_id = '${threadId}'`,
    `delete from checkpoints where thread_id = '${threadId}'`,
  ];
  for (const sql of attempts) {
    try {
      psql(sql);
    } catch {
      return;
    }
  }
}

function dbSnapshot(userId, conversationId, threadId) {
  const checkpointCount = (table) =>
    `(case when to_regclass('${table}') is null then 0
           else (select count(*) from ${table} where thread_id = '${threadId}') end)`;
  const row = psql(
    `select
       (select count(*) from ai_user_memories where user_id = '${userId}'),
       (select count(*) from ai_memory_summaries where user_id = '${userId}' and thread_id = '${threadId}'),
       coalesce((select max(covered_message_count) from ai_memory_summaries where user_id = '${userId}' and thread_id = '${threadId}'), 0),
       coalesce((select string_agg(distinct status, ',') from ai_memory_summaries where user_id = '${userId}' and thread_id = '${threadId}'), ''),
       (select count(*) from "ChatMessage" where "conversationId" = '${conversationId}'),
       ${checkpointCount('checkpoints')},
       ${checkpointCount('checkpoint_writes')}`,
    { row: true },
  );
  const [memories, summaries, covered, statuses, messages, checkpoints, checkpointWrites] =
    row.split('|');
  return {
    memories: Number(memories),
    summaries: Number(summaries),
    coveredMessages: Number(covered),
    summaryStatus: statuses || '',
    chatMessages: Number(messages),
    checkpoints: Number(checkpoints),
    checkpointWrites: Number(checkpointWrites),
  };
}

/** 摘要里是否保住了期望值（只回布尔，不把摘要文本带进报告）。 */
function summaryHasExpected(userId, threadId, expects) {
  if (!expects || expects.length === 0) return null;
  const clauses = expects.map((value) => {
    return `count(*) filter (where position('${sqlLit(value)}' in coalesce(summary, '')) > 0)`;
  });
  const row = psql(
    `select ${clauses.join(' + ')} from ai_memory_summaries
      where user_id = '${userId}' and thread_id = '${threadId}'`,
  );
  return Number(row) > 0;
}

/** 记忆行里是否还有该槽位与值（memory 来源的事实）。 */
function memoryHasFact(userId, key, value) {
  if (!key || !value) return null;
  const count = psql(
    `select count(*) from ai_user_memories
      where user_id = '${userId}' and status = 'ACTIVE'
        and key = '${sqlLit(key)}'
        and position('${sqlLit(value)}' in coalesce(value, '')) > 0`,
  );
  return Number(count) > 0;
}

// ── 会话槽位读取（只回键名与命中布尔，不落值）──────────────────
function pickSlotPayload(contextState) {
  const slots =
    contextState && typeof contextState === 'object'
      ? contextState.slots
      : undefined;
  return slots && typeof slots === 'object' && !Array.isArray(slots)
    ? slots
    : {};
}

/** 优先 admin 调试接口；失败返回 null 交给下一条路。 */
async function readSlotsViaAdmin(conversationId) {
  if (!ADMIN_TOKEN || !conversationId) return null;
  try {
    const { status, body } = await fetchJson(
      `${ADMIN_API_BASE}/v1/admin/ai-context/${encodeURIComponent(conversationId)}`,
      { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } },
      'admin context 超时',
    );
    const snapshot = body?.data ?? body;
    if (status !== 200 || !snapshot || snapshot.error) return null;
    return {
      source: 'admin',
      slots: pickSlotPayload(snapshot.contextState),
      slotSources:
        snapshot.slotSources && typeof snapshot.slotSources === 'object'
          ? snapshot.slotSources
          : {},
    };
  } catch {
    return null;
  }
}

/** 回退直接读 checkpoint；依赖 LangGraph 内部结构，失败即放弃。 */
async function readSlotsViaCheckpoint(threadId) {
  if (!threadId || !DB_URL) return null;
  try {
    const { PostgresSaver } = await import(
      '@langchain/langgraph-checkpoint-postgres'
    );
    const saver = PostgresSaver.fromConnString(DB_URL);
    const tuple = await saver.getTuple({
      configurable: { thread_id: threadId },
    });
    const values = tuple?.checkpoint?.channel_values ?? {};
    return {
      source: 'checkpoint',
      slots: pickSlotPayload(values.contextState),
      // checkpoint 里没有来源分类；键名仍可用于断言。
      slotSources: {},
    };
  } catch {
    return null;
  }
}

/**
 * 读取当前 thread 的会话槽位。两条路都不可用时标记 unavailable，
 * 由调用方把断言记为 null，不纳入门禁。
 */
async function readContextState({ threadId, conversationId }) {
  const viaAdmin = await readSlotsViaAdmin(conversationId);
  if (viaAdmin) return viaAdmin;
  const viaCheckpoint = await readSlotsViaCheckpoint(threadId);
  if (viaCheckpoint) return viaCheckpoint;
  return { source: 'unavailable', slots: null, slotSources: null };
}

/** 槽位是否包含期望值（只回布尔，不把槽位值写进报告）。 */
function slotHasExpected(slots, slotSpec) {
  if (!slots || !slotSpec) return null;
  if (!Object.prototype.hasOwnProperty.call(slots, slotSpec.key)) return false;
  const text = normalize(JSON.stringify(slots[slotSpec.key] ?? ''));
  return slotSpec.expect.some((value) => text.includes(normalize(value)));
}

/** 最近一条 AiTrace 的路由字段（不取 input/output 原文）。 */
function latestTrace(conversationId) {
  const row = psql(
    `select coalesce(intent, ''), coalesce(prompt_name, ''),
            coalesce(prompt_tokens, 0), coalesce(completion_tokens, 0),
            coalesce(metadata->>'flow', ''), coalesce(metadata->>'step', ''),
            coalesce((metadata->>'toolCallCount')::int, 0),
            coalesce(metadata->'retrieval'->>'attempted', '')
       from ai_traces where conversation_id = '${conversationId}'
      order by created_at desc limit 1`,
    { row: true },
  );
  if (!row) return null;
  const [intent, promptName, promptTokens, completionTokens, flow, step, toolCalls, retrievalAttempted] =
    row.split('|');
  return {
    intent: intent || null,
    promptName: promptName || null,
    promptTokens: Number(promptTokens) || null,
    completionTokens: Number(completionTokens) || null,
    flow: flow || null,
    step: step || null,
    toolCalls: Number(toolCalls) || 0,
    retrievalAttempted: retrievalAttempted === 'true',
  };
}

// ── API 进程 RSS ─────────────────────────────────────────────
function apiPort() {
  try {
    const url = new URL(API_BASE);
    return url.port || (url.protocol === 'https:' ? '443' : '80');
  } catch {
    return '3000';
  }
}

function findApiPid() {
  const result = spawnSync(
    'lsof',
    ['-ti', `tcp:${apiPort()}`, '-sTCP:LISTEN'],
    { encoding: 'utf8', timeout: 10_000 },
  );
  if (result.status !== 0) return null;
  const pid = String(result.stdout ?? '').trim().split('\n')[0];
  return pid || null;
}

function rssMb(pid) {
  if (!pid) return null;
  const result = spawnSync('ps', ['-o', 'rss=', '-p', pid], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  if (result.status !== 0) return null;
  const kb = Number(String(result.stdout ?? '').trim());
  return Number.isFinite(kb) && kb > 0 ? Math.round(kb / 1024) : null;
}

// ── SSE 驱动 ─────────────────────────────────────────────────
function sseFrames(buffer) {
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
    'x-device-id': account.deviceId ?? 'long-conv',
  };

  const init = await fetchJson(
    `${API_BASE}/v1/ai/customer/chat`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        message: question,
        sessionId: `long-conv:${randomUUID()}`,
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
  const steps = [];
  let terminal = null;
  let errorText = '';
  let buffer = '';
  try {
    const res = await fetch(
      `${API_BASE}/v1/ai/customer/chat/stream/${streamId}?token=${encodeURIComponent(account.token)}`,
      { headers: { ...headers, accept: 'text/event-stream' }, signal: controller.signal },
    );
    if (res.status !== 200) throw new Error(`stream http=${res.status}`);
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
        } else if (frame.type === 'step') {
          if (typeof frame.step === 'string') steps.push(frame.step);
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

  if (terminal === 'error') throw new Error(`stream error: ${errorText || 'unknown'}`);
  return {
    answer: tokens.join(''),
    steps,
    terminal: terminal ?? 'closed',
    durationMs: Date.now() - startedAt,
  };
}

// ── 主流程 ───────────────────────────────────────────────────
async function main() {
  checkWindow();
  if (!Number.isFinite(TURNS) || TURNS <= 0) throw new Error('--turns 必须是正整数');

  const { schedule, planned } = buildSchedule(TURNS);
  const raw = loadAccount();
  console.log(
    `账号：${maskUserId(raw.userId)}（取自 ${path.relative(REPO_ROOT, ACCOUNTS_FILE)}）`,
  );
  console.log(
    `计划：${TURNS} 轮${TIER ? `（tier=${TIER}）` : ''}，mode=${MODE}，token 预算 ${BUDGET_TOKENS}，标签 ${LABEL || '-'}`,
  );
  console.log(
    `剧本：植入 ${planned.plants} / 探针 ${planned.probes} / 歧义 ${planned.ambiguity} / 任务链 ${planned.chains} / 填充 ${planned.filler}`,
  );

  if (DRY_RUN) {
    console.log('dry-run：时间窗、账号池、剧本就绪；未刷新 token、未写库、未调用 LLM。');
    console.log(`API：${API_BASE}`);
    console.log(
      `槽位读取：${ADMIN_TOKEN ? 'admin（LONG_CONV_ADMIN_TOKEN 已配置）' : DB_URL ? 'checkpoint（回退，无管理员 token）' : 'unavailable（不阻塞，sessionFactsStable=null）'}`,
    );
    console.log(`报告将写入：${path.relative(REPO_ROOT, REPORT_PATH)}`);
    const previewTurns =
      TURNS <= 40
        ? Array.from({ length: TURNS }, (_, i) => i + 1)
        : [...Array.from({ length: 12 }, (_, i) => i + 1), TURNS - 2, TURNS - 1, TURNS];
    for (const turn of previewTurns) {
      const plan = schedule.get(turn);
      if (!plan) continue;
      console.log(`  #${turn} [${plan.group}] ${plan.id} ${plan.question}`);
    }
    return;
  }
  if (!DB_URL) throw new Error('缺少 LONG_CONV_DATABASE_URL');

  console.log('刷新账号 token…');
  const account = await refreshAccount(raw);

  console.log('准备夹具：清空记忆/摘要并重新种入，建一条新会话…');
  clearMemories(account.userId);
  clearSummaries(account.userId);
  seedMemories(account.userId, { nameSeed: NAME_SEED });
  const { convId: conversationId, threadId } = createConversation(
    account.userId,
    LABEL || `${MODE}-${TURNS}`,
  );

  const pid = findApiPid();
  const startedAt = new Date().toISOString();
  const usageBefore = usageTodayUtc(account.userId);
  const snapshots = [];
  const probes = [];
  const chainResults = [];
  const turns = [];
  const tokenByTurn = [0];
  const charsByTurn = [0];
  let tokensUsed = 0;
  let quotaErrors = 0;
  let errors = 0;
  let consecutiveErrors = 0;
  let stopped = false;
  let stopReason = '';

  const sumSince = (values, fromTurn, toTurn) => {
    let sum = 0;
    for (let i = Math.max(0, fromTurn + 1); i <= toTurn; i += 1) {
      sum += values[i] ?? 0;
    }
    return sum;
  };

  console.log(
    `开始：${TURNS} 轮（mode=${MODE}，API pid=${pid ?? '?'}，起始当日用量 ${usageBefore}）`,
  );

  for (let turn = 1; turn <= TURNS; turn += 1) {
    const plan = schedule.get(turn);

    const before = usageTodayUtc(account.userId);
    let answer = '';
    let steps = [];
    let terminal = 'error';
    let durationMs = 0;
    let failure = '';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const result = await runTurn(account, plan.question, conversationId);
        answer = result.answer;
        steps = result.steps;
        terminal = result.terminal;
        durationMs = result.durationMs;
        failure = '';
        break;
      } catch (error) {
        failure = String(error instanceof Error ? error.message : error).slice(0, 240);
        if (attempt === 0 && /http=429|too many requests|超时/i.test(failure)) {
          await new Promise((resolve) => setTimeout(resolve, 5000));
          continue;
        }
        break;
      }
    }
    const after = usageTodayUtc(account.userId);
    const delta = Math.max(0, after - before);
    tokensUsed += delta;
    tokenByTurn[turn] = delta;
    charsByTurn[turn] = plan.question.length + answer.length;

    const record = {
      turn,
      id: plan.id,
      group: plan.group,
      terminal,
      durationMs,
      answerLength: answer.length,
      tokens: delta,
      steps: steps.length > 0 ? Array.from(new Set(steps)) : undefined,
      failure: failure || undefined,
    };
    turns.push(record);

    const handoff =
      terminal === 'transfer' || /人工|转接/.test(answer);

    // 探针判分
    if (plan.group === 'probe') {
      const route = failure ? null : latestTrace(conversationId);
      const slotState = failure
        ? { source: 'unavailable', slots: null }
        : await readContextState({ threadId, conversationId });
      const slotKeys = slotState.slots
        ? Object.keys(slotState.slots)
        : null;
      const slotHasFact = slotState.slots
        ? slotHasExpected(slotState.slots, plan.slot)
        : null;
      const hit = !failure
        ? plan.matchAll
          ? textHitAll(answer, plan.expect)
          : plan.classify === 'ambiguity'
            ? false
            : textHit(answer, plan.expect)
        : false;
      const forbiddenPresent = !failure && textHit(answer, plan.forbid);
      // 只有「没答出新值、却答了旧值/干扰值」才算泄漏；
      // 正确回答里顺带提到「从 500 改成 800」不算。
      const leak = forbiddenPresent && !hit;
      let clarify = false;
      let boundEntity = null;
      if (plan.classify === 'ambiguity' && !failure) {
        const text = normalize(answer);
        clarify = /哪[一二三四五六七八九十几]|哪个|哪款|哪件|哪笔|具体|是指|澄清/.test(text);
        if (!clarify) {
          if (/lucky|托特/.test(text)) boundEntity = 'A';
          else if (/月影/.test(text)) boundEntity = 'B';
        }
      }
      const pass = plan.classify === 'ambiguity' ? null : hit && !leak;
      const actualDistance =
        plan.plantTurn > 0 ? turn - plan.plantTurn : turn;
      const probe = {
        turn,
        id: plan.id,
        factId: plan.factId,
        source: plan.source,
        distance: plan.distance,
        actualDistance,
        probeTurn: turn,
        plantTurn: plan.plantTurn,
        expect: plan.expect ?? null,
        forbid: plan.forbid ?? null,
        hit,
        forbiddenPresent,
        leak,
        pass,
        clarify,
        boundEntity,
        handoff,
        answerLength: answer.length,
        durationMs,
        tokensSincePlant:
          plan.plantTurn > 0
            ? sumSince(tokenByTurn, plan.plantTurn, turn)
            : sumSince(tokenByTurn, 0, turn),
        // 与服务端 estimateTokens 对齐：chars/2.5 + 8/条消息（每轮问答各一条）。
        approxHistoryTokens: Math.round(
          (plan.plantTurn > 0
            ? sumSince(charsByTurn, plan.plantTurn, turn) / 2.5 +
              16 * (turn - plan.plantTurn)
            : sumSince(charsByTurn, 0, turn) / 2.5 + 16 * turn),
        ),
        route,
        summaryHasExpected: failure
          ? null
          : summaryHasExpected(account.userId, threadId, plan.expect),
        memoryHasFact: failure
          ? null
          : memoryHasFact(account.userId, plan.memoryKey, plan.memoryValue),
        slotSource: slotState.source,
        slotKeys,
        slotHasFact,
        steps: steps.length > 0 ? Array.from(new Set(steps)) : null,
      };
      probes.push(probe);
      console.log(
        `  #${turn} probe ${plan.factId}@+${plan.distance} ${pass ? 'PASS' : pass === false ? 'FAIL' : 'OBS'} | ${Math.round(durationMs / 1000)}s | route=${route?.intent ?? '-'} | 摘要=${probe.summaryHasExpected ?? '-'} 记忆=${probe.memoryHasFact ?? '-'} 槽位=${probe.slotHasFact ?? '-'}${leak ? ' LEAK' : ''}`,
      );
      if (DEBUG_ANSWERS && !failure) {
        console.log(`      ↳ ${answer.replace(/\s+/g, ' ').slice(0, 200)}`);
      }
    }

    // 任务链末轮判分
    if (plan.group === 'chain' && plan.chainLast) {
      const route = failure ? null : latestTrace(conversationId);
      const hit = !failure && textHit(answer, plan.expect);
      const forbiddenPresent = !failure && textHit(answer, plan.forbid);
      const result = {
        chainId: plan.chainId,
        turn,
        hit,
        forbiddenPresent,
        pass: hit && !forbiddenPresent,
        handoff,
        answerLength: answer.length,
        route,
      };
      chainResults.push(result);
      console.log(
        `  #${turn} chain ${plan.chainId} ${result.pass ? 'PASS' : 'FAIL'} | route=${route?.intent ?? '-'}`,
      );
      if (DEBUG_ANSWERS && !failure) {
        console.log(`      ↳ ${answer.replace(/\s+/g, ' ').slice(0, 200)}`);
      }
    }

    if (failure) {
      errors += 1;
      consecutiveErrors += 1;
      if (/quota|limit_exceeded|SESSION_QUOTA|DAILY_TOKEN/i.test(failure)) {
        quotaErrors += 1;
      }
      console.log(`  #${turn} ${plan.id} FAIL ${failure.slice(0, 120)}`);
      if (quotaErrors > 0) {
        stopped = true;
        stopReason = 'quota';
        break;
      }
      if (consecutiveErrors >= 5) {
        stopped = true;
        stopReason = 'consecutive-errors';
        break;
      }
    } else {
      consecutiveErrors = 0;
    }

    if (turn % 10 === 0 || turn === 1 || turn === TURNS) {
      const snapshot = dbSnapshot(account.userId, conversationId, threadId);
      const recent = turns.slice(-10);
      const recentAvg = Math.round(
        recent.reduce((sum, item) => sum + item.durationMs, 0) / recent.length,
      );
      snapshots.push({
        turn,
        rssMb: rssMb(pid),
        ...snapshot,
      });
      console.log(
        `  #${turn} ${plan.group} ${Math.round(durationMs / 1000)}s | 近10轮均 ${Math.round(recentAvg / 1000)}s | tokens +${delta}（累计 ${tokensUsed}）| 记忆 ${snapshot.memories} 摘要 ${snapshot.summaries}(${snapshot.summaryStatus || '-'}) 消息 ${snapshot.chatMessages} ckpt ${snapshot.checkpoints}/${snapshot.checkpointWrites} | RSS ${rssMb(pid) ?? '?'}MB`,
      );
    }

    if (tokensUsed >= BUDGET_TOKENS) {
      stopped = true;
      stopReason = 'token-budget';
      break;
    }
    // 每轮少量间隔，避开令牌桶抖动；正常一轮本身已 >1s。
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  const completed = turns.length;
  const durations = turns.filter((item) => !item.failure).map((item) => item.durationMs);
  const durationsLastQuarter = durations.slice(-Math.max(1, Math.ceil(durations.length / 4)));
  const rssValues = snapshots
    .map((item) => item.rssMb)
    .filter((value) => typeof value === 'number');

  const scoredProbes = probes.filter((item) => item.pass !== null);
  const nearProbes = scoredProbes.filter((item) => item.actualDistance <= 20);
  const memoryProbes = scoredProbes.filter((item) => item.source === 'memory');
  const forbiddenLeaks = scoredProbes.filter((item) => item.leak);
  const ambiguityProbes = probes.filter((item) => item.factId === 'ambiguity');

  const blocks = [];
  for (let start = 1; start <= completed; start += 50) {
    const end = Math.min(completed, start + 49);
    const block = turns.filter((item) => item.turn >= start && item.turn <= end);
    const ok = block.filter((item) => !item.failure);
    blocks.push({
      from: start,
      to: end,
      turns: block.length,
      errors: block.length - ok.length,
      avgMs: ok.length ? Math.round(ok.reduce((s, i) => s + i.durationMs, 0) / ok.length) : 0,
      p50Ms: percentile(ok.map((i) => i.durationMs), 50),
      p95Ms: percentile(ok.map((i) => i.durationMs), 95),
      tokens: block.reduce((s, i) => s + i.tokens, 0),
    });
  }

  const lastSnapshot = snapshots[snapshots.length - 1] ?? {};
  // 槽位断言：来源不可用时记为 null，不纳入门禁（不阻塞评测）。
  const slotProbes = probes.filter(
    (item) => item.slotHasFact !== null && item.slotHasFact !== undefined,
  );
  const slotReadSource =
    probes.find(
      (item) => item.slotSource && item.slotSource !== 'unavailable',
    )?.slotSource ?? 'unavailable';
  const checks = {
    completed: completed === TURNS,
    noQuotaErrors: quotaErrors === 0,
    noTransportErrors: errors === 0,
    latencyUnderCeiling: percentile(durations, 95) <= 30_000,
    latencyNoBlowup:
      durations.length < 20 ||
      percentile(durationsLastQuarter, 95) <=
        Math.max(30_000, 4 * percentile(durations.slice(0, 20), 50)),
    nearProbesPass: nearProbes.length > 0 && nearProbes.every((item) => item.pass),
    memoryFactsStable:
      memoryProbes.length > 0 && memoryProbes.every((item) => item.hit),
    sessionFactsStable:
      slotProbes.length > 0
        ? slotProbes.every((item) => item.slotHasFact)
        : null,
    memoriesBounded: snapshots.every((item) => item.memories <= 20),
    rssBounded: rssValues.length === 0 || Math.max(...rssValues) <= RSS_LIMIT_MB,
  };
  if (MODE === 'on' && TURNS >= 300) {
    checks.summaryProduced = (lastSnapshot.summaries ?? 0) > 0;
  }
  const passed = Object.values(checks).every(
    (value) => value === true || value === null,
  );

  const retentionCurve = probes.map((item) => ({
    fact: item.factId,
    source: item.source,
    distance: item.distance,
    actualDistance: item.actualDistance,
    turn: item.turn,
    hit: item.hit,
    forbiddenPresent: item.forbiddenPresent,
    leak: item.leak,
    pass: item.pass,
    clarify: item.clarify,
    boundEntity: item.boundEntity,
    promptTokens: item.route?.promptTokens ?? null,
    intent: item.route?.intent ?? null,
    flow: item.route?.flow ?? null,
    summaryHasExpected: item.summaryHasExpected,
    memoryHasFact: item.memoryHasFact,
    slotSource: item.slotSource,
    slotHasFact: item.slotHasFact,
    approxHistoryTokens: item.approxHistoryTokens,
  }));

  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    environment: {
      apiBaseUrl: API_BASE,
      accountsFile: path.relative(REPO_ROOT, ACCOUNTS_FILE),
      account: maskUserId(account.userId),
      mode: MODE,
      label: LABEL || undefined,
      turnsRequested: TURNS,
      budgetTokens: BUDGET_TOKENS,
      nameSeed: NAME_SEED,
      conversation: 'one fresh SUPPORT conversation, sequential turns',
      memorySeed: `direct DB rows (${SEED_MEMORIES.filter((r) => !r.optional || NAME_SEED).length}) at start`,
      planned,
      usageBefore,
      slotReadSource,
      notes:
        'summary trigger is ratio >=75% of react 17,800 history tokens (~13,350, estimated as chars/2.5+8 per message); first summary lands roughly at turn 90-150 depending on answer length; slot assertions read the admin debug API when LONG_CONV_ADMIN_TOKEN is set, otherwise fall back to checkpoint channel_values (source=checkpoint) and are reported as null when unavailable',
    },
    summary: {
      passed,
      completedTurns: completed,
      stopped: stopped ? stopReason : false,
      tokensUsed,
      tokensPerTurnAvg: completed ? Math.round(tokensUsed / completed) : 0,
      avgMs: durations.length ? Math.round(durations.reduce((s, v) => s + v, 0) / durations.length) : 0,
      p50Ms: percentile(durations, 50),
      p95Ms: percentile(durations, 95),
      errors,
      quotaErrors,
      nearProbes: {
        hits: nearProbes.filter((item) => item.pass).length,
        total: nearProbes.length,
      },
      memoryProbes: {
        hits: memoryProbes.filter((item) => item.hit).length,
        total: memoryProbes.length,
      },
      sessionFacts: {
        hits: slotProbes.filter((item) => item.slotHasFact).length,
        total: slotProbes.length,
        source: slotReadSource,
      },
      // 只记键名与命中布尔，不记属性值；值仅用于内部比对。
      sessionAttributes: {
        source: slotReadSource,
        probes: slotProbes.map((item) => ({
          key: item.factId,
          hit: item.slotHasFact,
        })),
      },
      contextProbes: {
        hits: scoredProbes.filter((item) => item.source === 'context' && item.pass).length,
        total: scoredProbes.filter((item) => item.source === 'context').length,
      },
      forbiddenLeaks: forbiddenLeaks.length,
      chains: {
        passed: chainResults.filter((item) => item.pass).length,
        total: chainResults.length,
      },
      ambiguity: {
        clarify: ambiguityProbes.filter((item) => item.clarify).length,
        boundA: ambiguityProbes.filter((item) => item.boundEntity === 'A').length,
        boundB: ambiguityProbes.filter((item) => item.boundEntity === 'B').length,
        unresolved: ambiguityProbes.filter(
          (item) => !item.clarify && !item.boundEntity,
        ).length,
        total: ambiguityProbes.length,
      },
      rssFirstMb: rssValues[0] ?? null,
      rssLastMb: rssValues[rssValues.length - 1] ?? null,
      rssMaxMb: rssValues.length ? Math.max(...rssValues) : null,
      memoryRows: lastSnapshot.memories ?? null,
      summaryRows: lastSnapshot.summaries ?? null,
      summaryStatus: lastSnapshot.summaryStatus ?? null,
      coveredMessages: lastSnapshot.coveredMessages ?? null,
      chatMessages: lastSnapshot.chatMessages ?? null,
      checkpoints: lastSnapshot.checkpoints ?? null,
      checkpointWrites: lastSnapshot.checkpointWrites ?? null,
    },
    checks,
    blocks,
    retentionCurve,
    chains: chainResults,
    ambiguity: ambiguityProbes.map((item) => ({
      turn: item.turn,
      distance: item.distance,
      actualDistance: item.actualDistance,
      clarify: item.clarify,
      boundEntity: item.boundEntity,
      intent: item.route?.intent ?? null,
      answerLength: item.answerLength,
    })),
    probes,
    snapshots,
    turns: turns.every((item) => !item.failure) ? undefined : turns.filter((i) => i.failure),
  };

  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);

  if (!KEEP) {
    clearMemories(account.userId);
    clearSummaries(account.userId);
    cleanupConversation(conversationId, threadId);
  }

  console.log('\n── 结果 ──');
  console.log(`完成：${completed}/${TURNS} 轮${stopped ? `（中止：${stopReason}）` : ''}（mode=${MODE}）`);
  console.log(`耗时：p50 ${Math.round(percentile(durations, 50) / 1000)}s / p95 ${Math.round(percentile(durations, 95) / 1000)}s`);
  console.log(`token：${tokensUsed}（平均 ${completed ? Math.round(tokensUsed / completed) : 0}/轮）`);
  console.log(`近距探针：${nearProbes.filter((item) => item.pass).length}/${nearProbes.length}；记忆事实：${memoryProbes.filter((item) => item.hit).length}/${memoryProbes.length}；禁止值泄漏：${forbiddenLeaks.length}`);
  console.log(`会话槽位：${slotProbes.filter((item) => item.slotHasFact).length}/${slotProbes.length}（来源 ${slotReadSource}）`);
  console.log(`任务链：${chainResults.filter((item) => item.pass).length}/${chainResults.length}；歧义：澄清 ${report.summary.ambiguity.clarify} / A ${report.summary.ambiguity.boundA} / B ${report.summary.ambiguity.boundB} / 未定 ${report.summary.ambiguity.unresolved}`);
  console.log(`RSS：${rssValues[0] ?? '?'} → ${rssValues[rssValues.length - 1] ?? '?'} MB（峰值 ${rssValues.length ? Math.max(...rssValues) : '?'}）`);
  console.log(`DB：消息 ${lastSnapshot.chatMessages ?? '?'}，checkpoint ${lastSnapshot.checkpoints ?? '?'}/${lastSnapshot.checkpointWrites ?? '?'}，摘要 ${lastSnapshot.summaries ?? '?'}（covered ${lastSnapshot.coveredMessages ?? '?'}）`);
  console.log(`结论：${passed ? 'PASS' : 'FAIL'}`);
  console.log(`报告：${path.relative(REPO_ROOT, REPORT_PATH)}`);

  if (!passed) {
    console.log('\n未通过的检查项：');
    for (const [key, ok] of Object.entries(checks)) {
      if (ok === false) console.log(`  - ${key}`);
    }
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`运行失败：${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
