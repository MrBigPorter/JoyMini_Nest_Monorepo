/**
 * QA 数据库测试辅助：运行时加载 qa/.env.qa、解析真实 QA 端口、生成隔离前缀、
 * 清理测试数据。绝不打印环境变量或凭证值。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PrismaClient } from '@prisma/client';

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
