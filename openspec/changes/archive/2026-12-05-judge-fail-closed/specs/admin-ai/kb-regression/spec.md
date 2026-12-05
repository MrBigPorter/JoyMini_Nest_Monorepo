# Spec Delta

## MODIFIED Requirements

### Requirement: 发布证据必须可核验

系统 SHALL 为指定运行输出发布证据，至少校验：运行已完成、来源为外部 harness、scope 为全量、运行期间语料指纹稳定、记录的指纹等于当前指纹、判官错误率达标、实际执行用例数达到数据集用例数。任一不满足 MUST 返回不通过及可读原因。运行报告 MUST 声明自身有效（`valid`）；全量请求失败（全 403、超时或 0 有效样本）MUST 标 `valid=false` 并让 harness 非零退出，MUST NOT 产出 0 命中结论作为证据；部分失败但有效样本大于 0 时 MUST 标 `valid=true` 且失败数可见。

#### Scenario: 合法证据

- **WHEN** 一次全量外部运行在稳定语料上完整完成且指标达标
- **THEN** 证据返回通过，并列出运行、指纹与服务端版本

#### Scenario: 语料在运行中变化

- **WHEN** 运行期间激活了新版本导致快照不稳定
- **THEN** 证据不通过，要求重跑

#### Scenario: 大量跳过

- **WHEN** 运行只执行了数据集中的一部分用例
- **THEN** 证据不通过，不得用剩余用例的高通过率代替全量

#### Scenario: 全量请求失败

- **WHEN** 离线回归的全部请求失败（例如 129/129 为 403）或有效样本为 0
- **THEN** 报告 MUST 标 `valid=false` 且 harness 以非零退出，该报告 MUST NOT 作为证据

#### Scenario: 部分请求失败

- **WHEN** 部分请求失败但有效样本大于 0
- **THEN** 报告 MUST 标 `valid=true` 且失败数可见，证据仍需满足其余校验
