/**
 * 运营趋势接口 e2e（真实 QA API + 真实 QA Postgres）。
 *
 * 前置：
 *   docker compose -f qa/compose.qa.yml up -d
 *   qa/scripts/restart-api.sh          # API 跑在 4102，读取 qa/.env.qa
 *
 * 用例自己种一个完整 UTC 日的数据、跑 snapshotDay、再走 HTTP 断言：
 *   - 趋势只包含该日、值/分子/分母正确；
 *   - VIEWER 403；
 *   - days 越界被 clamp。
 *
 * 运行：
 *   npx jest --config ./test/jest-e2e.json --runInBand test/ai-ops/ops-trends.e2e-spec.ts
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as jwt from 'jsonwebtoken';
import { ConversationType } from '@prisma/client';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AiOpsSnapshotService } from '@api/admin/ai-ops/ai-ops-snapshot.service';

const QA_ENV_FILE = path.resolve(__dirname, '../../../../qa/.env.qa');

function loadQaEnv(): void {
  if (!fs.existsSync(QA_ENV_FILE)) return;
  for (const line of fs.readFileSync(QA_ENV_FILE, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    process.env[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
}

// 允许 shell 显式指定 DATABASE_URL（QA 库端口被占用时用临时端口）。
const shellDatabaseUrl = process.env.DATABASE_URL;
loadQaEnv();
if (shellDatabaseUrl) process.env.DATABASE_URL = shellDatabaseUrl;

const API_BASE = (process.env.QA_API_URL ?? 'http://127.0.0.1:4102/api').replace(
  /\/$/,
  '',
);
const ADMIN_SECRET =
  process.env.ADMIN_JWT_SECRET ?? 'qa_admin_jwt_secret_change_me_0123456789';

const ADMIN_ID = 'qa_ops_admin';
const VIEWER_ID = 'qa_ops_viewer';

const DAY_MS = 24 * 60 * 60 * 1000;
/** 6 天前的 UTC 日：一定已结束，且落在 days=7 的窗口内。 */
const D = new Date(Date.now() - 6 * DAY_MS).toISOString().slice(0, 10);
const dayStart = new Date(`${D}T00:00:00.000Z`);
const dayEnd = new Date(dayStart.getTime() + DAY_MS - 1);
const at = (hour: number) => new Date(dayStart.getTime() + hour * 3600_000);

const prisma = new PrismaService();
const snapshot = new AiOpsSnapshotService(prisma);

function tokenFor(id: string, role: 'ADMIN' | 'VIEWER'): string {
  return jwt.sign(
    { sub: id, role, type: 'admin', username: id },
    ADMIN_SECRET,
    { expiresIn: '1h' },
  );
}

async function api(
  endpoint: string,
  role?: 'ADMIN' | 'VIEWER',
): Promise<{ status: number; body: any; data: any }> {
  const res = await fetch(`${API_BASE}${endpoint}`, {
    headers: role
      ? { Authorization: `Bearer ${tokenFor(role === 'ADMIN' ? ADMIN_ID : VIEWER_ID, role)}` }
      : {},
  });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, data: parsed?.data };
}

async function waitForApi(): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${API_BASE}/v1/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`QA API not reachable at ${API_BASE}`);
}

async function cleanFixtures(): Promise<void> {
  await prisma.aiAnswerFeedback.deleteMany({
    where: { id: { startsWith: 'qa_ops_fb_' } },
  });
  await prisma.aiActionRequest.deleteMany({
    where: { id: { startsWith: 'qa_ops_action_' } },
  });
  await prisma.aiTrace.deleteMany({
    where: { id: { startsWith: 'qa_ops_trace_' } },
  });
  await prisma.aiUsageDaily.deleteMany({
    where: { userId: 'qa_ops_user' },
  });
  await prisma.supportSlaSnapshot.deleteMany({
    where: { bucket: { gte: dayStart, lte: dayEnd } },
  });
  await prisma.conversation.deleteMany({
    where: { id: { startsWith: 'qa_ops_conv_' } },
  });
  await prisma.aiOpsMetricDaily.deleteMany({ where: { day: dayStart } });
}

async function seedFixtures(): Promise<void> {
  await prisma.adminUser.upsert({
    where: { id: ADMIN_ID },
    update: { role: 'ADMIN', status: 1 },
    create: {
      id: ADMIN_ID,
      username: ADMIN_ID,
      password: 'qa-only-not-a-real-secret',
      role: 'ADMIN',
      realName: 'QA Ops Admin',
    },
  });
  await prisma.adminUser.upsert({
    where: { id: VIEWER_ID },
    update: { role: 'VIEWER', status: 1 },
    create: {
      id: VIEWER_ID,
      username: VIEWER_ID,
      password: 'qa-only-not-a-real-secret',
      role: 'VIEWER',
      realName: 'QA Ops Viewer',
    },
  });

  await prisma.conversation.createMany({
    data: [
      {
        id: 'qa_ops_conv_support',
        type: ConversationType.SUPPORT,
        createdAt: at(10),
      },
      {
        id: 'qa_ops_conv_transfer',
        type: ConversationType.AI,
        createdAt: at(11),
        transferredAt: at(12),
        transferReason: 'explicit_request',
      },
      {
        id: 'qa_ops_conv_sim',
        type: ConversationType.SUPPORT,
        createdAt: at(13),
        aiMetadata: { trafficSource: 'simulation_support_v1' },
      },
    ],
  });

  await prisma.aiAnswerFeedback.create({
    data: {
      id: 'qa_ops_fb_model',
      conversationId: 'qa_ops_conv_support',
      source: 'implicit',
      failureKind: 'MODEL_ERROR',
      reviewStatus: 'REVIEWED',
      createdAt: at(14),
    },
  });

  await prisma.aiActionRequest.createMany({
    data: [
      {
        id: 'qa_ops_action_exec',
        conversationId: 'qa_ops_conv_support',
        userId: 'qa_ops_user',
        action: 'create_ticket',
        status: 'EXECUTED',
        executedAt: at(15),
        createdAt: at(15),
      },
      {
        id: 'qa_ops_action_pending',
        conversationId: 'qa_ops_conv_support',
        userId: 'qa_ops_user',
        action: 'create_ticket',
        status: 'CONFIRM_CREATED',
        createdAt: at(15),
      },
    ],
  });

  await prisma.supportSlaSnapshot.createMany({
    data: [
      { bucket: at(16), waiting: 5, breached: 0, longestWait: 60 },
      {
        bucket: new Date(at(16).getTime() + 60_000),
        waiting: 2,
        breached: 1,
        longestWait: 120,
      },
    ],
  });

  await prisma.aiUsageDaily.create({
    data: {
      userId: 'qa_ops_user',
      date: dayStart,
      promptTokens: 300,
      completionTokens: 200,
      totalTokens: 500,
      requests: 5,
    },
  });

  await prisma.aiTrace.createMany({
    data: [
      {
        id: 'qa_ops_trace_1',
        conversationId: 'qa_ops_conv_support',
        source: 'production',
        intent: 'order',
        status: 'SUCCESS',
        latencyMs: 100,
        createdAt: at(17),
      },
      {
        id: 'qa_ops_trace_2',
        conversationId: 'qa_ops_conv_support',
        source: 'production',
        intent: 'refund',
        status: 'SUCCESS',
        latencyMs: 200,
        createdAt: at(17),
      },
    ],
  });
}

beforeAll(async () => {
  await waitForApi();
  await cleanFixtures();
  await seedFixtures();
  await snapshot.snapshotDay(D);
}, 120_000);

afterAll(async () => {
  await cleanFixtures();
  await prisma.adminUser.deleteMany({
    where: { id: { in: [ADMIN_ID, VIEWER_ID] } },
  });
  await prisma.$disconnect();
});

describe('GET /v1/admin/ai-ops/trends', () => {
  it('返回该完整 UTC 日的运营指标，分子/分母与快照一致', async () => {
    const res = await api('/v1/admin/ai-ops/trends?days=7', 'ADMIN');

    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ days: 7, timezone: 'UTC' });

    const series = Object.fromEntries(
      res.data.series.map((item: any) => [item.key, item]),
    );
    const point = (key: string) =>
      series[key]?.points.find((item: any) => item.date === D);

    expect(point('session_volume')).toMatchObject({
      value: 2,
      numerator: 2,
      denominator: 1,
    });
    expect(point('session_volume_sim')).toMatchObject({
      value: 1,
      numerator: 1,
    });
    expect(point('handoff_rate')).toMatchObject({
      value: 0.5,
      numerator: 1,
      denominator: 2,
    });
    expect(point('action_success_rate')).toMatchObject({
      value: 1,
      numerator: 1,
      denominator: 1,
    });
    expect(point('feedback_model_error')).toMatchObject({ value: 1 });
    expect(point('sla_breached_ratio')).toMatchObject({
      value: 0.5,
      numerator: 1,
      denominator: 2,
    });
    expect(point('sla_waiting_peak')).toMatchObject({ value: 5 });
    expect(point('token_total')).toMatchObject({ value: 500 });
    expect(point('latency_p50')).toMatchObject({ sampleSize: 2 });
    expect(point('intent_order')).toMatchObject({ value: 0.5 });
  });

  it('VIEWER 访问返回 403', async () => {
    const res = await api('/v1/admin/ai-ops/trends?days=7', 'VIEWER');
    expect(res.status).toBe(403);
  });

  it('days=0 被 clamp 到 1', async () => {
    const res = await api('/v1/admin/ai-ops/trends?days=0', 'ADMIN');
    expect(res.status).toBe(200);
    expect(res.data.days).toBe(1);
  });
});
