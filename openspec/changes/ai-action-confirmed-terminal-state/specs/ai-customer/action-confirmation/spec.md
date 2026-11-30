# Spec Delta

## ADDED Requirements

### Requirement: 已确认动作必须在截止时间后落终态

系统 SHALL 为每条进入 `CONFIRMED` 的写操作维护可执行的截止时间。截止时间已过且动作仍为 `CONFIRMED` 时，系统 MUST 在一个扫描周期内将其迁移为 `EXPIRED` 并记录可区分的原因。系统 MUST NOT 迁移尚未到截止时间的动作，也 MUST NOT 覆盖已进入 `EXECUTED`、`CANCELLED` 或 `TRANSFERRED` 的记录。

#### Scenario: 验证码窗口过期后自动收口

- **WHEN** 一条提现记录已确认并进入 `CONFIRMED`，其截止时间已过且用户未完成验码
- **THEN** 记录在一个扫描周期内变为 `EXPIRED`，失败原因标明「确认后未完成」，且不产生提现单

#### Scenario: 未到截止时间不迁移

- **WHEN** 一条 `CONFIRMED` 记录的截止时间仍在未来
- **THEN** 记录保持 `CONFIRMED`，扫描不改变其状态

#### Scenario: 已终态不被覆盖

- **WHEN** 一条记录已经是 `EXECUTED`、`CANCELLED` 或 `TRANSFERRED`
- **THEN** 扫描不改变其状态，也不写入新的失败原因

#### Scenario: 非 OTP 动作在途执行不被误杀

- **WHEN** 非 OTP 动作已确认、业务执行尚未写回结果
- **THEN** 扫描不得把该记录标为过期，执行完成后仍可正常写入 `EXECUTED`

### Requirement: 重发验证码必须同步续期

系统 SHALL 在重新发送提现验证码时同步续期验证码有效期、待执行任务有效期与动作记录截止时间，且三者的先后顺序 MUST 保证验证码先于待执行任务和动作截止时间失效。动作记录已不处于 `CONFIRMED` 时，系统 MUST NOT 发送新验证码，并 MUST 清理对应待执行任务。

#### Scenario: 有效期内重发后新码仍可用

- **WHEN** 用户在待执行任务有效期内请求重发验证码
- **THEN** 验证码有效期、待执行任务有效期与动作记录截止时间同时延长，用户可以使用新验证码完成执行

#### Scenario: 动作已终态时拒绝发码

- **WHEN** 动作记录已处于 `EXPIRED`、`CANCELLED` 或 `TRANSFERRED`，用户仍请求重发
- **THEN** 系统拒绝重发并返回可读错误，不发送短信，且清理残留的待执行任务

#### Scenario: 发码失败不延长任何窗口

- **WHEN** 短信发送失败
- **THEN** 验证码有效期、待执行任务有效期与动作记录截止时间都不延长

### Requirement: 读取侧必须与截止时间一致

系统 SHALL 在读取动作上下文时，对 `CONFIRM_CREATED` 与 `CONFIRMED` 都按服务端截止时间判断是否过期。用户以文字「确认」或 6 位验证码继续一个已过期的 `CONFIRMED` 动作时，系统 MUST 明确提示已过期，并 MUST NOT 声称验证码仍在等待输入或继续执行验码。

#### Scenario: 动作上下文标记过期

- **WHEN** 系统读取到一条 `CONFIRMED` 且截止时间已过的动作
- **THEN** 注入模型的上下文把该动作标记为已过期，而不是「等待验证码」

#### Scenario: 文字确认不再提示等待验证码

- **WHEN** 用户对一条已过期的 `CONFIRMED` 动作发送「确认」
- **THEN** 系统回复动作已过期并提示重新发起，而不是回复「验证码已发送」

#### Scenario: 聊天输入验证码被拒绝

- **WHEN** 用户对一条已过期的 `CONFIRMED` 动作在聊天框输入 6 位数字
- **THEN** 系统不执行验码，回复验证码已过期并提示重新发送
