# admin-ai/prompt-lifecycle Specification

## Purpose

规定提示词版本的激活、回滚、多实例一致性与生效版本记录契约，使提示词热更新可追溯、可回退、可观测。

## Requirements

### Requirement: 提示词版本必须可激活且可回滚

系统 SHALL 保持提示词版本不可变，同一提示词同一时刻 MUST 至多只有一个 active 版本；激活与回滚 MUST 写入审计（actor、提示词、from/to 版本、原因、时间）。回滚 SHALL 通过重新激活版本号小于当前 active 的最大既有版本完成；不存在更早版本时 MUST 返回可读错误，MUST NOT 改变 active，MUST NOT 写入回滚审计。MUST NOT 修改历史版本内容。激活或回滚后生效 `promptVer` MUST 随之变化，发布证据校验 MUST 能据此判定版本不一致。

#### Scenario: 激活新版本

- **WHEN** 管理员激活某提示词的 vN+1
- **THEN** 新流量使用 vN+1，vN 不再是 active，审计记录 from vN to vN+1

#### Scenario: 回滚到上一版本

- **WHEN** 管理员对当前 vN+1 执行回滚，且存在版本号小于 vN+1 的最大既有版本 vN
- **THEN** vN 重新成为 active，新流量使用 vN，审计记录本次回滚

#### Scenario: 无可回滚版本

- **WHEN** 管理员对已是版本号最小 active 版本的提示词执行回滚
- **THEN** 返回可读错误，active 保持不变，MUST NOT 产生回滚审计

#### Scenario: 同一提示词不允许两个 active

- **WHEN** 两个请求并发激活同一提示词的不同版本
- **THEN** 最终只有一个版本为 active，MUST NOT 出现两个 active 版本

#### Scenario: 激活后发布证据感知版本变化

- **WHEN** 激活新版本后重新核验旧发布证据
- **THEN** 证据中的 `promptVer` 与当前生效版本不一致，证据判定不通过

### Requirement: 生效版本必须多实例一致且可观测

系统 SHALL 让所有实例在激活或回滚后 1 分钟内读取同一 active 版本；每轮对话 MUST 记录实际使用的提示词名称与版本。读取失败或存储不可达时 MUST 回落到代码内置默认并告警，MUST NOT 使对话失败，MUST NOT 记成已使用数据库版本。

#### Scenario: 两实例并发处理

- **WHEN** 激活后两个实例各处理一轮对话
- **THEN** 两轮记录的提示词名称与版本相同

#### Scenario: 读取失败回落代码默认

- **WHEN** 读取 active 版本失败或存储不可达
- **THEN** 本轮使用代码内置默认，ERROR 告警，对话继续，记录标明未使用数据库版本

#### Scenario: 回滚后全实例一致

- **WHEN** 回滚完成
- **THEN** 1 分钟内所有实例使用回滚后的版本，后续轮次记录随之变化
