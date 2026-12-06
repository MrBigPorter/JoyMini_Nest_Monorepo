# Tasks

## 1. 数据模型与开关

- [x] 1.1 新增 Prisma 迁移：`AiUserMemory` 增加 `importance Float @default(0.5)`，新建 `AiMemoryEvent`（action/oldValue/newValue/来源/时间，含 `(userId, kind, key, createdAt)` 索引）；验证：`yarn workspace @lucky/api prisma validate` 与 `prisma migrate diff` 无报错。[Req: 记忆必须可过期、可删除、可追溯]
- [x] 1.2 在 `ai-config.registry.ts` 注册 `switches.memoryV2Enabled`（boolean、默认 false、highRisk、runtime、env `AI_MEMORY_V2_ENABLED`）；验证：`ai-config.registry.spec.ts` 断言类型、默认值、env 兜底与热生效。[Req: 记忆抽取必须只产生蒸馏事实]

## 2. LLM 抽取

- [x] 2.1 实现 `extractMemoriesWithLlm()`：JSON 输出解析、只接受 preference/fact、value≤500、importance 夹取、TTL 缺省、8 秒超时与 `parse_failed/llm_error` 分类；验证：新增单测覆盖正常、非法 kind、超时、解析失败。[Req: 记忆抽取必须只产生蒸馏事实]
- [x] 2.2 写入前逐条过 `isSensitiveMemoryValue()` 并计 `sensitive`；沿用 `(sourceMessageId, kind, key)` 唯一键做幂等；验证：单测断言敏感值不落库、重复消息只写一次。[Req: 记忆抽取必须只产生蒸馏事实]
- [x] 2.3 在 `chatStream` 回复后异步接入新抽取路径，开关关闭时回落 v1 正则；失败只记指标与日志、同轮不重试；验证：单测断言回答不等待、超时不写库、开关关闭走 v1。[Req: 记忆写入失败不得阻断回复]

## 3. 合并裁决

- [x] 3.1 实现同 key 合并：纠正优先 > 新近 > 置信度，UPDATE 时写旧值事件；验证：单测覆盖纠正、较新低置信、NO-OP 三组，并断言 `AiMemoryEvent` 内容。[Req: 记忆合并必须可判定且幂等]
- [x] 3.2 实现跨 key 冲突：同 kind top-10 候选 + LLM 判定 ADD/UPDATE/DELETE/NO-OP，非法动作回落 NO-OP 并计 `failed`；验证：单测覆盖四种动作与非法输出。[Req: 记忆合并必须可判定且幂等]
- [x] 3.3 并发安全：`pg_try_advisory_xact_lock(hashtext(userId))` + `updateMany({ id, version })` 条件更新；验证：集成测试模拟双实例合并，断言只有一份生效、游标/版本不丢更新。[Req: 记忆合并必须可判定且幂等]
- [x] 3.4 重复合并幂等：同一来源重复提交判定 NO-OP，不新增、不更新；验证：单测连续调用两次，断言行数与版本不变。[Req: 记忆合并必须可判定且幂等]

## 4. 读取与注入

- [x] 4.1 改造 `getMemoryPrompt(userId, queryText)`：核心槽位常驻 + `0.5*相关度+0.3*importance+0.2*新近度−0.5*过期惩罚` 排序，保留 20 条 / 3,000 字符上限；验证：单测覆盖核心优先、超限裁剪、查询相关度排序。[Req: 记忆读取必须固定核心加相关检索]
- [x] 4.2 业务事实隔离：抽取提示词禁止产出订单/余额/KYC 审核类 key，读取不缓存该类事实；验证：单测断言此类抽取结果被拒，回答链路仍走实时工具。[Req: 记忆读取必须固定核心加相关检索]
- [x] 4.3 注入防御：新增 `sanitizeMemoryValue()` 剥离指令型内容，保留 data-only header，confidence<0.5 不注入；验证：单测覆盖指令型值、低置信度、正常值。[Req: 记忆注入必须先剥离指令型内容]

## 5. 生命周期与审计

- [x] 5.1 生命周期核对与补齐：TTL（365/180）、软删 30 天后物理删除、注销级联；验证：扩展现有 `ai-memory.lifecycle.spec.ts`，断言清理数量与审计。[Req: 记忆必须可过期、可删除、可追溯]
- [x] 5.2 管理端服务：`getUserMemories` 透出 importance/version/来源，新增按记忆查 `AiMemoryEvent` 的接口并复用 ADMIN 权限；验证：`ai-memory-admin.service.spec.ts` 断言字段、历史查询与 403。[Req: 记忆变更历史必须可查看]
- [x] 5.3 管理端审计：恢复、整用户删除、物理清理均写 `AdminOperationLog` 且含操作者/数量/原因；验证：单测断言三条审计载荷。[Req: 删除必须可审计]

## 6. 管理端界面

- [x] 6.1 更新 `apps/admin-next/src/type/types.ts` 与 `src/api/index.ts`：记忆行增加 importance/version/来源，新增历史查询；验证：`./node_modules/.bin/tsc -p apps/admin-next/tsconfig.json --noEmit` 通过。[Req: 记忆必须按用户查看]
- [x] 6.2 `/ai-ops/memory` 页展示重要度、版本、来源，新增历史抽屉与「无历史」空态；验证：新增视图测试断言字段渲染与空态。[Req: 记忆变更历史必须可查看]

## 7. 指标与评测

- [x] 7.1 指标：`ai_memory_extract_total{result}`、`ai_memory_consolidate_total{action}`、`ai_memory_injected_items`，只含计数/枚举；验证：单测断言指标名与标签，日志不含值与原文。[Req: 记忆写入失败不得阻断回复]
- [x] 7.2 评测：新增 `memory-eval` fixtures + `scripts/memory-eval.ts`，覆盖种子召回、改口冲突、敏感泄漏、注入绕过四组并输出命中率；验证：`yarn workspace @lucky/api memory:eval` 输出四组结果，泄漏数为 0。[Req: 记忆质量必须可评测]

## 8. 集成验证

- [x] 8.1 回归：`yarn workspace @lucky/api tsc --noEmit --pretty`、相关 jest 用例、admin-next tsc 全部通过；验证：命令输出 0 错误。[Req: 记忆合并必须可判定且幂等]
- [x] 8.2 规格校验：`openspec validate "ai-memory-v2" --strict` 通过，delta 场景可逐条映射到测试；验证：命令输出 passed。[Req: 记忆质量必须可评测]

## Workflow follow-up

- 实现与验证完成后运行 `openspec-archive-change ai-memory-v2`，同步 delta 到主 spec 后再归档。
- 生产部署与 `switches.memoryV2Enabled` 打开需单独批准；本变更只做本地实现与验证。
