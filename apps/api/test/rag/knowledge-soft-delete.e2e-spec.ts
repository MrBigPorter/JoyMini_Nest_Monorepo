/**
 * 知识库软删 e2e — 删除 → 默认读取不可见 → 检索不命中 → 恢复 → 重新命中；
 * VIEWER 删除/恢复 403；操作日志记录操作人。
 *
 * 运行前置（QA 栈在 4102 上）：
 *   bash qa/scripts/restart-api.sh
 *   npx jest --config ./test/jest-e2e.json --runInBand test/rag/knowledge-soft-delete.e2e-spec.ts
 *
 * 检索断言只依赖 PG 关键词层（chunk 正文里的探针词），不依赖 Meili：
 * Meili 残留命中由单测覆盖；这里验证的是"删除后整条检索链路查不到"。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as jwt from 'jsonwebtoken';
import { PrismaService } from '@api/common/prisma/prisma.service';

const QA_ENV_FILE = path.resolve(__dirname, '../../../../qa/.env.qa');

function readQaEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  if (!fs.existsSync(QA_ENV_FILE)) return env;
  for (const line of fs.readFileSync(QA_ENV_FILE, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    env[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return env;
}

const ENV = readQaEnv();
for (const [key, value] of Object.entries(ENV)) {
  // 显式传入的环境变量优先：QA 栈的 DATABASE_URL 可能与 qa/.env.qa 漂移，
  // 跑测试时可用 `DATABASE_URL=... npx jest ...` 覆盖，不用改 env 文件。
  if (process.env[key] === undefined) process.env[key] = value;
}

const API_BASE = (ENV.QA_API_URL ?? 'http://127.0.0.1:4102/api').replace(
  /\/$/,
  '',
);
const JWT_SECRET =
  ENV.ADMIN_JWT_SECRET ?? 'qa_admin_jwt_secret_change_me_0123456789';

const PREFIX = 'qa_soft_delete_';
const DOC_ID = `${PREFIX}probe_doc`;
const PROBE_TOKEN = 'softdeleteprobe';
const ADMIN_USERNAME = 'qa_soft_delete_admin';
const VIEWER_USERNAME = 'qa_soft_delete_viewer';

const prisma = new PrismaService();

let adminId: string;
let viewerId: string;
let adminToken: string;
let viewerToken: string;
let documentId: string;

interface ApiResult {
  status: number;
  body: any;
  data: any;
}

async function api(
  method: string,
  endpoint: string,
  body?: unknown,
  token: string = adminToken,
): Promise<ApiResult> {
  const res = await fetch(`${API_BASE}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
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
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`QA API not reachable at ${API_BASE}`);
}

function signToken(userId: string, role: 'ADMIN' | 'VIEWER'): string {
  return jwt.sign(
    { sub: userId, role, type: 'admin', username: `${userId}-qa` },
    JWT_SECRET,
    { expiresIn: '1h' },
  );
}

async function searchProbe(): Promise<ApiResult> {
  return api('POST', '/v1/admin/rag/documents/search', {
    query: PROBE_TOKEN,
    topK: 10,
    rerank: false,
  });
}

function searchedDocumentIds(result: ApiResult): string[] {
  const rows: any[] = Array.isArray(result.data) ? result.data : [];
  return rows.map((row) => row.documentId);
}

/** 恢复后重建索引是异步的；关键词层通常会立刻命中，留 15s 兜底。 */
async function waitForSearchHit(): Promise<string[]> {
  const deadline = Date.now() + 15_000;
  let ids: string[] = [];
  while (Date.now() < deadline) {
    const result = await searchProbe();
    expect(result.status).toBe(200);
    ids = searchedDocumentIds(result);
    if (ids.includes(documentId)) return ids;
    await new Promise((r) => setTimeout(r, 500));
  }
  return ids;
}

async function cleanupDocs(): Promise<void> {
  // chunks 通过 onDelete: Cascade 一并清理
  await prisma.knowledgeDocument.deleteMany({
    where: { docId: { startsWith: PREFIX } },
  });
}

beforeAll(async () => {
  await waitForApi();

  const admin = await prisma.adminUser.upsert({
    where: { username: ADMIN_USERNAME },
    update: { role: 'ADMIN' },
    create: {
      username: ADMIN_USERNAME,
      password: 'qa-test-only',
      role: 'ADMIN',
    },
  });
  const viewer = await prisma.adminUser.upsert({
    where: { username: VIEWER_USERNAME },
    update: { role: 'VIEWER' },
    create: {
      username: VIEWER_USERNAME,
      password: 'qa-test-only',
      role: 'VIEWER',
    },
  });
  adminId = admin.id;
  viewerId = viewer.id;
  adminToken = signToken(adminId, 'ADMIN');
  viewerToken = signToken(viewerId, 'VIEWER');

  await cleanupDocs();

  const created = await api('POST', '/v1/admin/rag/documents', {
    title: `Soft delete probe ${PROBE_TOKEN}`,
    domain: 'common',
    docId: DOC_ID,
    keywords: [PROBE_TOKEN],
    locale: 'en',
    content: `This document exists only to prove soft delete filtering. ${PROBE_TOKEN}.`,
  });
  expect(created.status).toBe(201);
  documentId = created.data.id as string;

  // create 从 activeVersion=0 起步；这里直接造一个已激活版本 + 分块，
  // 让关键词检索层（要求 document_version = active_version）可以命中。
  await prisma.knowledgeDocument.update({
    where: { id: documentId },
    data: { activeVersion: 1, version: 1 },
  });
  await prisma.documentChunk.create({
    data: {
      documentId,
      chunkIndex: 0,
      content: `soft delete probe chunk ${PROBE_TOKEN}`,
      documentVersion: 1,
    },
  });
});

afterAll(async () => {
  await cleanupDocs();
  await prisma.$disconnect();
});

describe('Knowledge soft delete e2e', () => {
  it('删除后默认列表不可见，回收站可见，详情 404', async () => {
    // 删除前先确认检索能命中，后面的"删除后不命中"才不是空断言。
    const hitBeforeDelete = await searchProbe();
    expect(hitBeforeDelete.status).toBe(200);
    expect(searchedDocumentIds(hitBeforeDelete)).toContain(documentId);

    const before = await api(
      'GET',
      `/v1/admin/rag/documents?search=${PROBE_TOKEN}`,
    );
    expect(before.status).toBe(200);
    expect(before.data.total).toBe(1);

    const deleted = await api(
      'DELETE',
      `/v1/admin/rag/documents/${documentId}`,
    );
    expect(deleted.status).toBe(200);
    expect(deleted.data.deletedAt).toBeTruthy();

    const defaultList = await api(
      'GET',
      `/v1/admin/rag/documents?search=${PROBE_TOKEN}`,
    );
    expect(defaultList.data.total).toBe(0);

    const recycleBin = await api(
      'GET',
      `/v1/admin/rag/documents?search=${PROBE_TOKEN}&status=deleted`,
    );
    expect(recycleBin.data.total).toBe(1);
    expect(recycleBin.data.list[0].id).toBe(documentId);

    const all = await api(
      'GET',
      `/v1/admin/rag/documents?search=${PROBE_TOKEN}&status=all`,
    );
    expect(all.data.total).toBe(1);

    const detail = await api('GET', `/v1/admin/rag/documents/${documentId}`);
    expect(detail.status).toBe(404);
  });

  it('删除后检索不命中；恢复后重新命中', async () => {
    const hitWhileDeleted = await searchProbe();
    expect(hitWhileDeleted.status).toBe(200);
    expect(searchedDocumentIds(hitWhileDeleted)).not.toContain(documentId);

    const restored = await api(
      'PATCH',
      `/v1/admin/rag/documents/${documentId}/restore`,
    );
    expect(restored.status).toBe(200);
    expect(restored.data.deletedAt).toBeNull();
    expect(typeof restored.data.reindexQueued).toBe('boolean');

    const ids = await waitForSearchHit();
    expect(ids).toContain(documentId);

    const defaultList = await api(
      'GET',
      `/v1/admin/rag/documents?search=${PROBE_TOKEN}`,
    );
    expect(defaultList.data.total).toBe(1);
  });

  it('删除与恢复均写入操作日志（含操作人）', async () => {
    const logs = await api(
      'GET',
      `/v1/admin/operation-logs/list?keyword=${DOC_ID}&pageSize=50`,
    );
    expect(logs.status).toBe(200);
    const actions = (logs.data.list as any[])
      .filter((row) => row.adminId === adminId)
      .map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(['delete', 'restore']));
  });

  it('VIEWER 删除与恢复均返回 403，且文档状态不变', async () => {
    const viewerDelete = await api(
      'DELETE',
      `/v1/admin/rag/documents/${documentId}`,
      undefined,
      viewerToken,
    );
    expect(viewerDelete.status).toBe(403);

    const viewerRestore = await api(
      'PATCH',
      `/v1/admin/rag/documents/${documentId}/restore`,
      undefined,
      viewerToken,
    );
    expect(viewerRestore.status).toBe(403);

    const doc = await prisma.knowledgeDocument.findUnique({
      where: { id: documentId },
      select: { deletedAt: true },
    });
    expect(doc?.deletedAt).toBeNull();
  });
});
