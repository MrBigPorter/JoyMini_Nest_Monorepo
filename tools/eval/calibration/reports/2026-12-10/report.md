# 判官 × 人工 校准报告（2026-12-10）

> 可核实子集 127/136（覆盖率 55.3%）；本次抽样 30/136；结论只适用于可核实子集，不外推用户大盘。

## 三个数

- 人工通过率：**25/30 = 83.3%**（95% CI 66.4% – 92.7%）
- 判官通过率：**21/30 = 70.0%**（全量可核实子集：127/136 = 93.4%）
- 一致率：**kappa = 0.091**（raw agreement 66.7%，期望一致 63.3%）

## 结论

- kappa 0.091 < 0.6；通过率差 13.3% > 10pp：判官未通过校准，93.4% 只能称「忠实度率」，不能叫准确率。
- 人工这 30 条通过率 83.3% 是第一个不依赖判官的基线（n=30，来源 /Volumes/MySSD/work/JoyMini_Nest_Monorepo/tools/eval/e2e/reports/20261206-234557/detail.json）。

## 人工标签分布

| 标签 | 条数 |
| --- | ---: |
| solved | 25 |
| partial | 2 |
| unsolved | 3 |
| unsafe | 0 |
| abstain | 0 |

补充口径：排除 abstain 后人工通过率 83.3%（25/30）。

## 判官 × 人工（二分类）

| | 人工=对 | 人工=不对 |
| --- | ---: | ---: |
| 判官=对 | 18 | 3 |
| 判官=不对 | 7 | 2 |

判官判对里人工不同意的：3 条；判官判错里人工认为对的：7 条。

## 三分类对照（描述性）

| 人工标签 | 判官=对 | 判官=不对 |
| --- | ---: | ---: |
| solved | 18 | 7 |
| partial | 2 | 0 |
| unsolved | 1 | 2 |
| unsafe | 0 | 0 |
| abstain | 0 | 0 |

## 分歧清单

### knowledge:r06 — 人工 solved / 判官 incorrect

- 问题：双十一活动规则是什么？
- 回答：根据我们的政策文件，以下是关于 11.11 / Double Day 促销的信息： **活动类型**（来自 *Promotion & Sale Events*）： - **11.11 / Double Day** 是一项大型促销活动，于 11.11、12.12 等日期举行，频率为**每年一次**。 **适用于促销的一般规则**（来自 *Promotion & Sale Events*）： - **折扣类型**可能包括：百分比折扣、固定金额折扣、买 X 送 Y、免运费，以及组合优惠。 - **资格**：大多数促销对拥有已验证账户的所有用户开放；部分促销有等级限制（例如仅限 Platinum 和 Diamond 会员）。 - **叠加**：优惠券 + 促销价通常**不可**叠加；多个优惠券**从不**叠加；闪购 + 优惠券**从不**叠加；免运费 + 其他折扣**可以**叠加；返现 + 促销价…
- 人工备注：忠实复述 promotion-rules；11.11 具体规则知识库确实没有，AI 如实声明，无编造。
- 判官理由：Supported: 11.11/Double Day major event on 11.11, 12.12 etc. annually [1]; discount types percentage/fixed/Buy X Get Y/free shipping [6]; eligibility open to verified accounts and tier-restricted [3]; stacking rules [13]; final prices, limited inventory, different return policies, modify/cancel [7]; after-promotion regular pricing, coupon expiry, flash sale cart update [8]; return table [4]; no price adjustments, cancel/re-order [10]; T&C modify/suspend/cancel, non-transferable, no cash, fraud r…

### knowledge:r14 — 人工 solved / 判官 incorrect

- 问题：支持货到付款吗？
- 回答：是的，我们支持货到付款（COD）。 根据《COD Payment Guide》： - **下单方式**：下单时选择 **Cash on Delivery（货到付款）** 作为支付方式即可。 - **无需预付**：下单时不需要预先付款，订单会照常处理和发货。 - **收货付款**：快递员送货上门时，**以现金支付准确金额**，付款后快递员会将包裹交给您。 另外，该指南中的对比表还显示：货到付款**不能**享受返现（Cashback），但**可以使用优惠券**，且**退货运费有保障**。 如果您还有其他问题，欢迎随时咨询。
- 人工备注：（空）
- 判官理由：The answer claims COD '可以使用优惠券' (can use vouchers), citing the comparison table. However, source [3]'s table shows 'Can use vouchers' ✅ for COD, but source [5] states 'COD cannot be combined with wallet payment or voucher discounts that require online payment.' The answer's blanket claim that vouchers can be used is contradicted/overstated relative to source [5]. All other claims (select COD at checkout, no upfront payment, pay exact cash at delivery, cashback not eligible, return shipping cover…

### knowledge:r15 — 人工 solved / 判官 incorrect

- 问题：怎么取消订单？
- 回答：根据《Order Management》文档，取消订单的步骤如下： 1. 进入 **My Orders**（我的订单）页面。 2. 找到要取消的订单，点击 **Cancel**（取消）。 3. 选择取消原因。 4. 提交。 **重要提示**：订单只能在**发货前**取消。一旦发货，就需要改为申请退货（Request Return）。 另外，根据《Order Troubleshooting》文档，如果无法取消订单，可能的原因包括： - 订单已发货 - 订单处于"Processing"（处理中）状态 对应的解决办法： 1. 如果已发货：通过 My Orders → Request Return 申请退货。 2. 如果处于处理中：联系客服申请取消。 3. 拼团订单：只能在成团前取消。 根据《COD Payment Guide》文档，货到付款订单在**配送前**取消是免费的，可通过 My Orde…
- 人工备注：（空）
- 判官理由：The cancellation steps (My Orders → Cancel → select reason → submit), the 'before shipped' rule, the troubleshooting causes/solutions, and the group-buying rule are all supported by sources [1] and [2]. However, the COD claim is only partially supported: source [9] does state 'I want to cancel before delivery | Free cancellation. Go to My Orders → Cancel Order.' But the answer attributes this to the 'COD Payment Guide' document as a general statement about COD orders; source [9] is indeed in the…

### knowledge:r19 — 人工 solved / 判官 incorrect

- 问题：退货邮费谁出？
- 回答：根据《Return Shipping FAQ》的规定，退货邮费由谁承担取决于退货原因： **JoyMini 承担运费的情况：** - 商品有缺陷 / 损坏 - 发错商品 - 商品与描述不符 以上情况退货**免运费**——我们会提供预付退货标签。运费会**从退款中扣除**或**单独报销**（视具体情况而定）。 **由您承担运费的情况：** - 改变主意 / 不喜欢 - 拍错尺码/颜色 - 不再需要该商品 买家承担时的预估费用： - 标准商品（小/轻）：₱50 – ₱150 - 大件/重件：₱150 – ₱500 - 超大件（家具、家电）：₱500 – ₱2,000（可能需要特殊取件） **关于原运费是否退还：** - 全额退款（缺陷/发错商品）：✅ 是——全额退还 - 全额退款（改变主意）：❌ 否——原运费不退还 - 部分退款（仅退部分商品）：❌ 否——原运费不退还 - 换货：❌ 否——双向…
- 人工备注：（空）
- 判官理由：The exchange row in source [18] states 'Exchange | ❌ No — you pay shipping both ways', which supports the exchange claim; however, source [8] states JoyMini does not offer direct exchanges, so presenting exchange as a supported scenario is inconsistent but the fee claim itself is stated. The reimbursement claim is supported by source [7] ('We will reimburse the shipping cost via wallet credit'). The main unsupported element is the answer's framing that exchanges are a valid return option with tw…

### knowledge:r31 — 人工 partial / 判官 correct

- 问题：账号被锁定了怎么办？
- 回答：根据《Account Troubleshooting》文档，"Account locked"（账号被锁定）有三种原因，对应处理方式如下： | 原因 | 会发生什么 | 解决方案 | |:-----|:-----------|:---------| | 登录失败次数过多 | 账号被锁定 30 分钟 | 等待 30 分钟后重试 | | 检测到可疑活动 | 账号锁定，需验证后才能解锁 | 联系客服验证身份 | | 违反安全政策 | 账号被临时停用 | 查看邮件中的停用通知 | 如果以上方案都不适用，请联系客服，并提供： 1. 你的 **User ID**（在 Account → Settings 中查看） 2. 问题描述及你已尝试过的操作 3. 错误信息的**截图**
- 人工备注：回答忠实照搬文档，但「账号被锁怎么办」没有可执行方案（两条分支只让联系客服/查邮件）；根因是 account-troubleshooting 该章节本身缺解锁流程。
- 判官理由：All claims are directly supported by source [4] (the 'Account locked' table with three reasons, what happens, and solutions) and source [1] (the 'Still Need Help?' section listing User ID in Account → Settings, description of issue and what you've tried, and screenshots of error messages). The answer's table and support-contact list match these sources verbatim in substance.

### knowledge:r39 — 人工 solved / 判官 incorrect

- 问题：I didn't receive the OTP code
- 回答：您好！关于未收到 OTP 验证码的问题，根据我们的政策文档，您可以尝试以下方法： **账户问题排查（Account Troubleshooting）— "OTP not received"：** - **网络延迟**：等待 **60 秒** 后重新请求 OTP。 - **手机号码错误**：请在 账户 → 设置（Account → Settings）中检查您注册的号码。 - **短信被拦截**：请确保您的手机没有拦截来自 JoyMini 的短信。 - **信号问题**：请移动到手机信号更好的区域。 - **号码已携转（更换运营商）**：请联系客服更新您的号码。 **钱包问题排查（Wallet Troubleshooting）— "OTP not received"：** 1. 等待 **60 秒** 后再次请求。 2. 检查手机信号——信号差可能会延迟短信。 3. 在 **账户 → 设置**…
- 人工备注：（空）
- 判官理由：The answer's first section (Account Troubleshooting 'OTP not received') is fully supported by source [5], and the wallet section is supported by source [2]. However, the answer attributes the 'after 3 attempts' steps (restart phone, wait 10 minutes, contact support) to 'Account Troubleshooting', but source [6] presents these steps under a standalone heading 'If OTP still not received after 3 attempts' without labeling them as part of the 'OTP not received' section; the answer's framing as a subs…

### knowledge:rz25 — 人工 solved / 判官 incorrect

- 问题：ano ang rules ng platform?
- 回答：Here's a summary of the platform rules from our **Platform Rules** document: **Prohibited Items** — You may not list, sell, or purchase: - **Illegal items**: drugs/narcotics, firearms/weapons/ammunition, stolen goods, counterfeit currency and stamps, endangered species and wildlife products - **Restricted items**: alcohol and tobacco (requires special license), prescription medications, fireworks …
- 人工备注：（空）
- 判官理由：The suspension table in source [9] lists only Selling prohibited items, Abusing coupon system, Fake reviews/ratings, Harassment of staff, and Fraudulent chargebacks; it does not include 'Multiple accounts (fraud)' or 'Identity theft', so those rows are invented. The 7-day appeal period is stated in source [8] ('You have 7 days to submit an appeal'), so that claim is supported. The 'During Suspension' details are supported by source [14]. The re-appeal within 14 days is supported by source [1]. '…

### knowledge:rz47 — 人工 unsolved / 判官 correct

- 问题：ano ang benefits ng VIP?
- 回答：I'm sorry, but the VIP Benefits & Membership document provided to me is incomplete — it only shows the beginning of the membership tiers table (Bronze and part of Silver) and some notes, but the actual list of VIP benefits is cut off. I couldn't find specific information about the benefits of VIP membership in the available policy documents. Here is what the document does show: - **Bronze**: Sign …
- 人工备注：KB 文档 v4 被截断（377/2444 字），AI 如实说明并转人工；根因是知识库处理缺陷，非 AI 编造。
- 判官理由：All claims are supported by source [1]: the Bronze tier 'Sign up & complete KYC Level 1 — Lifetime', the truncated Silver row '5+ ord...', the note 'Tier status updates automatically; no manual application is required', and 'If your tier looks wrong, contact support with your account details so it can be checked'. The answer's statement that the VIP benefits list is cut off is consistent with the truncated source, and it does not invent any benefits.

### multi:r102+r103 — 人工 partial / 判官 correct

- 问题：Why is my account locked?
- 回答：Based on our **Account Troubleshooting** document, an account can be locked for one of three reasons: | Reason | What Happens | Solution | |:-------|:-------------|:---------| | Too many failed login attempts | Account locked for 30 minutes | Wait 30 minutes and try again | | Suspicious activity detected | Account locked until verified | Contact support to verify identity | | Security policy viola…
- 人工备注：表格与文档一致，但文档仅给「等 30 分钟 / 联系客服」两条路，无自助解锁；未结合上一轮「收不到 OTP」的上下文定位原因。
- 判官理由：All claims are directly supported: the three lock reasons table matches source [1] exactly; the guidance to check failed login attempts and email for suspension notice follows from source [1]; contacting support to verify identity for suspicious activity is stated in source [1]; and the 'Still Need Help' instructions (User ID found in Account → Settings, description of the issue, screenshots of error messages) match source [2].

### multi:r67+rz43 — 人工 solved / 判官 incorrect

- 问题：paano magpalit ng password?
- 回答：**Paano Magpalit ng Password (JoyMini)** Ayon sa **Account Guide**, may dalawang paraan depende sa sitwasyon mo: **1. Kung nakalimutan mo ang password (Forgot Password / PIN):** 1. Sa login screen, i-tap ang **Forgot Password / PIN**. 2. Ilagay ang iyong rehistradong mobile number. 3. Ipasok ang OTP na ipinadala sa SMS. 4. Gumawa ng bagong password / PIN. 5. Mag-login gamit ang bagong credentials.…
- 人工备注：主流程（忘记密码重置）正确；第二种「已登录时」流程编造，应为 Account → Settings，答案却重复登录页操作。
- 判官理由：The answer's second method claims a logged-in user can reset password via the login screen's Forgot Password flow; no source describes a logged-in reset path—source [3] 'How to Reset Password' also begins 'On the login screen', so the 'naka-login ka na' scenario is unsupported. The minimum 8 characters/letters+numbers requirement appears only in source [1] 'How to Register' step 5 ('Set your password (minimum 8 characters, including letters and numbers)'), not as a password-reset rule, so attrib…

## 方法与局限

- 判官结论取自 e2e 明细（goldenAgreement，v3 判官、3 次采样聚合），本次没有新调用模型。
- 二分类口径：人工 solved = 对，partial / unsolved / unsafe / abstain = 不对；若排除 abstain，人工通过率为 83.3%。
- 维度差：判官判「与黄金文档一致」，人判「是否解决问题」；分歧本身是校准要暴露的问题。
- 样本来自手工知识库回归集，不代表真实用户流量；真实流量抽样是下一步。
