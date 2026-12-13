import { Prisma } from '@prisma/client';

/**
 * LangGraph PostgresSaver 维护的检查点表。
 *
 * 升级 `@langchain/langgraph-checkpoint-postgres` 时必须回来核对；
 * 孤儿 SQL 与清理测试都依赖这里的表名。
 */
export const CHECKPOINT_TABLES = [
  'checkpoints',
  'checkpoint_blobs',
  'checkpoint_writes',
] as const;

/** 过期会话每批取数上限。 */
export const IDLE_BATCH_SIZE = 200;
/** 单次运行最多处理的批数，避免一次任务跑太久。 */
export const IDLE_MAX_BATCHES = 10;

/** 孤儿 thread 每批删除上限。 */
export const ORPHAN_BATCH_SIZE = 500;
/** 单次运行最多处理的孤儿批数；剩余积压留给下一次。 */
export const ORPHAN_MAX_BATCHES = 20;

export const DEFAULT_RETENTION_DAYS = 90;
export const MIN_RETENTION_DAYS = 7;
export const MAX_RETENTION_DAYS = 365;

export const CHECKPOINT_RETENTION_LOCK_KEY = 'cron:ai_checkpoint_retention';
export const CHECKPOINT_RETENTION_LOCK_TTL_MS = 30 * 60 * 1000;
export const CHECKPOINT_RETENTION_CRON = '30 3 * * *';

/**
 * 孤儿定义：thread 出现在任一检查点表，但没有任何会话引用它。
 * `Conversation` 没有 @@map，表名即模型名；thread 列映射为 `thread_id`。
 */
const ORPHAN_THREADS_FROM_SQL = Prisma.sql`
  FROM (
    SELECT thread_id FROM "checkpoints"
    UNION
    SELECT thread_id FROM "checkpoint_blobs"
    UNION
    SELECT thread_id FROM "checkpoint_writes"
  ) t
  WHERE NOT EXISTS (
    SELECT 1 FROM "Conversation" c WHERE c.thread_id = t.thread_id
  )
`;

export const ORPHAN_THREAD_COUNT_SQL = Prisma.sql`
  SELECT COUNT(*)::int AS count
  ${ORPHAN_THREADS_FROM_SQL}
`;

export function orphanThreadBatchSql(limit: number) {
  return Prisma.sql`
    SELECT t.thread_id AS "threadId"
    ${ORPHAN_THREADS_FROM_SQL}
    LIMIT ${limit}
  `;
}
