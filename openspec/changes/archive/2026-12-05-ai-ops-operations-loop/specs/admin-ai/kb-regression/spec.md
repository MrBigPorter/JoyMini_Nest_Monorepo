# Spec Delta

## MODIFIED Requirements

### Requirement: 证据门禁必须区分告警与阻断

部署流程 SHALL 在 advisory 模式下只报告证据不通过，在 enforce 模式下阻止部署；默认 MUST 为 advisory。运行标识 MUST 来自本次部署输入或提交信息中的显式标记。

门禁模式 MUST 由应用侧显式发布开关控制，并作为单一真源：开关关闭（默认）时门禁为 advisory，开启时为 enforce。发布证据 MUST 返回当前发布开关值（`releaseGateMode`）；开关缺失时证据 MUST 返回 `advisory`。部署判定 MUST 优先使用证据中的合法值；证据不可达或字段缺失时才按「本次部署输入 → 仓库变量 → advisory」回落；证据中的值非法时 MUST 按 advisory 并告警，MUST NOT 回落到更严格的输入。开关状态变更 MUST 写入审计（操作者、from/to、时间），并从下一轮发布起生效。

#### Scenario: advisory 模式

- **WHEN** 证据不通过且门禁为 advisory
- **THEN** 部署继续，并输出不通过原因

#### Scenario: enforce 模式

- **WHEN** 证据不通过且门禁为 enforce
- **THEN** 部署失败，并指向证据端点

#### Scenario: 应用开关优先

- **WHEN** 证据返回合法的 `releaseGateMode`，且与部署输入或仓库变量不一致
- **THEN** 部署按证据中的应用开关值判定

#### Scenario: 开关关闭

- **WHEN** 应用开关未开启
- **THEN** 证据返回 advisory，部署按 advisory 执行，证据不通过只告警

#### Scenario: 开关开启

- **WHEN** 应用开关已开启且证据不通过
- **THEN** 下一轮部署被阻断，并给出不通过原因

#### Scenario: 开关配置非法

- **WHEN** 应用开关值无法识别
- **THEN** 回落 advisory 并告警，MUST NOT 阻断部署，MUST NOT 回落到部署输入或仓库变量

#### Scenario: 证据或开关值读取失败

- **WHEN** 证据端点不可达，或证据中没有可识别的 `releaseGateMode`
- **THEN** 按部署输入、仓库变量、advisory 的顺序回落，MUST NOT 阻断部署，并记录回落原因

#### Scenario: 开关切换可追溯

- **WHEN** 管理员切换发布开关
- **THEN** 审计记录操作者、from/to 与时间，切换对下一轮发布生效
