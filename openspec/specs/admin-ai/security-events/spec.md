# admin-ai/security-events Specification

## Purpose

规定注入检测命中的持久化与运营查询契约，不保存用户原文。

## Requirements

### Requirement: 注入命中必须落库

系统 SHALL 在检测命中时异步写 type/mode/length/userIdHash，MUST NOT 保存原文。

#### Scenario: log 模式命中

- **WHEN** 检测命中且 mode=log
- **THEN** 写一条 AiSecurityEvent，回答路径不变

### Requirement: 命中必须可查询

系统 SHALL 提供按 type/日期分页查询与类型/模式汇总。

#### Scenario: 查看命中

- **WHEN** 运营打开 `/ai-ops/security`
- **THEN** 看到总数、类型分布与列表

### Requirement: 未启用必须明确

系统 SHALL 在 mode=off 时展示"检测未启用"，MUST NOT 用 0 命中暗示安全。页面展示的 mode MUST 等于检测器实际生效的 mode；生效值 SHALL 优先来自配置中心，配置不可用时回退 env/注册表默认值并标记 stale。

#### Scenario: mode=off

- **WHEN** 页面加载
- **THEN** 显示当前 mode

#### Scenario: 展示值与生效值不一致

- **WHEN** 安全页展示的 mode 与检测器默认/实际生效 mode 不同
- **THEN** 页面 MUST 展示实际生效 mode，并提示配置与生效值不一致

#### Scenario: 配置覆盖即时生效

- **WHEN** 运营在配置中心把注入模式从 log 改为 enforce
- **THEN** 检测器在 5 秒内按 enforce 执行，安全页展示生效值与配置来源

#### Scenario: 配置不可读

- **WHEN** 配置中心依赖不可用
- **THEN** 检测器回退 env/注册表默认值继续工作，安全页标注 stale 与兜底来源，MUST NOT 因读取失败而关闭检测

### Requirement: 安全处置历史必须可按事件追溯

系统 SHALL 在每次安全事件处置时写审计，记录事件、处置前后状态、原因与操作者；管理端 SHALL 能按事件查询处置历史。MUST NOT 只保留事件当前状态。

#### Scenario: 查询安全事件处置历史

- **WHEN** 运营打开一条安全事件的历史
- **THEN** 返回按时间倒序的处置记录，包含状态 from/to、原因、操作者
