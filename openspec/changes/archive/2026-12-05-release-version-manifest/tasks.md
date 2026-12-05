# Tasks

## 1. 版本读取与摘要计算

- [x] 1.1 新增 `resolveReleaseEnv()`（`APP_ENV > NODE_ENV > unknown`），只从服务端进程环境读取；单测覆盖三段回退与 `unknown`。 [Req: 发布必须绑定完整版本清单]
- [x] 1.2 新增 `computePromptVersion()`：按「DB `status='active'` override + 代码默认 prompt」构造服务中集合并排序后 sha256；DB 无 active 行时用 `name:code` 标记；服务集合为空或查询失败返回错误而非空摘要；单测覆盖稳定排序、名称变化、代码默认、零条。 [Req: 发布必须绑定完整版本清单]
- [x] 1.3 新增 `computeIndexVersion(fingerprint)`：对 `CorpusFingerprintService.getCurrent().docs` 取 `docId|locale|activeVersion` 排序后 sha256，与 `kbVer` 共用一次查询；单测覆盖新增/撤回文档与版本切换。 [Req: 发布必须绑定完整版本清单]
- [x] 1.4 单测覆盖 `codeSha` 取值口径：`APP_VERSION > GIT_SHA > unknown`，`unknown` 标记为缺失。 [Req: 发布必须绑定完整版本清单]

## 2. 数据模型与清单生成

- [x] 2.1 新增 Prisma 模型 `AiReleaseManifest`（唯一键 `(env, codeSha)`，字段见 design D1），生成只建表、无数据回填的迁移；`yarn workspace @lucky/api prisma generate` 后 `tsc --noEmit` 通过。 [Req: 发布必须绑定完整版本清单]
- [x] 2.2 新增 `ReleaseManifestService.ensureFromRun(runId)`：读取四元组，同值 upsert 为 no-op、值变化时更新当前行并 `revision + 1`、旧值追加 `history`；单测覆盖 V5/V6/V7 与读取失败落 `INCOMPLETE`。 [Req: 发布必须绑定完整版本清单]
- [x] 2.3 在 `ingestExternalResults()` 事务提交后调用 `ensureFromRun()`；生成失败只记 `logger.error`，不阻塞 ingestion、不写默认值；service 单测覆盖调用时机与失败不抛。 [Req: 发布必须绑定完整版本清单]
- [x] 2.4 并发 upsert 测试：两个请求同时写同一 `(env, codeSha)` 收敛为一行、无 500；单测用 mock 覆盖 P2002 读回分支。 [Req: 发布必须绑定完整版本清单]
- [x] 2.5 `env=unknown` 时不写 `COMPLETE` 清单，落 `INCOMPLETE` 并记录缺失项；单测覆盖。 [Req: 发布必须绑定完整版本清单]

## 3. 发布证据校验扩展

- [x] 3.1 扩展 `RunEvidence` 接口，新增 `releaseManifest` 字段（清单对象或缺失状态），保持既有字段不变；`run-evidence.util.spec.ts` 快照更新。 [Req: 发布证据必须可核验]
- [x] 3.2 在 `evaluateRunEvidence()` 新增 `releaseManifest` 检查：存在且 `COMPLETE`、`codeSha` 三方一致（清单 = 运行 = 当前服务端）、`kbVer` 三方一致（清单 = 当前指纹 = 运行指纹）、`promptVer` / `indexVer` 与当前值一致；不一致时 message 同时列出两侧取值。 [Req: 发布证据必须可核验]
- [x] 3.3 版本读取失败（异常、超时、结构不符、`unknown`）→ 检查失败并附原因，MUST NOT 跳过或填默认值；单测覆盖 V1/V2/V3/V4。 [Req: 发布证据必须可核验]
- [x] 3.4 `ai-eval-dataset.service.ts` 的 `getRunEvidence()` 注入 `ReleaseManifestService` 与版本读取，组装检查入参；证据端点 e2e 断言响应含 `releaseManifest` 且 `ok` 语义不变。 [Req: 发布证据必须可核验]
- [x] 3.5 保持 `evidence.ok === checks.every(ok)`，部署 workflow 无需改动；用一次本地响应核对 `checks[].id/message` 结构可被现有 node 脚本消费。 [Req: 发布证据必须可核验]

## 4. 回滚与缺失标记

- [x] 4.1 证据读取发现 `(env, codeSha)` 无清单且调用者角色为 `ADMIN / SUPER_ADMIN` 时，幂等 upsert `status=MISSING` 行并记录 `sourceRunId`；VIEWER 不写；service 单测覆盖 V8。 [Req: 发布必须绑定完整版本清单]
- [x] 4.2 `MISSING` 行不被后续读取升级为完整清单，只有新的外部运行生成 `COMPLETE` 清单；单测覆盖「先 MISSING 后运行 → 同键更新为 COMPLETE」。 [Req: 发布必须绑定完整版本清单]
- [x] 4.3 advisory / enforce 两种模式的证据输出核对：advisory 失败仅告警、enforce 由既有 workflow 阻断；用 V8/V9 矩阵记录实际输出。 [Req: 发布证据必须可核验]

## 5. 集成验收

- [x] 5.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty`、`yarn workspace @lucky/api lint` 全绿。 [Req: 发布证据必须可核验]
- [x] 5.2 运行受影响单测：`run-evidence.util.spec.ts`、`ai-eval-dataset.service.spec.ts`、新增 manifest service / 摘要工具 spec；全部通过并记录用例数。 [Req: 发布证据必须可核验]
- [x] 5.3 按 design「Verification Matrix」逐项执行 V1–V10，记录每项的注入方式与可观察结果；V11 需一次真实外部运行，作为实施后人工验收项单列。 [Req: 发布必须绑定完整版本清单]
- [x] 5.4 在 advisory 下观察一次真实部署：`releaseManifest` PASS、发布记录 `COMPLETE` 覆盖率 100%；不切换 enforce，enforce 灰度作为独立运维动作。 [Req: 发布证据必须可核验]
- [x] 5.5 运行 `openspec validate "release-version-manifest" --strict` 与 `openspec status --change "release-version-manifest"`，确认全部 artifact 为 done。 [Req: 发布证据必须可核验]

## 验证记录（2026-12-05，本地单测）

| 矩阵项 | 注入方式 | 可观察结果 | 覆盖位置 |
|---|---|---|---|
| V1 | 清单落 `INCOMPLETE`，缺 `promptVer` / `indexVer` | `releaseManifest` FAIL，message 列出缺失项 | `run-evidence.util.spec.ts` |
| V2 | 清单 `kbVer` 与当前指纹不同 | FAIL，message 含 `manifest=… current=…` | `run-evidence.util.spec.ts` |
| V3 | 版本读取抛错（`release.error`） | FAIL，message 含「读取失败」及原因 | `run-evidence.util.spec.ts` |
| V4 | 运行后 `promptVer` 漂移 | FAIL，`promptVer` 不一致 | `run-evidence.util.spec.ts` |
| V5 | 四元组齐全且一致 | PASS，响应返回完整清单 | `run-evidence.util.spec.ts`、`ai-eval-dataset.service.spec.ts` |
| V6 | 同值重复 ingest | 单行、`revision` 不变、无 update 调用 | `release-manifest.service.spec.ts` |
| V7 | 改 prompt 后新运行 ingest | 单行、`revision + 1`、`history` 含旧值 | `release-manifest.service.spec.ts` |
| V8 | 无清单 + ADMIN 读证据 | 写 `MISSING` 行并返回缺失项；VIEWER 不写 | `ai-eval-dataset.service.spec.ts` → `markMissing` |
| V9 | 用新证据响应（`ok=false`，`releaseManifest` FAIL）本地复跑 workflow 原判定脚本 | advisory：warning + exit 0；enforce：error + exit 1 | 2026-12-05 本地复现（非真实部署） |
| V10 | 同一 `(env, codeSha)` 并发写 | P2002 收敛读回同一行，无 500 | `release-manifest.service.spec.ts` |
| V11 | 真实外部运行 + 正常部署 | 2026-12-05 生产：run `cmxaarptl001gnr1k7t7508w7`（244 条）→ 清单 `production/47d7eb31/COMPLETE`（revision 1）；advisory 部署 run `47513864168`，`evidence.ok=true`、`[PASS] releaseManifest: ok` | 见 5.4 || V12 | DB 全部 inactive（生产现状） | 模拟 7 个 prompt 全 `inactive` | `promptVer` 由 `name:code` 摘要生成，清单为 `COMPLETE`，缺失项不含 `promptVer` | `release-manifest.service.spec.ts` |

## 5.4 验收记录（2026-12-05，生产）

- 全量外部运行：`cmxaarptl001gnr1k7t7508w7`，服务端 `codeVersion=47d7eb31`，244 条用例（236 正常 / 2 跳过 / 8 异常），ingestion 后生成清单。
- 清单：`env=production`、`codeSha=47d7eb31cbbf0cd8d5423460d8eedf04f9f0ead3`、`status=COMPLETE`、`revision=1`；`kbVer/promptVer/indexVer` 均非空；该 codeSha 无 `INCOMPLETE` / `MISSING` 行，COMPLETE 覆盖率 100%。
- advisory 部署：workflow_dispatch run `47513864168`，输入 `eval_run_id=cmxaarptl001gnr1k7t7508w7`、`eval_gate_mode=advisory`；日志 `evidence.ok=true`、`[PASS] releaseManifest: ok`、`发布证据通过。`
- 未切换 enforce；enforce 灰度仍为独立运维动作。

## Workflow follow-up

- 实施与验收通过后，运行 `openspec archive "release-version-manifest"`，把 delta 同步进 `openspec/specs/admin-ai/kb-regression/spec.md`。
- `EVAL_GATE_MODE` 从 advisory 切到 enforce 属于运维动作，需单独批准，不在本 change 的代码范围内。
