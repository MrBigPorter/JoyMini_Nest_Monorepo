# Spec Delta

## MODIFIED Requirements

### Requirement: 信息类问题必须触发知识库检索

系统 SHALL 在 consultable 意图（order、wallet、coupon、user、product、lucky-draw、kyc、rag）下，每轮生成回答前并行预取一次知识库，不得以问句是否命中信息题词表作为前置条件。`pendingConfirm` 与 `general` 除外。检索结果为空 MUST NOT 成为跳过检索的理由；MUST NOT 只凭域工具结果或模型自带知识回答政策类断言。同一轮最多预取一次，重试 MUST 幂等。

#### Scenario: 订单意图问发货时效

- **WHEN** 用户问「多久发货」，意图落在订单域且属于信息类问题
- **THEN** 系统在生成回答前执行知识库检索，命中的文档随回复下发

#### Scenario: 工具事实问题

- **WHEN** 用户问「我的余额还有多少」，问题只依赖账户数据
- **THEN** 系统仍调用工具作答，同时允许已预取的知识库结果作为政策补充，二者并存

#### Scenario: 检索无结果

- **WHEN** 信息类问题检索后没有任何候选
- **THEN** 系统按无依据规则降级，而不是编造一段政策说明

#### Scenario: 问句未命中信息题词表

- **WHEN** 用户以不含「怎么、规则、多久」等标记的说法提出可回答的政策问题，意图仍为 consultable
- **THEN** 系统照常预取知识库，不因词表未命中而跳过

#### Scenario: 同一轮重试

- **WHEN** 同一轮因超时或重试再次进入编排
- **THEN** 知识库只预取一次，不产生重复检索或重复模型调用

### Requirement: 检索跳过必须可观测

系统 SHALL 为每一轮记录是否预取知识库，以及未执行时的真实原因码（`pending_confirm`、`general_chat`、`service_unavailable`、`service_error` 等）；MUST NOT 出现原因缺失或未知占位。执行了检索但结果为空时，MUST 记为已检索且候选数为 0，使「未检索」与「检索了但没命中」可区分。

#### Scenario: 未检索

- **WHEN** 某轮没有执行知识库检索
- **THEN** 观测记录中能读到未检索的具体原因码

#### Scenario: 检索了但没命中

- **WHEN** 某轮执行了检索但结果为空
- **THEN** 观测记录区分于未检索，并记录候选数量为 0

#### Scenario: 跳过原因不得为空

- **WHEN** 任一提前返回路径跳过知识库预取
- **THEN** 该轮记录包含非空原因码，不出现缺失或 `?`

#### Scenario: 服务不可用

- **WHEN** 检索服务不可用或超时
- **THEN** 该轮记录 `service_unavailable` 或超时标记，回答继续走工具或澄清，不阻塞
