# Spec Delta

## ADDED Requirements

### Requirement: 发布必须绑定完整版本清单

系统 SHALL 在每次发布时生成并持久化版本清单，至少包含 `codeSha`、`kbVer`、`promptVer`、`indexVer` 四项，并随发布证据返回。版本清单 MUST 以「环境 + `codeSha`」为幂等键：同一环境同一代码版本重复发布 MUST 得到一致清单，MUST NOT 产生两份并存清单。任一版本缺失、读取失败（不可达、超时、结构不符）或与实际服务不一致时，enforce 模式 MUST 阻断部署，advisory 模式 MUST 报告不通过并列出异常项，MUST NOT 跳过该项或填入默认值。清单 MUST 随发布记录持久化；回滚到缺少清单的旧版本 SHALL 允许，但发布记录 MUST 显式标记「清单缺失」。

#### Scenario: 四元组齐全

- **WHEN** 发布的 `codeSha`、`kbVer`、`promptVer`、`indexVer` 均可读取且与实际服务一致
- **THEN** 版本清单写入发布记录，发布证据返回该清单并判定通过

#### Scenario: 版本与证据不一致

- **WHEN** 任一项版本与实际服务或证据记录的值不同
- **THEN** 证据不通过，并列出不一致的版本项与两侧取值

#### Scenario: 版本读取失败

- **WHEN** 任一版本来源不可达、超时或返回结构不符
- **THEN** 校验失败并给出原因，MUST NOT 跳过该项，MUST NOT 以默认值或缓存值代替

#### Scenario: 重复发布同一代码版本

- **WHEN** 同一环境用同一 `codeSha` 再次发布
- **THEN** 生成的版本清单与首次一致，且 MUST NOT 并存两份清单

#### Scenario: 回滚到缺少清单的版本

- **WHEN** 回滚到没有版本清单的旧发布
- **THEN** 允许回滚，且发布记录 MUST 显式标记「清单缺失」，MUST NOT 静默当作完整清单

## MODIFIED Requirements

### Requirement: 发布证据必须可核验

系统 SHALL 为指定运行输出发布证据，至少校验：运行已完成、来源为外部 harness、scope 为全量、运行期间语料指纹稳定、记录的指纹等于当前指纹、判官错误率达标、实际执行用例数达到数据集用例数、证据携带完整版本清单。`codeSha` MUST 以服务端健康检查返回值为准；清单中的 `kbVer`、`promptVer`、`indexVer` 与当前语料、生效提示词、索引激活版本不一致时 MUST 判定不通过。任一不满足 MUST 返回不通过及可读原因。运行报告 MUST 声明自身有效（`valid`）；全量请求失败（全 403、超时或 0 有效样本）MUST 标 `valid=false` 并让 harness 非零退出，MUST NOT 产出 0 命中结论作为证据；部分失败但有效样本大于 0 时 MUST 标 `valid=true` 且失败数可见。

#### Scenario: 合法证据

- **WHEN** 一次全量外部运行在稳定语料上完整完成、指标达标且版本清单齐全一致
- **THEN** 证据返回通过，并列出运行、指纹、服务端版本与版本清单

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

#### Scenario: 版本清单缺失

- **WHEN** 证据未携带版本清单，或清单中的任一项与当前服务不一致
- **THEN** 证据不通过，并列出缺失或不一致的版本项
