# Spec Delta

## ADDED Requirements

### Requirement: 运行时开关必须可配置且失败安全

系统 SHALL 让 AI 功能开关（反馈入口、评测触发等）与发布门禁模式的生效值优先来自配置中心，env 仅作兜底；开关读取失败时 MUST 采用保守值（关闭/不触发）并在管理端展示 stale 与兜底来源，MUST NOT 静默把关闭的开关当作开启。

#### Scenario: 打开功能开关

- **WHEN** 运营在配置中心把一个功能开关从 off 改为 on
- **THEN** 消费方在 15 秒内按 on 生效，管理端读取接口返回新值与来源

#### Scenario: 配置不可读

- **WHEN** 配置中心依赖不可用
- **THEN** 开关按保守值处理，接口标记 stale，页面可见兜底来源

#### Scenario: 发布门禁模式

- **WHEN** 运营修改发布门禁模式
- **THEN** 评测发布路径在 5 秒内按新模式判断，且变更写审计
