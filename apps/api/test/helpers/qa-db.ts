/**
 * QA 数据库测试辅助：运行时加载 qa/.env.qa、解析真实 QA 端口、生成隔离前缀、
 * 清理测试数据。绝不打印环境变量或凭证值。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';

const QA_ENV_FILE = path.resolve(__dirname, '../../../../qa/.env.qa');

/** 读取 qa/.env.qa 到 process.env；文件缺失时保持现有环境。 */
export function loadQaEnv(): void {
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

/**
 * qa/.env.qa 的 DATABASE_URL 端口已漂移（5433 可能指向别的实例）。
 * 优先 QA_DATABASE_URL；否则按 QA_DB_PORT（默认 55432）重写端口。
 */
export function resolveQaDatabaseUrl(): string {
  if (process.env.QA_DATABASE_URL) return process.env.QA_DATABASE_URL;
  const raw = process.env.DATABASE_URL;
  if (!raw) {
    throw new Error(
      'QA_DATABASE_URL/DATABASE_URL 未设置；先启动 QA 栈或显式导出 QA_DATABASE_URL',
    );
  }
  const url = new URL(raw);
  url.port = process.env.QA_DB_PORT ?? '55432';
  return url.toString();
}

/** 拒绝误连 dev/prod：库名必须是 joy_mini_qa，除非显式 ALLOW_DEV_DB=1。 */
export function assertQaDatabase(url: string): void {
  if (process.env.ALLOW_DEV_DB === '1') return;
  const dbName = new URL(url).pathname.replace(/^\//, '');
  if (dbName !== 'joy_mini_qa') {
    throw new Error(
      `拒绝在非 QA 库上跑破坏性测试：database=${dbName}；` +
        '设置 QA_DATABASE_URL 或 ALLOW_DEV_DB=1 才能继续',
    );
  }
}

export function createQaPrisma(): PrismaClient {
  loadQaEnv();
  const url = resolveQaDatabaseUrl();
  assertQaDatabase(url);
  return new PrismaClient({ datasources: { db: { url } } });
}

/** 生成 ≤32 字符的测试用户 id（满足 userId VarChar(32)）。 */
export function makeTestUserId(prefix: string, tag = Date.now()): string {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16);
  return `${safePrefix}_${tag.toString(36)}`.slice(0, 32);
}

/** 按外键安全顺序清理某个测试用户的所有记忆数据。 */
export async function cleanupMemory(
  prisma: PrismaClient,
  userId: string,
): Promise<void> {
  await prisma.aiMemoryEvent.deleteMany({ where: { userId } });
  await prisma.aiUserMemory.deleteMany({ where: { userId } });
  await prisma.aiMemorySummary.deleteMany({ where: { userId } });
}

// ── 检查点保留清理（ai-checkpoint-retention）──────────────────────

/** LangGraph 检查点表；`checkpoint_migrations` 不参与清理。 */
export const CHECKPOINT_TABLE_NAMES = [
  'checkpoints',
  'checkpoint_blobs',
  'checkpoint_writes',
] as const;

type CheckpointTable = (typeof CHECKPOINT_TABLE_NAMES)[number];

/** 三表中该 thread 的行数之和。 */
export async function countCheckpointRows(
  prisma: PrismaClient,
  threadId: string,
): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
    SELECT (
      (SELECT COUNT(*) FROM "checkpoints" WHERE thread_id = ${threadId}) +
      (SELECT COUNT(*) FROM "checkpoint_blobs" WHERE thread_id = ${threadId}) +
      (SELECT COUNT(*) FROM "checkpoint_writes" WHERE thread_id = ${threadId})
    )::int AS count
  `);
  return rows[0]?.count ?? 0;
}

/** 直接删三表；用于测试前置/清理，不经过 saver。 */
export async function deleteCheckpointRows(
  prisma: PrismaClient,
  threadId: string,
): Promise<void> {
  for (const table of CHECKPOINT_TABLE_NAMES) {
    await prisma.$executeRaw(
      Prisma.sql`DELETE FROM ${Prisma.raw(`"${table}"`)} WHERE thread_id = ${threadId}`,
    );
  }
}

export interface TestThreadConversation {
  id: string;
  threadId: string;
}

/**
 * 创建带 `threadId` 的会话，用于保留清理 e2e。
 * `threadId` 全局唯一，默认用随机值。
 */
export async function createThreadConversation(
  prisma: PrismaClient,
  opts: {
    type?: 'AI' | 'SUPPORT' | 'GROUP';
    threadId?: string;
    lastMsgTime?: Date | null;
    createdAt?: Date;
    handlerId?: string | null;
    status?: number;
  } = {},
): Promise<TestThreadConversation> {
  const threadId =
    opts.threadId ??
    `qa-retention-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const conversation = await prisma.conversation.create({
    data: {
      type: opts.type ?? 'AI',
      threadId,
      lastMsgTime: opts.lastMsgTime ?? null,
      createdAt: opts.createdAt,
      handlerId: opts.handlerId ?? null,
      status: opts.status ?? 1,
    },
    select: { id: true, threadId: true },
  });
  return { id: conversation.id, threadId };
}

/** 删除测试会话（threadId 可能已被清理任务置空）。 */
export async function deleteTestConversation(
  prisma: PrismaClient,
  conversationId: string,
): Promise<void> {
  await prisma.conversation.deleteMany({ where: { id: conversationId } });
}

/** 删除测试用到的检查点表及其数据（表可能不存在时忽略）。 */
export async function tableExists(
  prisma: PrismaClient,
  table: CheckpointTable,
): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ exists: boolean }>>(Prisma.sql`
    SELECT to_regclass(${`"${table}"`}) IS NOT NULL AS exists
  `);
  return rows[0]?.exists === true;
}

type CheckpointWriter = {
  put: (...args: any[]) => Promise<unknown>;
};

/** 用 saver 写入一条检查点，制造三表数据。 */
export async function writeCheckpointForThread(
  saver: CheckpointWriter,
  threadId: string,
): Promise<void> {
  await saver.put(
    { configurable: { thread_id: threadId, checkpoint_ns: '' } },
    {
      v: 4,
      id: randomUUID(),
      ts: new Date().toISOString(),
      channel_values: { qa: 'checkpoint-retention' },
      channel_versions: { qa: 1 },
      versions_seen: {},
    },
    { source: 'input', step: 0, parents: {} },
    { qa: 1 },
  );
}
