# Spec Delta

## MODIFIED Requirements

### Requirement: 提现资格与 KYC 要求必须与执行一致

提现请求 SHALL 仅要求：最新 KYC 记录为已通过（APPROVED）、渠道启用且类型为提现、金额处于该渠道最小/最大范围内、扣除手续费后实际到账金额大于零、当前不存在状态为 PENDING_AUDIT / APPROVED / PROCESSING 的在途提现；OTP 校验 MUST 按当前应用配置与流程执行。系统 MUST NOT 宣称存在 KYC 等级、日/月累计限额、账户名与证件名匹配、固定到账时效或 24/7 处理，除非有对应可执行规则。

#### Scenario: KYC 未通过拒绝提现

- **WHEN** 用户最新 KYC 状态不是 Approved 时申请提现
- **THEN** 系统拒绝提现并提示需先完成 KYC 认证

#### Scenario: 金额不在渠道范围内

- **WHEN** 用户申请金额低于或高于所选提现渠道的最小/最大金额
- **THEN** 系统拒绝提现并返回金额范围错误

#### Scenario: 手续费后实际到账不大于零

- **WHEN** 申请金额扣除手续费后实际到账金额小于或等于零
- **THEN** 系统拒绝提现

#### Scenario: 已有在途提现时拒绝再次申请

- **WHEN** 用户已存在状态为 PENDING_AUDIT / APPROVED / PROCESSING 的提现订单并再次申请提现
- **THEN** 系统返回明确的拒绝错误，不创建新订单，余额与冻结金额保持不变

#### Scenario: 未实现的规则不得对外承诺

- **WHEN** 知识库或 AI 描述提现资格、限额或到账时效
- **THEN** 不得出现 KYC 等级限额、日/月累计限额、账户名匹配、固定到账时长或 24/7 处理的现行承诺

## ADDED Requirements

### Requirement: 同一用户同一时间只允许一笔在途提现

同一用户同一时间只允许一笔状态为 PENDING_AUDIT / APPROVED / PROCESSING 的在途提现。所有提现入口 MUST 统一执行在途检查；订单进入 SUCCESS / REJECTED / FAILED 终态后释放再次申请资格。在途检查与订单创建、资金冻结 MUST 在同一原子操作中完成，事务失败时 MUST NOT 产生订单或冻结余额。

#### Scenario: 并发提交两笔提现

- **WHEN** 同一用户并发提交两笔提现申请
- **THEN** 最多一笔成功并只冻结对应金额，另一笔返回明确的拒绝错误且不创建订单、不冻结余额

#### Scenario: 在途订单进入终态后允许再次申请

- **WHEN** 用户在途提现订单变为 SUCCESS / REJECTED / FAILED
- **THEN** 用户再次申请提现时通过在途检查并按其他资格规则正常处理

#### Scenario: 事务中途失败时整体回滚

- **WHEN** 提现申请在建单或资金冻结过程中失败
- **THEN** 不产生提现订单且不冻结余额，不留下部分成功状态

### Requirement: 数据库必须兜底在途提现唯一性

数据库 MUST 通过约束保证同一用户不能存在第二条状态为 PENDING_AUDIT / APPROVED / PROCESSING 的提现订单。迁移遇到历史重复在途订单时 MUST 中止并保持现有数据不变，MUST NOT 自动删除订单或修改资金。

#### Scenario: 并发写入在途订单被数据库拒绝

- **WHEN** 两个事务并发为同一用户写入在途提现订单
- **THEN** 数据库拒绝第二笔在途订单写入

#### Scenario: 迁移遇到历史重复在途订单时中止

- **WHEN** 迁移执行前同一用户已存在多笔状态为 PENDING_AUDIT / APPROVED / PROCESSING 的订单
- **THEN** 迁移失败并中止，现有订单与资金数据保持不变
