# Spec Delta

## MODIFIED Requirements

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
