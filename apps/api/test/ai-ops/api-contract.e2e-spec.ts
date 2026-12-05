/**
 * AI governance API contract — real-backend e2e.
 *
 * Hits a live QA API so global middleware, guards, pipes and filters run
 * exactly as in production (/api/v1/admin/...).
 *
 * Prerequisites: QA Postgres/Redis up and migrated, API started with
 * qa/.env.qa on QA_API_URL (see test/ai-ops/batch1-permissions.e2e-spec.ts).
 *
 * Run: yarn jest --config ./test/jest-e2e.json --runInBand --forceExit \
 *        test/ai-ops/api-contract.e2e-spec.ts
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as jwt from 'jsonwebtoken';
import { PrismaClient } from '@prisma/client';

const QA_ENV_FILE = path.resolve(__dirname, '../../../../qa/.env.qa');

function loadQaEnv(): void {
  if (!fs.existsSync(QA_ENV_FILE)) return;
  const raw = fs.readFileSync(QA_ENV_FILE, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    process.env[key] = value;
  }
}

loadQaEnv();

/**
 * qa/.env.qa 的 DATABASE_URL 端口已漂移：5433 实际映射到 blog-db。
 * QA 栈把 Postgres 映射在 55432，因此按 QA_DB_PORT（默认 55432）重写端口；
 * 需要连其他实例时用 QA_DATABASE_URL 直接覆盖。
 */
function resolveQaDatabaseUrl(): string | undefined {
  if (process.env.QA_DATABASE_URL) return process.env.QA_DATABASE_URL;
  const raw = process.env.DATABASE_URL;
  if (!raw) return undefined;
  const url = new URL(raw);
  url.port = process.env.QA_DB_PORT ?? '55432';
  return url.toString();
}

const prisma = new PrismaClient({
  datasources: { db: { url: resolveQaDatabaseUrl() } },
});

afterAll(async () => {
  await prisma.$disconnect();
});

const API_BASE = (
  process.env.QA_API_URL ?? 'http://127.0.0.1:4102/api'
).replace(/\/$/, '');
const ADMIN_SECRET =
  process.env.ADMIN_JWT_SECRET ?? 'qa_admin_jwt_secret_change_me_0123456789';

const ROLE_IDS: Record<string, string> = {
  VIEWER: 'qa_admin_viewer',
  EDITOR: 'qa_admin_editor',
  ADMIN: 'qa_admin_admin',
  SUPER_ADMIN: 'qa_admin_super',
};

function tokenFor(role: keyof typeof ROLE_IDS): string {
  return jwt.sign(
    {
      sub: ROLE_IDS[role],
      role,
      type: 'admin',
      username: `qa_${role.toLowerCase()}`,
    },
    ADMIN_SECRET,
    { expiresIn: '1h' },
  );
}

interface ApiResult {
  status: number;
  body: any;
}

async function api(
  method: string,
  endpoint: string,
  options: { role?: keyof typeof ROLE_IDS; auth?: string; body?: unknown } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = {};
  if (options.role) headers.Authorization = `Bearer ${tokenFor(options.role)}`;
  if (options.auth !== undefined) headers.Authorization = options.auth;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${API_BASE}${endpoint}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { raw: text };
  }
  return { status: res.status, body: parsed };
}

async function waitForApi(): Promise<void> {
  const deadline = Date.now() + 15_000;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${API_BASE}/v1/health`);
      if (res.ok) return;
      lastError = `health status ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    `QA API not reachable at ${API_BASE} (${lastError}). ` +
      'Start it with qa/.env.qa before running this suite.',
  );
}

const INVALID_TOKEN = 'Bearer qa.invalid.contract.token';

beforeAll(async () => {
  await waitForApi();
});

describe('API contract — 未携带有效凭证', () => {
  it('ai-analysis 写接口返回 401', async () => {
    const res = await api('POST', '/v1/admin/ai-analysis/runs', {
      auth: INVALID_TOKEN,
      body: {},
    });
    expect(res.status).toBe(401);
  });

  it('ai-prompt 写接口返回 401', async () => {
    const res = await api('POST', '/v1/admin/ai-prompt', {
      auth: INVALID_TOKEN,
      body: {},
    });
    expect(res.status).toBe(401);
  });

  it('operation-log 查询返回 401', async () => {
    const res = await api('GET', '/v1/admin/operation-logs/list');
    expect(res.status).toBe(401);
  });

  it('完全无凭证的写请求在进入业务层前被拒绝', async () => {
    // CSRF 中间件先于 JWT 守卫拦截无 Authorization 的写请求（403），
    // 任意一层的拒绝都必须保证不写业务表（见「拒绝请求无副作用」）。
    const res = await api('POST', '/v1/admin/ai-analysis/runs', { body: {} });
    expect([401, 403]).toContain(res.status);
  });
});

describe('API contract — 角色不足', () => {
  it('VIEWER 调用 ai-analysis 写接口返回 403', async () => {
    const res = await api('POST', '/v1/admin/ai-analysis/runs', {
      role: 'VIEWER',
      body: {},
    });
    expect(res.status).toBe(403);
  });

  it('VIEWER 调用 ai-prompt 创建返回 403', async () => {
    const res = await api('POST', '/v1/admin/ai-prompt', {
      role: 'VIEWER',
      body: {
        name: 'contract-e2e-prompt',
        displayName: 'contract e2e',
        category: 'agent',
      },
    });
    expect(res.status).toBe(403);
  });

  it('EDITOR 调用 ai-prompt 删除返回 403', async () => {
    const res = await api('DELETE', '/v1/admin/ai-prompt/qa_missing', {
      role: 'EDITOR',
    });
    expect(res.status).toBe(403);
  });

  it('EDITOR 查询 operation-log 返回 403', async () => {
    const res = await api('GET', '/v1/admin/operation-logs/list', {
      role: 'EDITOR',
    });
    expect(res.status).toBe(403);
  });
});

describe('API contract — 参数非法', () => {
  it('ai-analysis 日期非法返回 400', async () => {
    const res = await api('POST', '/v1/admin/ai-analysis/runs', {
      role: 'ADMIN',
      body: { date: '2026-13-99' },
    });
    expect(res.status).toBe(400);
  });

  it('ai-prompt 缺少必填字段返回 400', async () => {
    const res = await api('POST', '/v1/admin/ai-prompt', {
      role: 'ADMIN',
      body: { name: 'contract-e2e-prompt' },
    });
    expect(res.status).toBe(400);
  });

  it('operation-log 分页参数非法返回 400', async () => {
    const res = await api('GET', '/v1/admin/operation-logs/list?page=0', {
      role: 'VIEWER',
    });
    expect(res.status).toBe(400);
  });
});

describe('API contract — 拒绝请求无副作用', () => {
  async function snapshot() {
    const [runs, prompts, promptVersions, auditLogs] = await Promise.all([
      prisma.aiAnalysisRun.count(),
      prisma.knowledgePrompt.count(),
      prisma.knowledgePromptVersion.count(),
      prisma.adminOperationLog.count(),
    ]);
    return { runs, prompts, promptVersions, auditLogs };
  }

  it('401/403/400 均不新增运行、提示词版本或审计记录', async () => {
    const before = await snapshot();

    await api('POST', '/v1/admin/ai-analysis/runs', {
      auth: INVALID_TOKEN,
      body: {},
    });
    await api('POST', '/v1/admin/ai-analysis/runs', {
      role: 'VIEWER',
      body: { date: '2026-11-21' },
    });
    await api('POST', '/v1/admin/ai-analysis/runs', {
      role: 'ADMIN',
      body: { date: 'not-a-date' },
    });
    await api('POST', '/v1/admin/ai-prompt', {
      role: 'VIEWER',
      body: {
        name: 'contract-e2e-prompt',
        displayName: 'contract e2e',
        category: 'agent',
      },
    });
    await api('POST', '/v1/admin/ai-prompt', {
      role: 'ADMIN',
      body: {},
    });
    await api('DELETE', '/v1/admin/ai-prompt/qa_missing', {
      role: 'EDITOR',
    });

    const after = await snapshot();
    expect(after).toEqual(before);
  });
});

describe('API contract — 合法请求不是一律拒绝', () => {
  it('operation-log 查询返回 200', async () => {
    const res = await api('GET', '/v1/admin/operation-logs/list', {
      role: 'VIEWER',
    });
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(10000);
  });

  it('ai-analysis 运行列表返回 200', async () => {
    const res = await api('GET', '/v1/admin/ai-analysis/runs', {
      role: 'ADMIN',
    });
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(10000);
  });
});
