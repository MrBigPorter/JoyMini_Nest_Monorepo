# orders/after-sales Specification

## Purpose
规定订单取消、状态展示、退款申请与审核、拼团失败退款及完成状态等售后能力以系统当前可执行行为为准，知识库与 AI 不得承诺未实现的自助取消、自动完成、退货物流、品类排除或补偿券。

## Requirements

### Requirement: 订单状态与退款状态口径必须与系统定义一致

订单列表、详情、知识库与 AI 回答中的订单状态 SHALL 使用系统定义名称（Pending、Processing、Paid、Cancelled、Refunded、Waiting for Group、Ready to Ship、Shipped、Completed），退款状态 SHALL 使用 No refund、Refunding、Refunded、Refund failed。系统 MUST NOT 被描述为存在 Delivered 状态、7 天自动完成、用户确认收货、评价或自助取消操作，除非有对应可执行接口。拼团失败或过期时订单 MUST 被自动取消并退款。

#### Scenario: 状态展示与系统定义一致

- **WHEN** 订单列表或详情返回订单状态与退款状态
- **THEN** 知识库与 AI 使用的状态名称与系统定义一致，不出现 Delivered 或不存在的退款状态

#### Scenario: 自动完成与确认收货

- **WHEN** 用户或文档询问订单何时完成、如何确认收货或评价
- **THEN** 不得承诺固定天数自动完成或用户确认收货/评价操作，说明以 App 当前显示状态为准并提供联系客服路径

#### Scenario: 拼团失败自动取消并退款

- **WHEN** 拼团到期失败或过期
- **THEN** 该团未退款的已支付订单被标记为 Cancelled 且退款状态为 Refunded，并退回现金/金币额度

### Requirement: 退款申请与审核必须按可执行条件与结果描述

退款申请 SHALL 仅允许订单归属用户、支付状态为已支付（Paid）、订单状态为 Paid 且退款状态为 No refund 的订单提交；提交后退款状态 MUST 变为 Refunding 并记录原因。管理端审核通过后余额支付订单 MUST 标记为 Refunded；审核拒绝 MUST 将退款状态置为 Refund failed、记录拒绝原因且订单保持 Paid。知识库与 AI MUST NOT 承诺退货物流、退货面单、退货运费承担、30 天退货窗口、品类排除、延迟补偿券、固定审核/退款时长或未实现的支付方式退款表。

#### Scenario: 符合条件的退款申请

- **WHEN** 用户对已支付且订单状态为 Paid、尚未申请退款的本人订单提交退款原因
- **THEN** 系统记录原因并将退款状态改为 Refunding

#### Scenario: 不符合条件的退款申请

- **WHEN** 订单未支付、订单状态不是 Paid，或已有进行中/已完成的退款申请
- **THEN** 系统拒绝退款申请，不改变订单与退款状态

#### Scenario: 退款审核拒绝

- **WHEN** 管理端拒绝处于 Refunding 的退款申请并给出原因
- **THEN** 订单退款状态变为 Refund failed、记录拒绝原因，订单状态保持 Paid

#### Scenario: 未实现的售后承诺不得出现

- **WHEN** 知识库或 AI 描述退货、退款或售后流程
- **THEN** 不得出现固定退货天数、退货面单/取件/运费承担、品类排除、延迟补偿券、固定审核或退款工作日以及自助取消/确认收货操作

### Requirement: 订单售后知识文档必须可治理且不写死未实现承诺

订单管理与售后文档 SHALL 在 frontmatter 声明 owner、effectiveDate 与 truthType；只描述当前可执行流程与真实状态，缺少自助能力时 MUST 引导联系客服或以 App 显示为准。一致性测试 MUST 拦截旧状态名、固定时效、退货物流/补偿承诺与写死的支付渠道或金额。

#### Scenario: 治理元数据完整

- **WHEN** 加载订单管理、退款政策、退货物流 FAQ 与订单排障文档
- **THEN** 每篇 frontmatter 均包含 owner、effectiveDate 与 truthType，且 truthType 为 policy 或 faq

#### Scenario: 旧承诺与动态数值被拦截

- **WHEN** 一致性测试扫描订单售后文档
- **THEN** 出现 7 天自动完成、Delivered、30 天退货、24–48 小时审核、5 工作日退款、10% 补偿券、退货面单、固定金额或固定支付渠道清单时测试失败

### Requirement: 订单 AI 回答必须基于工具返回字段与真实状态

订单 AI 回答 SHALL 只引用订单工具实际返回的字段与状态；MUST NOT 编造工具未返回的 trackingNumber、shippingAddress、Delivered 等字段，也 MUST NOT 声称已执行取消、确认收货或退款审核。涉及售后政策时 MUST 以知识库或工具结果为依据；工具失败时 MUST 如实说明无法查询并给出核实路径。

#### Scenario: 订单详情摘要

- **WHEN** 用户询问订单详情，工具返回订单号、实付金额、订单状态、退款状态、商品或拼团信息
- **THEN** 回答只呈现工具返回的字段与真实状态，不补写物流或收货地址

#### Scenario: 查询物流或取消订单

- **WHEN** 用户询问物流跟踪或要求取消订单，而工具没有返回物流字段且系统无自助取消接口
- **THEN** 回答说明当前无法通过该工具获取物流字段或无自助取消操作，引导查看 App 或联系客服

#### Scenario: 工具失败

- **WHEN** 订单工具调用失败或找不到订单
- **THEN** 回答如实说明无法查询及可能原因，不编造订单信息或售后结果
