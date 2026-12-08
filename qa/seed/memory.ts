/**
 * AI 客户记忆 QA seed。
 *
 * 为一个专用用户造出管理端「客户记忆」页需要的三类数据：
 *   - 记忆：基本信息 / 偏好 / 业务事实，含一条软删除记忆用于「恢复」。
 *   - 摘要：ACTIVE（带覆盖率滞后）/ FAILED（timeout）/ CLEARED 三态。
 *   - 变更历史：ADD / UPDATE / NO-OP / DELETE 四种动作。
 *
 * 前缀统一 `qa_mem_`；`--clean` 只删本前缀的数据。
 *
 * 运行（QA API 起来后）：
 *   DATABASE_URL=... npx tsx qa/seed/memory.ts
 *   DATABASE_URL=... npx tsx qa/seed/memory.ts --clean
 *
 * 不打印任何连接串或凭据。
 */
import { PrismaClient } from "@prisma/client";

/**
 * 解析 QA 库连接：
 *   - `QA_DATABASE_URL` 显式优先（CI 用）。
 *   - 否则用 `DATABASE_URL`，库名必须是 joy_mini_qa；本地默认端口 55432
 *     （qa/.env.qa 里的 5433 在本机是 blog-db，不能直接连）。
 * 任何分支都不打印连接串。
 */
function resolveDatabaseUrl(): string {
  const explicit = process.env.QA_DATABASE_URL;
  const base = explicit ?? process.env.DATABASE_URL;
  if (!base) {
    throw new Error("缺少 DATABASE_URL 或 QA_DATABASE_URL");
  }
  const parsed = new URL(base.replace(/^postgres(ql)?:\/\//, "http://"));
  const dbName = parsed.pathname.replace(/^\//, "");
  if (dbName !== "joy_mini_qa" && process.env.ALLOW_DEV_DB !== "1") {
    throw new Error(`拒绝在非 QA 库执行（当前 db=${dbName}）`);
  }
  if (explicit) return base;

  // 只重写 host:port 段，保留 user:password@ 与查询参数原样；
  // WHATWG URL 不允许把 http 这类特殊 scheme 改成 postgresql，故手工拼接。
  const rest = base.slice(base.indexOf("://") + 3);
  const slash = rest.indexOf("/");
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  const tail = slash === -1 ? "" : rest.slice(slash);
  const at = authority.lastIndexOf("@");
  const creds = at === -1 ? "" : authority.slice(0, at + 1);
  const hostPort = at === -1 ? authority : authority.slice(at + 1);
  const host = hostPort.replace(/:\d+$/, "");
  const port = process.env.QA_DB_PORT ?? "55432";
  return `postgresql://${creds}${host}:${port}${tail}`;
}

const prisma = new PrismaClient({
  datasources: { db: { url: resolveDatabaseUrl() } },
});
const PREFIX = "qa_mem_";

export const QA_MEM_USER_ID = `${PREFIX}ui_user`;
export const QA_MEM_PHONE = "18800001111";
export const QA_MEM_CONVERSATION_ID = `${PREFIX}conv_active`;

const DAY = 24 * 3600_000;
const future = (days = 180) => new Date(Date.now() + days * DAY);
const ago = (days: number) => new Date(Date.now() - days * DAY);

async function clean() {
  // 先删叶子数据，再删用户；模型本身没有强 FK，顺序仍按引用关系保持一致。
  await prisma.aiMemoryEvent.deleteMany({
    where: { userId: { startsWith: PREFIX } },
  });
  await prisma.aiUserMemory.deleteMany({
    where: { userId: { startsWith: PREFIX } },
  });
  await prisma.aiMemorySummary.deleteMany({
    where: { userId: { startsWith: PREFIX } },
  });
  await prisma.chatMessage.deleteMany({
    where: { conversationId: { startsWith: PREFIX } },
  });
  await prisma.chatMember.deleteMany({
    where: { conversationId: { startsWith: PREFIX } },
  });
  await prisma.conversation.deleteMany({
    where: { id: { startsWith: PREFIX } },
  });
  await prisma.user.deleteMany({ where: { id: { startsWith: PREFIX } } });
}

async function seed() {
  await clean();

  await prisma.user.create({
    data: {
      id: QA_MEM_USER_ID,
      nickname: "QA Memory User",
      phone: QA_MEM_PHONE,
      phoneMd5: "qa_mem_phone_md5_000000000000",
      status: 1,
    },
  });

  // 覆盖率滞后依赖 Conversation.lastMsgSeqId（12）与摘要镜像游标（8）之差。
  await prisma.conversation.create({
    data: {
      id: QA_MEM_CONVERSATION_ID,
      type: "SUPPORT",
      name: "QA Memory Conversation",
      status: 1,
      lastMsgSeqId: 12,
    },
  });

  const memories = [
    {
      id: `${PREFIX}memory_language`,
      kind: "preference",
      key: "language",
      value: "zh",
      importance: 0.8,
      version: 1,
      status: "ACTIVE",
      updatedAt: ago(10),
    },
    {
      id: `${PREFIX}memory_address_as`,
      kind: "preference",
      key: "addressAs",
      value: "王先生",
      importance: 0.6,
      version: 2,
      status: "ACTIVE",
      updatedAt: ago(2),
    },
    {
      id: `${PREFIX}memory_city`,
      kind: "fact",
      key: "city",
      value: "上海",
      importance: 0.7,
      version: 3,
      status: "ACTIVE",
      updatedAt: ago(1),
    },
    {
      id: `${PREFIX}memory_nickname`,
      kind: "fact",
      key: "nickname",
      value: "旧昵称",
      importance: 0.4,
      version: 1,
      status: "DELETED",
      updatedAt: ago(1),
    },
  ];
  for (const memory of memories) {
    await prisma.aiUserMemory.create({
      data: {
        ...memory,
        userId: QA_MEM_USER_ID,
        confidence: 0.9,
        expiresAt: future(),
      },
    });
  }

  await prisma.aiMemorySummary.createMany({
    data: [
      {
        id: `${PREFIX}summary_active`,
        userId: QA_MEM_USER_ID,
        threadId: `${PREFIX}thread_active`,
        conversationId: QA_MEM_CONVERSATION_ID,
        summary: "用户咨询订单进度，已提示在订单列表查看物流状态。",
        coveredMessageCount: 8,
        coveredToSeqId: 8,
        tokenCount: 120,
        status: "ACTIVE",
        lastErrorCode: null,
        expiresAt: future(90),
        updatedAt: ago(1),
      },
      {
        id: `${PREFIX}summary_failed`,
        userId: QA_MEM_USER_ID,
        threadId: `${PREFIX}thread_failed`,
        conversationId: null,
        summary: "",
        coveredMessageCount: 0,
        coveredToSeqId: 0,
        tokenCount: 0,
        status: "FAILED",
        lastErrorCode: "timeout",
        expiresAt: future(90),
        updatedAt: ago(1),
      },
      {
        id: `${PREFIX}summary_cleared`,
        userId: QA_MEM_USER_ID,
        threadId: `${PREFIX}thread_cleared`,
        conversationId: null,
        summary: "",
        coveredMessageCount: 0,
        coveredToSeqId: 0,
        tokenCount: 0,
        status: "CLEARED",
        lastErrorCode: null,
        expiresAt: future(90),
        updatedAt: ago(1),
      },
    ],
  });

  await prisma.aiMemoryEvent.createMany({
    data: [
      {
        id: `${PREFIX}event_city_add`,
        userId: QA_MEM_USER_ID,
        kind: "fact",
        key: "city",
        action: "ADD",
        newValue: "北京",
        confidence: 0.8,
        sourceConversationId: QA_MEM_CONVERSATION_ID,
        actor: "system",
        createdAt: ago(3),
      },
      {
        id: `${PREFIX}event_city_update`,
        userId: QA_MEM_USER_ID,
        kind: "fact",
        key: "city",
        action: "UPDATE",
        oldValue: "北京",
        newValue: "上海",
        confidence: 0.9,
        sourceConversationId: QA_MEM_CONVERSATION_ID,
        actor: "system",
        createdAt: ago(2),
      },
      {
        id: `${PREFIX}event_city_noop`,
        userId: QA_MEM_USER_ID,
        kind: "fact",
        key: "city",
        action: "NO-OP",
        confidence: 0.9,
        sourceConversationId: QA_MEM_CONVERSATION_ID,
        actor: "system",
        createdAt: ago(1),
      },
      {
        id: `${PREFIX}event_address_add`,
        userId: QA_MEM_USER_ID,
        kind: "preference",
        key: "addressAs",
        action: "ADD",
        newValue: "小明",
        confidence: 0.9,
        actor: "system",
        createdAt: ago(3),
      },
      {
        id: `${PREFIX}event_address_delete`,
        userId: QA_MEM_USER_ID,
        kind: "preference",
        key: "addressAs",
        action: "DELETE",
        oldValue: "小明",
        confidence: 0.9,
        actor: "system",
        createdAt: ago(1),
      },
    ],
  });

  console.log(
    `seeded user=${QA_MEM_USER_ID} memories=${memories.length} summaries=3 events=5`,
  );
}

async function main() {
  try {
    if (process.argv.includes("--clean")) {
      await clean();
      console.log(`cleaned prefix=${PREFIX}`);
    } else {
      await seed();
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
