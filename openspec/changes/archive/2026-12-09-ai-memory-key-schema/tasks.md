# Tasks

## 1. 键 schema 模块与默认值

- [x] 1.1 抽出 `apps/api/src/common/ai/memory-key-utils.ts` 承载 `isBusinessFactKey`，`ai-memory.service.ts` 保留 re-export；验证 `yarn workspace @lucky/api tsc --noEmit --pretty` 与既有记忆单测通过 `[Req: 记忆抽取必须受键 schema 门禁]`
- [x] 1.2 新增 `apps/api/src/common/ai/memory-key-schema.ts`：`MemoryKeyDef` 类型、默认 5 个核心键、`normalizeMemoryKeySchema`（≤50 条、重复键、原型污染键、业务键、非法字段拒绝）；新增 `memory-key-schema.spec.ts` 覆盖合法/非法/空数组 `[Req: 长期记忆键 schema 必须可由管理端配置]`
- [x] 1.3 新增 `apps/api/src/common/ai/memory-key-schema-runtime.ts`：对象引用缓存、非法回落默认并告警、未知键策略读取、核心键/停用键派生与 reset；新增 `memory-key-schema-runtime.spec.ts` 覆盖热更新、非法回落与 `allow` 兜底 `[Req: 长期记忆键 schema 必须可由管理端配置]`

## 2. 配置中心接入

- [x] 2.1 `ai-config.registry.ts` 增加 `memory` 组、`memory.keySchema`（json + validate）与 `memory.unknownKeyPolicy`（enum，默认 `allow`）；管理端分组标签同步；验证注册表单测与 `GET /v1/admin/ai-config/schema` 返回两项 `[Req: 长期记忆键 schema 必须可由管理端配置]`
- [x] 2.2 补配置写读测试：空数组可保存、非法 schema 400、并发保存 409、VIEWER 保存 403；验证对应 registry/service 单测通过 `[Req: 长期记忆键 schema 必须可由管理端配置]`

## 3. 抽取门禁与 prompt

- [x] 3.1 新增 `apps/api/src/common/ai/memory-key-prompt.ts` 的 `buildMemoryKeyPrompt(schema)`，空数组不输出字典段；新增 `memory-key-prompt.spec.ts` 验证字典内容与空数组 `[Req: 记忆抽取必须受键 schema 门禁]`
- [x] 3.2 `normalizeExtractedFacts(raw, options?)` 增加可选门禁：未知键按策略、停用键拒绝、kind 按 schema 纠正、业务键始终拒绝；旧签名行为不变；`memory-key-schema.spec.ts` 或独立用例覆盖两种策略 `[Req: 记忆抽取必须受键 schema 门禁]`
- [x] 3.3 `extractMemoriesWithLlm` 注入字典 prompt 并传入门禁，新增 `ai_memory_key_gate_total{result}` 计数（只记 key 与结果）；单测覆盖 drop 不落库、allow 落库、停用键拒绝 `[Req: 记忆抽取必须受键 schema 门禁]`
- [x] 3.4 跨 key 候选排除停用键，裁决 target 指向停用键时按 `ADD`；单测覆盖该场景 `[Req: 记忆抽取必须受键 schema 门禁]`
- [x] 3.5 验证 `switches.memoryV2Enabled=false` 时 v1 确定性抽取不受门禁影响；补 v1 路径单测 `[Req: 记忆抽取必须受键 schema 门禁]`

## 4. 读取路径

- [x] 4.1 核心常驻键改由生效 schema 的 `core=true` 派生，注入循环跳过 `enabled=false`；`ai-memory.read.spec.ts` 覆盖核心常驻、停用不注入 `[Req: 记忆读取必须遵循生效 schema]`
- [x] 4.2 历史未登记键继续按既有规则注入、只过滤业务键；schema 非法时回落默认；既有 20 条 / 3,000 字符上限不变；补对应单测 `[Req: 记忆读取必须遵循生效 schema]`

## 5. 管理端 preview API

- [x] 5.1 `ai-config.service.ts` 增加 `getMemoryKeyPreview()`，`ai-config.controller.ts` 增加 `GET memory-keys/preview` 并沿用读权限；单测验证返回 schema/policy/prompt/source/version，HTTP e2e 验证 200 与 VIEWER 可读 `[Req: 记忆键治理必须可预览且可回滚]`

## 6. 管理端 UI

- [x] 6.1 `type/types.ts` 增加 `MemoryKeyDef`/`MemoryKeySchema`/`MemoryKeyPreview`，`api/index.ts` 增加 `getMemoryKeyPreview`；验证 `tsc -p apps/admin-next/tsconfig.json --noEmit` `[Req: 记忆键治理必须可预览且可回滚]`
- [x] 6.2 新增 `AiMemoryKeyEditor`（复用 `AiConfigEditDrawer` 外壳、CAS 保存与版本抽屉，空态显式说明「空 = 自由抽取」），配置页按 `memory.keySchema` 路由；`AiMemoryKeyEditor.test.tsx`、`AiConfigPage.test.tsx` 覆盖保存、409、回滚与空态文案 `[Req: 记忆键治理必须可预览且可回滚]`
- [x] 6.3 记忆页标签改为 `schema.label` → 既有标签 → 原始 key，未登记/停用加徽标；`AiMemory.test.tsx`、`memory-display.test.ts` 覆盖优先级与徽标 `[Req: 记忆键治理必须可预览且可回滚]`

## 7. 集成验证

- [x] 7.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 与相关 jest（schema/runtime/prompt/memory service/read/v2/safety）全部通过 `[Req: 长期记忆键 schema 必须可由管理端配置]`
- [x] 7.2 运行 admin-next tsc 与相关 vitest（editor/config page/memory page/display）全部通过 `[Req: 记忆键治理必须可预览且可回滚]`
- [x] 7.3 运行 `openspec validate "ai-memory-key-schema" --strict` 通过 `[Req: 记忆抽取必须受键 schema 门禁]`

## Workflow follow-up

- 验收通过并归档后，将 delta spec 同步到主 spec。
- 生产开关保持默认（未知键 `allow`），收紧为 `drop` 需另行确认。
