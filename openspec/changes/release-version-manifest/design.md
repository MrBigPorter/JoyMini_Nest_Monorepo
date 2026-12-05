# Design

## Context

- 发布证据由 `apps/api/src/admin/ai-eval/run-evidence.util.ts` 计算，证据端点为 `GET /v1/admin/ai-eval/runs/:id/evidence`（[ai-eval.controller.ts:234](../../../apps/api/src/admin/ai-eval/ai-eval.controller.ts)）。
- 部署 workflow 的 `eval-evidence` job 只读取 `evidence.ok` 并逐条打印 `checks`，advisory / enforce 由 `EVAL_GATE_MODE` 决定；workflow 不复制规则。
- `ai_eval_runs` 已有 `codeVersion`、`knowledgeFingerprint`、`judgeSpecVersion`、`metricSpecVersion`，但没有 `kbVer / promptVer / indexVer`，也没有按「环境 + codeSha」聚合的发布记录表。
- 版本来源均为已有只读查询：
  - `codeSha`：`resolveEvalCodeVersion()`（`APP_VERSION > GIT_SHA > unknown`，与 `/health` 同口径）
  - `kbVer`：`CorpusFingerprintService.getCurrent()` 的 `fingerprint`
  - `indexVer`：同一份语料视图里「正在服务」文档的 `docId|locale|activeVersion` 集合摘要
  - `promptVer`：`KnowledgePrompt.status='active'` 的 `name:activeVersion` 集合摘要
- 外部 harness 结果经 `ingestExternalResults()` 写入并在事务内把运行置为 `COMPLETED`，这是发布发生前唯一必然经过的服务端写路径。

## Goals / Non-Goals

**Goals:**

- 四元组在服务端生成并持久化为发布记录，以「环境 + codeSha」唯一。
- 发布证据携带并校验版本清单，缺失 / 读取失败 / 不一致一律给出可读原因。
- 端到端可验证：3 类注入故障全部被拦，正常发布清单覆盖率 100%。

**Non-Goals:**

- 不切换 `EVAL_GATE_MODE` 默认值（仍为 advisory），不做 enforce 灰度操作。
- 不新增部署记录或回滚记录表；不追踪「待发布 commit」与证据运行之间的版本关系（既有 `codeVersion` 语义不变）。
- 不改管理端展示页，不做跨环境清单对比。
- 不引入时效类真值登记（另议）。

## Decisions

### D1 清单载体：新增 `AiReleaseManifest` 表，唯一键 `(env, codeSha)`

清单是发布级事实，不是运行级事实：同一 codeSha 可能有多条运行，但只能有一份当前清单。复用 `ai_eval_runs` 加列无法满足唯一键，只在证据响应里返回则无法满足持久化与幂等。

表结构（**schema 变更，实施前单列审批**）：

```prisma
model AiReleaseManifest {
  id          String   @id @default(cuid()) @db.VarChar(32)
  env         String   @db.VarChar(16)
  codeSha     String   @map("code_sha") @db.VarChar(64)
  /// COMPLETE | INCOMPLETE | MISSING
  status      String   @default("COMPLETE") @db.VarChar(16)
  kbVer       String?  @map("kb_ver") @db.VarChar(64)
  promptVer   String?  @map("prompt_ver") @db.VarChar(64)
  indexVer    String?  @map("index_ver") @db.VarChar(64)
  sourceRunId String?  @map("source_run_id") @db.VarChar(32)
  /// 缺失 / 读取失败的项与原因
  missing     Json?
  /// 版本变化时的前一版快照，保留漂移审计
  history     Json?
  revision    Int      @default(1)
  createdAt   DateTime @default(now()) @map("created_at")
  updatedAt   DateTime @updatedAt @map("updated_at")

  @@unique([env, codeSha])
  @@map("ai_release_manifests")
}
```

替代方案：a) 只返回不落表 → 幂等、回滚标记、发布记录都无从谈起；b) 在 `ai_eval_runs` 上加 JSON 列 → 运行与发布不是一一对应，重复运行会并存多份，违反唯一键语义。均不采用。

### D2 生成时机：`ingestExternalResults()` 完成后 upsert，证据端点只读

- 外部 harness 结果落库、运行置 `COMPLETED`（或 `FAILED`）后，服务端读取四元组并 upsert `(env, codeSha)`。
- 生成失败（查询抛错 / 超时 / 结构不符）不阻塞 ingestion，但必须 `logger.error` 留痕；缺失的清单会在证据阶段按失败处理，不会被静默补值。
- 证据端点不生成清单，只读取并校验。理由：GET 不做写入；生成有明确的服务端写路径。
- 内部 LIVE / STORED 运行不生成清单：它们不是发布证据来源（证据要求 `mode=EXTERNAL`），避免本地运行污染发布记录。

替代方案：由部署 workflow 调 POST 生成。被否：本 MVP 边界是不改 workflow，且 workflow 现有调用已能通过 `evidence.ok` 消费结果。

### D3 四元组口径

| 项 | 来源 | 口径 |
|---|---|---|
| `codeSha` | `resolveEvalCodeVersion()` | 与 `/health` 完全一致；`unknown` 视为缺失 |
| `kbVer` | `CorpusFingerprintService.getCurrent().fingerprint` | 只覆盖 `activeVersion` 正在服务的内容，既有算法不变 |
| `indexVer` | 同一份语料视图 | `sha256(sorted(docId|locale|activeVersion))`；只含正在服务的文档 |
| `promptVer` | `knowledge_prompts` + 代码 prompt 登记表 | `sha256(sorted(name:activeVersion))`；DB `status='active'` 的域用版本号，没有 override 的域用 `name:code`；服务集合为空才视为读取失败 |

`indexVer` 与 `kbVer` 共用一次语料查询，不引入第二事实源；`promptVer` 新增一个只读查询。三项摘要均为 64 位 hex，与既有指纹字段长度一致。

> 2026-12-05 生产验收修正：生产库 7 个 prompt 全部 `inactive`，运行时由代码 TS 默认 prompt 兜底。原口径「只取 `status='active'`，零条视为读取失败」会让生产上的 manifest 永远 `INCOMPLETE`，与「生效提示词」的实际语义不符。改为覆盖「DB override + 代码默认」两部分；代码默认内容的变更由 `codeSha` 负责，`promptVer` 只回答「哪些域在用 DB 的哪一版 override」。

### D4 证据校验：新增 `releaseManifest` 检查项，fail-loud

在 `evaluateRunEvidence()` 增加一个检查项 `releaseManifest`，并要求：

1. `(env, codeSha)` 存在清单且 `status=COMPLETE`；
2. `manifest.codeSha === run.codeVersion === 当前服务端 codeSha`；
3. `manifest.kbVer === 当前语料指纹 === run.knowledgeFingerprint`；
4. `manifest.promptVer === 当前 promptVer`；
5. `manifest.indexVer === 当前 indexVer`。

任一版本来源读取失败（查询异常、超时、结构不符、`unknown`）→ 检查失败，message 列出具体项与原因；**MUST NOT** 跳过、填默认值或用清单里的旧值代替当前值。证据响应新增 `releaseManifest` 字段（向后兼容，不删既有字段），失败时附两侧取值。

`RunEvidence.ok` 语义不变（全部 check 通过），部署 workflow 无需改动。

替代方案：在 workflow 里另跑一次版本比对。被否：规则会分裂成两份，违反「部署 workflow 只调用证据端点」的既有约定。

### D5 幂等与并发：唯一键 + 值相同时 no-op，值变化时保留历史

- 用 `upsert` / `createMany({ skipDuplicates })` 落到 `(env, codeSha)` 唯一键；并发写入由数据库唯一约束收敛，后写者读回同一行。
- 同一 `codeSha` 再次 ingest 且四元组相同 → 不写、不递增 `revision`，清单与首次一致。
- 四元组发生变化（例如运行后改了 prompt）→ 更新当前行、`revision + 1`，并把旧值追加到 `history`；不新增第二行。「并存两份清单」被禁止，「同一行的版本演进」保留审计。
- 证据始终拿清单与**当前**服务值比对，漂移会以「两侧取值不一致」暴露，而不是被静默覆盖。

### D6 回滚与缺失标记

- 回滚到没有清单的旧发布：证据检查 `releaseManifest` 失败，响应显式给出 `status: "MISSING"` 与 `missing` 项；advisory 模式下部署继续（允许回滚），enforce 模式下阻断。
- 为了让「发布记录显式标记清单缺失」可持久化：证据端点在调用者角色为 `ADMIN / SUPER_ADMIN` 且 `(env, codeSha)` 无清单时，幂等 upsert 一条 `status=MISSING` 的行（`sourceRunId` 记录触发它的运行）。该写入只补事实、不补版本值；VIEWER 读取不写。若后续引入部署记录表，这个标记应迁移到部署记录上，届时删除此写路径。
- 旧发布回滚在 advisory 下产生的 `MISSING` 行不会被后续读取「升级」成完整清单——只有新的外部运行才会生成 `COMPLETE` 清单。

### D7 环境标识

`env = APP_ENV || NODE_ENV || 'unknown'`，只在服务端派生，**不接受**请求参数或 header 指定。为 `unknown` 时不生成 `COMPLETE` 清单（记为 `INCOMPLETE` 并列出 `env` 缺失），证据判定失败。

## Verification Matrix

| # | 注入故障 / 场景 | 操作 | 期望可观察结果 |
|---|---|---|---|
| V1 | 缺字段 | 清单行缺 `promptVer` | `releaseManifest` FAIL，message 指明 `promptVer` 缺失 |
| V2 | 版本与证据不一致 | 清单 `kbVer` 与当前指纹不同 | FAIL，列出 `manifest=… current=…` 两侧取值 |
| V3 | 读取失败 | prompt 查询抛错 / 超时 | FAIL，message 含「读取失败」及原因；无默认值 |
| V4 | 版本漂移 | 运行后修改 active prompt 再取证据 | `promptVer` 不一致 → FAIL |
| V5 | 正常发布 | 四元组齐全且一致 | `releaseManifest` PASS，响应返回完整清单 |
| V6 | 重复发布同一 codeSha | 同值再次 ingest | 单行、`revision` 不变、清单值一致 |
| V7 | 同 codeSha 版本变化 | 改 prompt 后新运行 ingest | 单行、`revision + 1`、`history` 含旧值 |
| V8 | 回滚缺清单 | 历史 run 取证据（advisory） | 部署继续；写入 `status=MISSING` 行并返回缺失项 |
| V9 | enforce 缺清单 | 同 V8 但 `EVAL_GATE_MODE=enforce` | workflow 失败，指向证据端点 |
| V10 | 并发 ingest | 同一 `(env, codeSha)` 两个请求并行 | 唯一约束收敛为一行，无 500 |
| V11 | 清单覆盖率 | 一次完整外部运行 + 正常部署 | 发布记录 `COMPLETE` 覆盖率 100% |

测试分层：摘要计算与 `releaseManifest` 判定用纯函数单测；upsert / 并发 / `MISSING` 标记用 service 单测（Prisma mock）；V5–V9 用 evidence e2e 断言响应结构；V11 用本地/预发一次真实外部运行复核。

## Risks / Trade-offs

- [证据 GET 在缺清单时写 `MISSING` 行，属于读路径副作用] → 仅 ADMIN+ 触发、幂等、只写缺失事实；若未来有部署记录表则迁移，风险收敛。
- [清单生成挂在 ingestion，ingestion 失败或未跑则无清单] → 预期行为：无运行即无发布证据；enforce 下失败并给出原因，不做兜底。
- [promptVer 只算 DB active 会漏掉代码默认 prompt（生产 7 个 prompt 全 inactive 已复现）] → 摘要覆盖「DB override + 代码默认」两部分，`name:code` 标记不与版本号混淆；代码 prompt 内容变化由 `codeSha` 覆盖。
- [新增表与迁移] → 实施前单列审批，迁移只新增表，不改既有表；回滚为 drop table（丢掉发布记录，不影响业务表）。
- [同 codeSha 的清单被新运行更新] → 唯一行 + `history` 保留漂移审计；证据始终对当前值校验，不会用旧清单放行。

## Migration Plan

1. 新增 Prisma 模型与迁移（只建表，无数据回填）；先在本地 `make up-db` + `make migrate-local` 验证。
2. 发布服务端：清单生成与证据校验同时上线。上线前所有历史运行都没有清单，证据会失败——advisory 默认下只告警，符合预期。
3. 首次真实外部运行后生成第一份 `COMPLETE` 清单；在 advisory 下观察一次部署，确认 `releaseManifest` PASS。
4. 由运维决定是否切换 enforce；回滚代码即回到「无清单」状态，advisory 下不阻断部署。
5. 回滚新增表：`DROP TABLE ai_release_manifests`，无业务表依赖。

## Approval Items

- **schema 变更**：新增 `ai_release_manifests` 表及唯一键 `(env, codeSha)`，实施前需要确认。
- **不改动**：`deploy-backend.yml`、env / secrets / config 均不变；`EVAL_ADMIN_TOKEN` 沿用既有配置。
- **不执行**：本次规划不写实现代码、不跑迁移、不切 `EVAL_GATE_MODE`。
