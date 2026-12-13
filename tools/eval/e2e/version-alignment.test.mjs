import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { METRIC_SPEC_VERSION } from "./metrics-spec.mjs";

const SERVICE_PATH = new URL(
  "../../../apps/api/src/admin/ai-eval/ai-eval-dataset.service.ts",
  import.meta.url,
);
const METRICS_DOC_PATH = new URL("./METRICS.md", import.meta.url);

/**
 * 版本真源：metrics-spec.mjs（代码）与 METRICS.md（文本）。
 * 服务端常量只是镜像，必须与真源相等。
 */
function assertVersionsAligned({
  serverVersion,
  harnessVersion,
  docVersion,
  servicePath,
  metricsPath,
  docPath,
}) {
  assert.equal(
    docVersion,
    harnessVersion,
    `METRICS.md 标题版本 ${docVersion} != metrics-spec.mjs ${harnessVersion}（${docPath} vs ${metricsPath}）`,
  );
  assert.equal(
    serverVersion,
    harnessVersion,
    `服务端 CURRENT_METRIC_SPEC_VERSION=${serverVersion} != harness METRIC_SPEC_VERSION=${harnessVersion}（${servicePath} vs ${metricsPath}）`,
  );
}

async function readVersions() {
  const [source, doc] = await Promise.all([
    readFile(SERVICE_PATH, "utf8"),
    readFile(METRICS_DOC_PATH, "utf8"),
  ]);
  const server = source.match(
    /export const CURRENT_METRIC_SPEC_VERSION = '([^']+)'/,
  );
  assert.ok(
    server,
    `未在 ${SERVICE_PATH.pathname} 找到 CURRENT_METRIC_SPEC_VERSION`,
  );
  const docVersion = doc.match(/# 评测指标规范（METRIC_SPEC_VERSION = ([^）]+)）/);
  assert.ok(docVersion, `未在 ${METRICS_DOC_PATH.pathname} 标题找到版本号`);
  return {
    serverVersion: server[1],
    harnessVersion: String(METRIC_SPEC_VERSION),
    docVersion: docVersion[1],
    servicePath: SERVICE_PATH.pathname,
    metricsPath: new URL("./metrics-spec.mjs", import.meta.url).pathname,
    docPath: METRICS_DOC_PATH.pathname,
  };
}

test("服务端指标版本与 harness、口径文本一致", async () => {
  assertVersionsAligned(await readVersions());
});

test("版本不一致时失败信息同时指出服务端与 harness 文件", () => {
  assert.throws(
    () =>
      assertVersionsAligned({
        serverVersion: "3",
        harnessVersion: "4",
        docVersion: "4",
        servicePath: "/repo/apps/api/src/admin/ai-eval/ai-eval-dataset.service.ts",
        metricsPath: "/repo/tools/eval/e2e/metrics-spec.mjs",
        docPath: "/repo/tools/eval/e2e/METRICS.md",
      }),
    (error) =>
      /ai-eval-dataset\.service\.ts/.test(error.message) &&
      /metrics-spec\.mjs/.test(error.message) &&
      /3/.test(error.message) &&
      /4/.test(error.message),
  );
});
