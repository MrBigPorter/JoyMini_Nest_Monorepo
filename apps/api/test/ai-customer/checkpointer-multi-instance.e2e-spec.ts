/**
 * Checkpointer multi-instance persistence — real Postgres e2e.
 *
 * Proves that two independent PostgresSaver instances pointed at the same QA
 * database see each other's checkpoints, i.e. session state is rebuilt from
 * persistence rather than process memory.
 *
 * Prerequisites: QA Postgres up (mapped on 55432) and qa/.env.qa present.
 *
 * Run: yarn jest --config ./test/jest-e2e.json --runInBand --forceExit \
 *        test/ai-customer/checkpointer-multi-instance.e2e-spec.ts
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { RunnableConfig } from '@langchain/core/runnables';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';

const QA_ENV_FILE = path.resolve(__dirname, '../../../../qa/.env.qa');

function loadQaEnv(): void {
  if (!fs.existsSync(QA_ENV_FILE)) return;
  const raw = fs.readFileSync(QA_ENV_FILE, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    process.env[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
}

loadQaEnv();

/** 与 api-contract e2e 相同：qa/.env.qa 的 5433 是 blog-db，QA 库在 55432。 */
function resolveQaDatabaseUrl(): string | undefined {
  if (process.env.QA_DATABASE_URL) return process.env.QA_DATABASE_URL;
  const raw = process.env.DATABASE_URL;
  if (!raw) return undefined;
  const url = new URL(raw);
  url.port = process.env.QA_DB_PORT ?? '55432';
  return url.toString();
}

function threadConfig(threadId: string): RunnableConfig {
  return { configurable: { thread_id: threadId, checkpoint_ns: '' } };
}

function makeCheckpoint(value: string) {
  return {
    v: 4,
    id: randomUUID(),
    ts: new Date().toISOString(),
    channel_values: { conversation: value },
    channel_versions: { conversation: 1 },
    versions_seen: {},
  };
}

describe('checkpointer 跨实例共享 Postgres', () => {
  const url = resolveQaDatabaseUrl();
  const writtenThread = `qa-verif-written-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const missingThread = `qa-verif-missing-${Date.now()}-${randomUUID().slice(0, 8)}`;

  let saverA: PostgresSaver;
  let saverB: PostgresSaver;

  beforeAll(async () => {
    if (!url) {
      throw new Error(
        'QA DATABASE_URL missing; load qa/.env.qa or set QA_DATABASE_URL.',
      );
    }

    saverA = PostgresSaver.fromConnString(url);
    saverB = PostgresSaver.fromConnString(url);
    await saverA.setup();
    await saverB.setup();
  }, 60_000);

  afterAll(async () => {
    if (saverA) {
      await saverA.deleteThread(writtenThread);
      await saverA.deleteThread(missingThread);
      await saverA.end();
    }
    if (saverB) await saverB.end();
  }, 30_000);

  it('实例 A 写入后实例 B 读到一致的状态', async () => {
    await saverA.put(
      threadConfig(writtenThread),
      makeCheckpoint('state-written-by-instance-a'),
      { source: 'input', step: 0, parents: {} },
      { conversation: 1 },
    );

    const tuple = await saverB.getTuple(threadConfig(writtenThread));

    expect(tuple).toBeDefined();
    expect(tuple?.checkpoint.channel_values).toEqual({
      conversation: 'state-written-by-instance-a',
    });
    expect(tuple?.metadata?.step).toBe(0);
  });

  it('实例 A 未写入的 thread，实例 B 读不到（排除共享缓存假通过）', async () => {
    const tuple = await saverB.getTuple(threadConfig(missingThread));

    expect(tuple).toBeUndefined();
  });
});
