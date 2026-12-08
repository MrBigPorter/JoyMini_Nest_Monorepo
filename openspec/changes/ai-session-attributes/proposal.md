# Proposal

## Why

会话记忆目前只有三个写死的键（`codeword`、`friendBudget`、`recipient`），它们来自评测剧本而不是业务需求；用户换个说法就抽不到，新增业务属性要改代码发版。真实客服场景（订单/售后、钱包/提现、优惠券/活动、商品推荐/礼物）需要一张由业务定义、可在管理端演进的结构化属性表，并让模型按表填充、由确定性规则校验，模型失败时仍能回退。

## What Changes

- 把会话事实层升级为**管理端可配置的属性 schema**：键、标签、类别、值类型、说明、示例可在 AI 配置中心查看与编辑，复用现有 CAS、版本、审计、回滚与多实例缓存收敛。
- 配置中心新增 `json` 值类型与自定义校验入口；新增配置项 `session.attributeSchema` 与急停开关 `switches.sessionAttributeLlm`。
- LLM 按当前生效 schema 抽取会话属性，支持中英文口语、问句/否定排除、纠正取新值、显式取消、数值归一化；与确定性抽取取并集。
- 模型超时、解析失败、开关关闭或注入命中时回退确定性抽取，不阻塞回答；抽取调用与用户可见流隔离并计入用量。
- 写入仍由 schema 校验：键白名单、值类型、长度、敏感值、工具事实键冲突；管理端上下文调试按生效 schema 只读分类。
- **BREAKING**：移除 `codeword`、`friendBudget`、`recipient` 三个内置键；旧 checkpoint 中的值按「其他」展示，随 thread 自然过期。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `ai-customer/context-management`：会话事实从固定三键确定性抽取改为「管理端可配 schema + 模型抽取 + 确定性校验/回退」。
- `admin-ai/context-debug`：槽位来源分类改为按当前生效 schema 计算，新增属性键归「会话事实」。

## Impact

- **API**：`admin/ai-config` 注册表、缓存、控制器新增 `json` 类型、`session.attributeSchema`、`switches.sessionAttributeLlm` 与 schema 预览接口；AI 客服编排与上下文状态层新增 schema 读取、模型抽取、回退与观测。
- **管理端**：配置中心新增「会话属性」分组与结构化编辑器；上下文调试页分类随 schema 变化；复用现有版本/回滚抽屉。
- **评测**：长对话脚本把礼物三键探针替换为真实属性探针，报告只记命中布尔与键名。
- **数据**：无数据库迁移；复用 `ai_config_items` / `ai_config_versions`。
- **不涉及**：Flutter、生产部署、长期记忆开关、独立属性表或 CRUD 路由、管理端注入正则。
