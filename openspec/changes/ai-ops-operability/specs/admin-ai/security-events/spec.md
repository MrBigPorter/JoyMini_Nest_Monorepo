# Spec Delta

## MODIFIED Requirements

### Requirement: 未启用必须明确

系统 SHALL 在 mode=off 时展示"检测未启用"，MUST NOT 用 0 命中暗示安全。页面展示的 mode MUST 等于检测器实际生效的 mode；两者不一致时 MUST 以生效值为准并标注配置异常。

#### Scenario: mode=off

- **WHEN** 页面加载
- **THEN** 显示当前 mode

#### Scenario: 展示值与生效值不一致

- **WHEN** 安全页展示的 mode 与检测器默认/实际生效 mode 不同
- **THEN** 页面 MUST 展示实际生效 mode，并提示配置与生效值不一致
