# Proposal

## Why

在 C2（`chat-sensitive-guard`）收紧敏感闸门后，KYC / 人脸识别 / 证件上传 / 提现这类"该引导用户怎么做"的问句仍走模型自由生成。模型常写出"请提供身份证照片""把银行卡号发给我"这类索要措辞，被敏感闸门局部替换并转人工，用户拿不到可用路径。问题不在检索，也不在闸门判定，而在**敏感业务域本不该由模型自由生成**。

## What Changes

- 新增敏感业务域确定性模板出口：KYC / 人脸识别 / 证件上传 / 提现类引导意图命中且有匹配模板时，直接返回预置文案，不调用模型自由生成。
- 模板文案只描述站内操作路径与自查步骤，不含任何索要敏感字段的措辞；允许少量安全占位（如 KYC 状态、站内入口），占位取不到时退回纯静态文本。
- 模板按语言各存一份：zh / en 必填；命中问句为其他语言、模板缺失、开关关闭或读取失败时，MUST 回退现有 agent 作答，用户无感。
- 模板存于既有 `ai_config` 配置面（JSON 类型，带校验、版本、回滚），并受总开关控制；开关归属 `switches.*` 配置，env 兜底。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `ai-customer/agent-runtime`: 新增 3 条 Requirement —— 敏感业务域引导必须由确定性模板产生、模板语言必须与问句一致、模板不可用时必须回退既有路径。未提及的既有 Requirement 不变。

## Impact

- **代码**：`apps/api/src/client/ai-customer/graph/nodes/orchestrator.node.ts`（模板出口分支）、新增模板选择/渲染模块及其单测、`apps/api/src/admin/ai-config/ai-config.registry.ts`（新配置项定义与校验）。
- **配置**：新增 `support.sensitive_domain_replies`（JSON，zh/en 模板表）与开关；默认值内置，缺配置走环境变量兜底。
- **运行行为**：命中模板的引导问句不再经过模型；未命中、关闭或读取失败时行为与改动前一致。
- **范围外**：C2 敏感闸门判定本身、知识内容质量、客户端文案渲染、C4 写操作意图门禁。
