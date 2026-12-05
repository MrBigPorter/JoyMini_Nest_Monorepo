# Proposal

## Why

AI 客服运行时在故障下的表现目前不一致：模型提供方故障直接落到通用失败路径，没有跨 provider 回退；checkpointer 初始化或写入失败只记一条 warn 就静默用 MemorySaver；工具循环触顶没有如实标注；注入检测默认关闭、依据门禁只有 shadow 观测。结果是故障发生时用户、运营和排查者都看不到「发生了什么」。本变更把运行时故障收敛成明确、可观测、可回退的行为，是 MVP-3 的落地。

## What Changes

- 模型提供方故障自动降级：主提供方超时 / 5xx / 限流时切换到已配置的备用提供方；全部失败时返回固定兜底话术并转人工；每轮记录实际服务的提供方与降级原因。
- 推理迭代触顶如实标注：工具循环达到上限时停止、记录 `maxIterationsReached`，并给用户明确说明，不再把截断结果当正常完成。
- checkpointer fail-loud：初始化失败、运行中读写失败或数据库不可达时以 ERROR 告警并暴露可聚合状态，不再静默回退内存；显式内存模式必须启动告警。
- 依据门禁补齐 shadow / enforce 双模式的可配置与可回退语义：shadow 只记录「本应拦截」，enforce 才真正降级，切换无需改代码。
- 注入检测默认开启，显式关闭或 log 模式必须启动告警；命中记录可聚合。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `ai-customer/agent-runtime`：修改「会话状态可从持久化存储重建」的失败语义（fail-loud），新增「模型提供方故障必须自动降级且可观测」与「推理迭代必须受限并如实标注」。
- `ai-customer/answer-grounding`：修改「事实性回答必须有可追溯的依据」，追加 shadow / enforce 门禁模式与可回退语义。
- `ai-customer/agent-trust-boundary`：修改「输入侧必须识别注入意图」，追加默认开启与显式关闭告警语义。

## Impact

- 代码：`apps/api/src/client/ai-customer/`（图运行、LLM 工厂、agent runner、checkpointer 初始化、注入检测、依据门禁）及 `common/metrics` 指标登记。
- 配置：新增/调整运行时开关的代码默认值；不新增 env 文件、不改 workflow。
- 数据库：不改 schema；沿用现有 Postgres checkpointer。
- 前端：不改 admin-next。
- 部署：本 change 只做实现与本地演练，不做生产部署（计划整体收口后统一部署）。
