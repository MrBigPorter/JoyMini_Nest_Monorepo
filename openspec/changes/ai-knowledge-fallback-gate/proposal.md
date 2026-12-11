# Proposal

## Why

基线 landing-50（commit `c7488fc7`，未改业务代码）知识题完全正确 **20/40 = 50%**（Wilson 95% CI 35.2%–64.8%）。20 道未完全正确中 **15 道属路由类**：10 道未检索就澄清或转人工、4 道只走工具不查库、1 道选错工具；检索与生成细节只占 5 道。

根因不是检索质量，而是把「回答需要什么证据」当成了「用户要办什么动作」的副产品：知识库只是 9 个意图之一，一旦请求被判成 order / wallet / coupon，检索就只在问句命中信息题词表时才发生。多意图接近时直接反问，也把本来可回答的知识题挡在门外。

## What Changes

- **预取判据改为意图驱动**：consultable 意图（order / wallet / coupon / user / product / lucky-draw / kyc / rag）一律并行预取知识库，不再要求问句命中信息题词表；`pendingConfirm`、`general`、检索服务不可用除外；同一轮最多预取一次，重试幂等。
- **多意图澄清前先答知识**：分数接近（gap < margin）时先启动预取；若多意图裁决为 `ask` 且检索命中达阈值，回复必须包含知识库答案，可附带澄清问题，不再只回一句反问；未达阈值保持澄清并记录原因。
- **跳过必须可归因**：每条提前返回写入真实原因码，使「未检索」与「检索了但没命中」在观测上可区分，MUST NOT 出现缺失或 `?`。
- **合成按依据分型采用知识**：主 Agent 无工具依据、或输出为拒绝 / 转人工话术时，合成必须采用已检索 KB；动作请求且已有工具事实时，KB 只能追加、MUST NOT 覆盖工具事实。
- 不修改检索内核、词表、意图模型或路由方式。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `ai-customer/rag-retrieval`：「信息类问题必须触发知识库检索」的预取判据由问句词表改为 consultable 意图；「检索跳过必须可观测」补齐原因码与未检索/未命中的区分。
- `ai-customer/intent-selection`：新增「模糊澄清前必须先用已命中知识作答」。
- `ai-customer/answer-grounding`：新增「知识兜底必须按依据分型采用」。

## Impact

- **代码**：orchestrator 预取与最终合成决策、`knowledge-fallback` 的信息题/拒绝判定；对应单测。不新增模块、不改 schema。
- **行为**：consultable 意图每轮多一次并行检索（延迟与调用成本上升，受既有 2500ms 有界等待与降级保护）；多意图信息题不再只反问。
- **不变**：Meili / rerank / embedding / 索引、数据库、env、前端、判官 rubric、生产部署。
- **验收**：landing-50 同题集重跑，15 道路由失败出现知识库内容；`skipReason` 覆盖每条跳过路径；旧 20 题子集 ≥10/16；负样本 ≥9/10；type-check 与单测通过。
