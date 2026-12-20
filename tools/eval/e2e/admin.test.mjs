import assert from "node:assert/strict";
import test from "node:test";

import { createAdminApi, decodeTokenRole, resolveAdminToken } from "./admin.mjs";

const ENV_KEYS = [
  "E2E_ADMIN_TOKEN",
  "E2E_ADMIN_TEST_USERNAME",
  "E2E_ADMIN_TEST_CODE",
  "E2E_BACKEND_CONTAINER",
];

function withEnv(values, run) {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, values);
  return Promise.resolve()
    .then(run)
    .finally(() => {
      for (const key of ENV_KEYS) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    });
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(payload),
  };
}

const config = { apiBaseUrl: "https://qa.example.com/api" };

const quietLogger = { warn: () => {}, log: () => {}, error: () => {} };

test("resolveAdminToken：E2E_ADMIN_TOKEN 优先，不发请求", async () => {
  await withEnv({ E2E_ADMIN_TOKEN: "preset-token" }, async () => {
    let called = false;
    const result = await resolveAdminToken(config, {
      logger: quietLogger,
      fetchImpl: async () => {
        called = true;
        throw new Error("should not fetch");
      },
    });
    assert.deepEqual(result, { token: "preset-token", source: "env" });
    assert.equal(called, false);
  });
});

test("resolveAdminToken：环境变量测试凭据换 token，凭据不进日志", async () => {
  const warnings = [];
  const calls = [];
  await withEnv(
    {
      E2E_ADMIN_TEST_USERNAME: "e2e-runner",
      E2E_ADMIN_TEST_CODE: "test-code-123",
    },
    async () => {
      const result = await resolveAdminToken(config, {
        logger: { warn: (message) => warnings.push(String(message)) },
        fetchImpl: async (url, options) => {
          calls.push({ url, options });
          return jsonResponse({
            code: 10000,
            data: { tokens: { accessToken: "fresh-token" } },
          });
        },
      });
      assert.deepEqual(result, {
        token: "fresh-token",
        source: "env-test-login",
      });
    },
  );

  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/v1\/auth\/admin\/test-login$/);
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    test: "e2e-runner",
    code: "test-code-123",
  });
  assert.ok(
    warnings.every((message) => !message.includes("test-code-123")),
    "日志里不能出现测试码",
  );
});

test("resolveAdminToken：test-login 失败时继续下一种来源", async () => {
  const warnings = [];
  await withEnv(
    {
      E2E_ADMIN_TEST_USERNAME: "e2e-runner",
      E2E_ADMIN_TEST_CODE: "test-code-123",
      E2E_BACKEND_CONTAINER: "__missing_container__",
    },
    async () => {
      await assert.rejects(
        () =>
          resolveAdminToken(config, {
            logger: { warn: (message) => warnings.push(String(message)) },
            fetchImpl: async () =>
              jsonResponse({ code: 401, message: "invalid credentials" }, 401),
          }),
        /无法从后端容器读取/,
      );
    },
  );
  assert.ok(warnings.some((message) => message.includes("HTTP 401")));
  assert.ok(
    warnings.every((message) => !message.includes("test-code-123")),
    "日志里不能出现测试码",
  );
});

test("createAdminApi.simulateUserTurn：调用用户模拟端点并透传输入", async () => {
  await withEnv({ E2E_ADMIN_TOKEN: "preset-token" }, async () => {
    const calls = [];
    const admin = createAdminApi(config, {
      logger: quietLogger,
      fetchImpl: async (url, options) => {
        calls.push({ url, options });
        return jsonResponse({
          code: 10000,
          data: {
            reply: "Cebu City",
            stop: false,
            vendor: "deepseek",
            model: "deepseek-chat",
            promptVersion: "user-sim-v1",
          },
        });
      },
    });
    const input = {
      action: "create_address",
      goal: "在账户里新增一个宿务的收货地址",
      facts: { contactName: "Maria Santos" },
      history: [{ role: "user", content: "帮我新增一个宿务的收货地址" }],
    };
    const result = await admin.simulateUserTurn(input);
    assert.equal(result.reply, "Cebu City");
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/v1\/admin\/ai-eval\/user-simulator\/next$/);
    assert.equal(calls[0].options.method, "POST");
    assert.deepEqual(JSON.parse(calls[0].options.body), input);
  });
});

test("createAdminApi.extractVersionFacts / getVersionFacts：路径与方法", async () => {
  await withEnv({ E2E_ADMIN_TOKEN: "preset-token" }, async () => {
    const calls = [];
    const admin = createAdminApi(config, {
      logger: quietLogger,
      fetchImpl: async (url, options) => {
        calls.push({ url, options });
        return jsonResponse({
          code: 10000,
          data: {
            status: "ready",
            factSetId: "fs-1",
            reused: false,
            factCount: 2,
          },
        });
      },
    });

    const extracted = await admin.extractVersionFacts("doc uuid", 2);
    assert.equal(extracted.status, "ready");
    assert.match(
      calls[0].url,
      /\/v1\/admin\/rag\/documents\/doc%20uuid\/versions\/2\/facts\/extract$/,
    );
    assert.equal(calls[0].options.method, "POST");

    const facts = await admin.getVersionFacts("doc-uuid", 3);
    assert.equal(facts.factCount, 2);
    assert.match(
      calls[1].url,
      /\/v1\/admin\/rag\/documents\/doc-uuid\/versions\/3\/facts$/,
    );
    assert.equal(calls[1].options.method, "GET");
  });
});

test("decodeTokenRole：解出 JWT 声明的角色，非法令牌返回 null", () => {
  const makeToken = (payload) =>
    [
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
        "base64url",
      ),
      Buffer.from(JSON.stringify(payload)).toString("base64url"),
      "signature",
    ].join(".");

  assert.equal(decodeTokenRole(makeToken({ role: "SUPER_ADMIN" })), "SUPER_ADMIN");
  assert.equal(decodeTokenRole(makeToken({ role: "ADMIN" })), "ADMIN");
  assert.equal(decodeTokenRole("not-a-jwt"), null);
  assert.equal(decodeTokenRole("a.b"), null);
});
