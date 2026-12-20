/**
 * 管理员侧操作（仅 dev）：
 * - 关会话、切回 AI 模式（保证每道题一个干净会话）
 * - 券续期 / 建兑换码券、KYC 审批、余额充值（业务动作前置数据）
 * - RAG 忠实度 judge、任务 judge、文档 chunk（判定与证据）
 *
 * 令牌来源按优先级：
 *   1. E2E_ADMIN_TOKEN（CI 显式注入）
 *   2. E2E_ADMIN_TEST_USERNAME / E2E_ADMIN_TEST_CODE（CI 注入测试凭据，
 *      每次运行现调 test-login 换 token，避免长期 access token 过期）
 *   3. POST /v1/auth/admin/test-login（读后端容器 env 的测试凭据）
 *   4. 本地签一个 SUPER_ADMIN JWT（读容器 env 的密钥 + DB 里已存在的
 *      SUPER_ADMIN id）。dev 的测试凭据与 admin_users 行不一致时
 *      只能走这条；密钥/令牌只在内存里，绝不打印、绝不写报告。
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";

import { E2EHttpError, requestJson, withRetry } from "./http.mjs";

export const DEFAULT_BACKEND_CONTAINER = "lucky-backend-dev";
export const DEFAULT_DB_CONTAINER = "lucky-db";
export const DEFAULT_DB_NAME = "joy_mini";

/** HS256 JWT 签名（无第三方依赖；与后端 jsonwebtoken.verify 兼容） */
export function signAdminJwt({
  secret,
  sub,
  role = "SUPER_ADMIN",
  username = "e2e-runner",
  ttlSec = 2 * 60 * 60,
  now = Date.now(),
}) {
  if (!secret) throw new Error("secret 不能为空");
  if (!sub) throw new Error("sub 不能为空");
  const issuedAt = Math.floor(now / 1000);
  const header = Buffer.from(
    JSON.stringify({ alg: "HS256", typ: "JWT" }),
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      sub,
      role,
      type: "admin",
      username,
      iat: issuedAt,
      exp: issuedAt + ttlSec,
    }),
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = crypto
    .createHmac("sha256", secret)
    .update(signingInput)
    .digest("base64url");
  return `${signingInput}.${signature}`;
}

function containerEnv(container, key) {
  try {
    const value = execFileSync("docker", ["exec", container, "printenv", key], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

/** 读容器里**非敏感**的配置值（报告头用，例如 AI_LLM_TYPE）。 */
export function readBackendEnv(key) {
  const container = process.env.E2E_BACKEND_CONTAINER || DEFAULT_BACKEND_CONTAINER;
  return containerEnv(container, key);
}

function superAdminId(dbContainer, dbName) {
  const sql =
    "select admin_id from admin_users " +
    "where role = 'SUPER_ADMIN' and status = 1 and deleted_at is null " +
    "order by created_at asc limit 1";
  const value = execFileSync(
    "docker",
    ["exec", dbContainer, "psql", "-U", "postgres", "-d", dbName, "-tAc", sql],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  ).trim();
  if (!value) {
    throw new Error("找不到可用的 SUPER_ADMIN 账号，无法为 E2E 签发管理员令牌");
  }
  return value;
}

/**
 * 只解码 JWT 载荷里声明的角色，**不验签**（服务端会验）。
 * 解不出载荷时返回 null，调用方按「角色未知」处理。
 */
export function decodeTokenRole(token) {
  const parts = String(token ?? "").split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    );
    return typeof payload?.role === "string" ? payload.role : null;
  } catch {
    return null;
  }
}

const SUPER_ADMIN_ROLE = "SUPER_ADMIN";

/**
 * test-login 换到的普通 ADMIN 没有 `user_management:create_user` /
 * `finance_management:manual_adjust`（[rbac.config.ts] 里刻意不给），
 * 于是 fixture 的 KYC / 充值接口必 403。这里用它判断是否需要继续找
 * 更高权限的令牌：true=超管，false=确定不是，null=解不出角色（按兼容处理）。
 */
function isSuperAdminToken(token) {
  const role = decodeTokenRole(token);
  return role === null ? null : role === SUPER_ADMIN_ROLE;
}

/**
 * 只读查库（核验副作用 / 关联观测数据）。
 *
 * 强制 `default_transaction_read_only = on`，SQL 走 stdin 而不是 shell 拼接；
 * 调用方负责先校验拼进 SQL 的 id。
 */
export function queryDbRows(
  sql,
  {
    dbContainer = process.env.E2E_DB_CONTAINER || DEFAULT_DB_CONTAINER,
    dbName = process.env.E2E_DB_NAME || DEFAULT_DB_NAME,
    exec = execFileSync,
  } = {},
) {
  return exec(
    "docker",
    [
      "exec",
      "-i",
      dbContainer,
      "psql",
      "-U",
      "postgres",
      "-d",
      dbName,
      "-v",
      "ON_ERROR_STOP=1",
      "-tA",
    ],
    {
      input: `SET default_transaction_read_only = on;\n${sql}\n`,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
}

/**
 * 用测试凭据换管理员令牌。凭据只出现在请求体里，不进日志与错误信息。
 * 返回 null 表示这一来源不可用，调用方继续走下一种来源。
 */
async function testLoginToken({
  config,
  username,
  code,
  source,
  fetchImpl,
  logger,
}) {
  try {
    const data = await requestJson({
      config,
      route: "/v1/auth/admin/test-login",
      method: "POST",
      body: { test: username, code },
      fetchImpl,
      timeoutMs: 15_000,
    });
    const token = data?.tokens?.accessToken;
    if (token) return { token, source };
    logger.warn(`${source} test-login 成功但响应里没有 accessToken，改用下一种令牌来源`);
  } catch (error) {
    const reason =
      error instanceof E2EHttpError ? `HTTP ${error.status ?? "?"}` : "网络错误";
    logger.warn(`${source} test-login 不可用（${reason}），改用下一种令牌来源`);
  }
  return null;
}

/**
 * 解析管理员令牌。失败信息只说「哪条路失败」，不带任何密钥/凭据。
 */
export async function resolveAdminToken(config, { logger = console, fetchImpl } = {}) {
  if (process.env.E2E_ADMIN_TOKEN) {
    return { token: process.env.E2E_ADMIN_TOKEN, source: "env" };
  }

  const envUsername = process.env.E2E_ADMIN_TEST_USERNAME?.trim();
  const envCode = process.env.E2E_ADMIN_TEST_CODE?.trim();
  /** 低权限 test-login 令牌先存着：本地签不出 SUPER_ADMIN 时再回退用它。 */
  let lowPrivilege = null;
  const acceptOrStash = (candidate) => {
    const superAdmin = isSuperAdminToken(candidate.token);
    if (superAdmin !== false) return candidate;
    lowPrivilege = candidate;
    logger.warn(
      `${candidate.source} 换到的管理员不是 SUPER_ADMIN，` +
        "fixture 的 KYC/充值接口会 403；继续寻找更高权限令牌",
    );
    return null;
  };
  if (envUsername && envCode) {
    const viaEnv = await testLoginToken({
      config,
      username: envUsername,
      code: envCode,
      source: "env-test-login",
      fetchImpl,
      logger,
    });
    if (viaEnv) {
      const accepted = acceptOrStash(viaEnv);
      if (accepted) return accepted;
    }
  } else if (envUsername || envCode) {
    logger.warn(
      "E2E_ADMIN_TEST_USERNAME / E2E_ADMIN_TEST_CODE 只配置了一个，忽略这一来源",
    );
  }

  const backend =
    process.env.E2E_BACKEND_CONTAINER || DEFAULT_BACKEND_CONTAINER;
  const dbContainer = process.env.E2E_DB_CONTAINER || DEFAULT_DB_CONTAINER;
  const dbName = process.env.E2E_DB_NAME || DEFAULT_DB_NAME;

  const username = containerEnv(backend, "ADMIN_TEST_USERNAME");
  const code = containerEnv(backend, "ADMIN_TEST_CODE");
  if (username && code) {
    const viaContainer = await testLoginToken({
      config,
      username,
      code,
      source: "container-test-login",
      fetchImpl,
      logger,
    });
    if (viaContainer) {
      const accepted = acceptOrStash(viaContainer);
      if (accepted) return accepted;
    }
  } else {
    logger.warn("后端容器未配置 ADMIN_TEST_USERNAME/ADMIN_TEST_CODE，改用本地签发");
  }

  try {
    const secret =
      containerEnv(backend, "ADMIN_JWT_SECRET") ||
      containerEnv(backend, "JWT_SECRET");
    if (!secret) {
      throw new Error(
        "无法从后端容器读取 ADMIN_JWT_SECRET/JWT_SECRET；" +
          "请设置 E2E_ADMIN_TOKEN 或确认容器名（E2E_BACKEND_CONTAINER）",
      );
    }
    const sub = superAdminId(dbContainer, dbName);
    return {
      token: signAdminJwt({ secret, sub }),
      source: "signed-super-admin",
    };
  } catch (error) {
    // 签不出超管（无容器访问 / 无密钥）时，回退到前面换到的普通管理员令牌：
    // 知识题与读类仍能跑，只有 fixture 的 KYC/充值会跳过。
    if (lowPrivilege) {
      logger.warn(
        `本地签发 SUPER_ADMIN 失败（${error?.message ?? error}），` +
          `回退到 ${lowPrivilege.source} 令牌（fixture 写接口可能 403）`,
      );
      return lowPrivilege;
    }
    throw error;
  }
}

/**
 * 管理员 API 客户端；令牌懒加载，只暴露业务方法。
 *
 * `throttle` / `stats` 与客户端 HTTP 共用同一个实例：后端的全局限流是
 * 「60 次/分/IP」，client、admin、judge 三类请求一起算，否则各自
 * 节流仍会撞到上限。
 */
export function createAdminApi(
  config,
  { logger = console, fetchImpl, throttle = null, stats = null } = {},
) {
  let tokenPromise = null;
  let cachedDocs = null;

  const token = () => {
    tokenPromise ??= resolveAdminToken(config, { logger, fetchImpl });
    return tokenPromise;
  };

  async function request(route, options = {}) {
    const { token: adminToken } = await token();
    return withRetry(
      async () => {
        if (throttle) {
          await throttle.acquire();
          if (stats) stats.requests += 1;
        }
        try {
          return await requestJson({
            config,
            route,
            token: adminToken,
            fetchImpl,
            timeoutMs: 90_000,
            ...options,
          });
        } catch (error) {
          if (error?.status === 429 && stats) stats.throttled += 1;
          throw error;
        }
      },
      {
        attempts: 3,
        onRetry: () => {
          if (stats) stats.retries += 1;
        },
      },
    );
  }

  return {
    request,
    async whoami() {
      return (await token()).source;
    },

    /** 配置中心当前生效值（含来源/版本）；group 缺省读全部，默认只读 switches。 */
    getAiConfig(group = "switches") {
      const query = group ? `?group=${encodeURIComponent(group)}` : "";
      return request(`/v1/admin/ai-config${query}`);
    },

    // ── 会话控制 ──────────────────────────────────────────────
    closeConversation(conversationId, reason = "e2e: rotate conversation") {
      return request(
        `/v1/admin/chat/conversations/${encodeURIComponent(conversationId)}/close`,
        { method: "PATCH", body: { reason } },
      );
    },

    /** 会话被人工认领时，把处理者切回 AI（否则 AI 会静默不回） */
    setAiMode(conversationId) {
      return request(
        `/v1/admin/chat/conversations/${encodeURIComponent(conversationId)}/handler`,
        { method: "PATCH", body: { mode: "ai" } },
      );
    },

    // ── 券 ────────────────────────────────────────────────────
    listCoupons({ page = 1, pageSize = 100, keyword } = {}) {
      const query = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (keyword) query.set("keyword", keyword);
      return request(`/v1/admin/coupons/list?${query.toString()}`);
    },

    updateCoupon(couponId, patch) {
      return request(`/v1/admin/coupons/${encodeURIComponent(couponId)}`, {
        method: "PATCH",
        body: patch,
      });
    },

    createCoupon(dto) {
      return request("/v1/admin/coupons/create", {
        method: "POST",
        body: dto,
      });
    },

    // ── KYC / 余额 ────────────────────────────────────────────
    createKyc({ userId, realName, idNumber, idType = 1, remark }) {
      return request("/v1/admin/kyc/create", {
        method: "POST",
        body: { userId, realName, idNumber, idType, remark },
      });
    },

    adjustBalance({ userId, actionType, balanceType, amount, remark }) {
      return request("/v1/admin/finance/adjust", {
        method: "POST",
        body: { userId, actionType, balanceType, amount, remark },
      });
    },

    // ── 判定 / 证据 ───────────────────────────────────────────
    /**
     * 判官端点：sources 与 expectedDocIds/citedDocIds 二选一。
     * v2 起来源挑选在服务端完成，harness 只传原始字段。
     */
    judgeFaithfulness({
      question,
      answer,
      sources,
      expectedDocIds,
      citedDocIds,
      citedChunkIds,
      expectedAnswer,
      requiredFacts,
      judgeSpecVersion,
    }) {
      const body = { question, answer };
      if (typeof judgeSpecVersion === "string" && judgeSpecVersion) {
        body.judgeSpecVersion = judgeSpecVersion;
      }
      if (typeof expectedAnswer === "string" && expectedAnswer.trim().length > 0) {
        body.expectedAnswer = expectedAnswer;
      }
      if (Array.isArray(requiredFacts) && requiredFacts.length > 0) {
        body.requiredFacts = requiredFacts;
      }
      if (Array.isArray(sources) && sources.length > 0) body.sources = sources;
      if (Array.isArray(expectedDocIds) && expectedDocIds.length > 0) {
        body.expectedDocIds = expectedDocIds;
      }
      if (Array.isArray(citedDocIds) && citedDocIds.length > 0) {
        body.citedDocIds = citedDocIds;
      }
      if (Array.isArray(citedChunkIds) && citedChunkIds.length > 0) {
        body.citedChunkIds = citedChunkIds;
      }
      return request("/v1/admin/rag/documents/judge", {
        method: "POST",
        body,
      });
    },

    judgeTask({ question, answer, expectTask, pendingConfirm = null }) {
      return request("/v1/admin/ai-eval/judge", {
        method: "POST",
        body: { question, answer, expectTask, pendingConfirm },
      });
    },

    /** 评测用户模拟器：按 action/goal/facts/history 生成下一句用户发言或停止。 */
    simulateUserTurn({ action, goal, facts = {}, history = [] }) {
      return request("/v1/admin/ai-eval/user-simulator/next", {
        method: "POST",
        body: { action, goal, facts, history },
      });
    },

    // ── 评测运行记录（评测闭环 · EXTERNAL）──────────────────────
    /** 创建一次外部运行，返回 AiEvalRun（含 id）。 */
    createExternalEvalRun(payload) {
      return request("/v1/admin/ai-eval/runs/external", {
        method: "POST",
        body: payload,
      });
    },

    // ── 数据集 / 变量映射版本（I2：运行钉版本）──────────────────
    listEvalDatasets() {
      return request("/v1/admin/ai-eval/datasets");
    },

    getActiveEvalDatasetVersion(datasetId) {
      return request(
        `/v1/admin/ai-eval/config/datasets/${encodeURIComponent(datasetId)}/versions/active`,
      );
    },

    publishEvalDatasetVersion(datasetId) {
      return request(
        `/v1/admin/ai-eval/config/datasets/${encodeURIComponent(datasetId)}/versions/publish`,
        { method: "POST", body: {} },
      );
    },

    listEvalVariableMappings() {
      return request("/v1/admin/ai-eval/config/variable-mappings");
    },

    listEvalVariableMappingVersions(mappingId) {
      return request(
        `/v1/admin/ai-eval/config/variable-mappings/${encodeURIComponent(mappingId)}/versions`,
      );
    },

    activateEvalVariableMappingVersion(mappingId, versionId) {
      return request(
        `/v1/admin/ai-eval/config/variable-mappings/${encodeURIComponent(mappingId)}/versions/${encodeURIComponent(versionId)}/activate`,
        { method: "POST", body: {} },
      );
    },

    /** 写入结果并收尾；结果只能写一次。 */
    ingestExternalEvalResults(runId, payload) {
      return request(
        `/v1/admin/ai-eval/runs/${encodeURIComponent(runId)}/external-results`,
        { method: "POST", body: payload },
      );
    },

    /** 读回运行记录（含库内 summary / baselineRunId / isBaseline）。 */
    getEvalRun(runId) {
      return request(
        `/v1/admin/ai-eval/runs/${encodeURIComponent(runId)}`,
      );
    },

    /** 登记基线：服务端校验完成状态、判官失败率、版本与指标版本。 */
    promoteEvalRun(runId) {
      return request(
        `/v1/admin/ai-eval/runs/${encodeURIComponent(runId)}/promote`,
        { method: "POST" },
      );
    },

    /** 收尾为 FAILED（结果写入失败时尽力标脏，避免留一条永久 RUNNING）。 */
    failExternalEvalRun(runId, error) {
      return request(
        `/v1/admin/ai-eval/runs/${encodeURIComponent(runId)}/external-results`,
        {
          method: "POST",
          body: { cases: [], status: "FAILED", error: String(error).slice(0, 300) },
        },
      );
    },

    /**
     * 当前正在服务语料的指纹（只含 activeVersion 的活跃 chunk；
     * 上传未激活的版本单列 pendingActivation，不进指纹）。
     */
    getCorpusFingerprint() {
      return request("/v1/admin/rag/documents/meta/corpus-fingerprint");
    },

    /** 全量文档列表（27 份，一次拉完做 docId → UUID 映射） */
    async listDocuments() {
      if (cachedDocs) return cachedDocs;
      const data = await request(
        "/v1/admin/rag/documents?page=1&pageSize=100",
      );
      cachedDocs = Array.isArray(data?.list) ? data.list : [];
      return cachedDocs;
    },

    async documentUuid(docId) {
      const docs = await this.listDocuments();
      const match = docs.find((doc) => doc.docId === docId);
      return match?.id ?? null;
    },

    getDocChunks(documentUuid) {
      return request(
        `/v1/admin/rag/documents/${encodeURIComponent(documentUuid)}/chunks`,
      );
    },

    /** 只读：文档正文版本快照（含 knowledgeDocumentVersion.id 与 version） */
    getDocVersions(documentUuid) {
      return request(
        `/v1/admin/rag/documents/${encodeURIComponent(documentUuid)}/versions?pageSize=100`,
      );
    },

    /** 按 docId 直接取 chunk 文本（找不到返回空数组） */
    async getChunksByDocId(docId) {
      const uuid = await this.documentUuid(docId);
      if (!uuid) return [];
      const chunks = await this.getDocChunks(uuid);
      return Array.isArray(chunks) ? chunks : [];
    },

    /** 按 docId 直接取正文版本快照列表（只读；找不到返回空数组） */
    async getDocVersionsByDocId(docId) {
      const uuid = await this.documentUuid(docId);
      if (!uuid) return [];
      const data = await this.getDocVersions(uuid);
      return Array.isArray(data?.list) ? data.list : [];
    },

    /** 查询指定文档版本的结构化事实集状态与失败原因 */
    getVersionFacts(documentUuid, version) {
      return request(
        `/v1/admin/rag/documents/${encodeURIComponent(documentUuid)}/versions/${encodeURIComponent(version)}/facts`,
      );
    },

    /** 触发指定文档版本的事实抽取回填（幂等；长耗时放宽容错超时） */
    extractVersionFacts(documentUuid, version) {
      return request(
        `/v1/admin/rag/documents/${encodeURIComponent(documentUuid)}/versions/${encodeURIComponent(version)}/facts/extract`,
        { method: "POST", timeoutMs: 300_000 },
      );
    },
  };
}
