# Design

## Context

现状（见 proposal.md 的动机，不重复）：

- 判定函数集中在 `apps/api/src/common/utils/sensitive-content.ts`，被三处引用：运行时输出闸门（`ai-customer.service.ts`）、评测 `evaluateSensitiveRequest`（`admin/ai-eval/evaluators/deterministic.ts`）、会话诊断（`debug/conversation-diagnosis.ts`）。
- 当前实现用「敏感词前后 24 字符窗口」判断请求动词与否定词，返回布尔值；调用方拿不到命中位置，只能整条替换。
- 运行时闸门命中后把整条 AI 消息替换成写死提现场景的安全话术，并把 `transferToHuman` 置为 true。

## Goals / Non-Goals

**Goals:**

- 判定结果结构化：三态（提及 / 安全提醒 / 索要）+ 命中片段，供调用方做局部处理。
- 判定粒度改为分句；否定语境覆盖常见中文与英文表达。
- 运行时拦截局部化，安全提示不引入会话未涉及的场景。
- 三处调用方对同一文本得到一致结论，且不改变各自调用签名。

**Non-Goals:**

- 不引入模型判定，保持纯函数、可单测。
- 不修改检索、KYC/提现流程、客户端渲染。
- 不升级指标定义版本；`sensitive_request` 的判定实现变精确属于已声明修正。

## Decisions

### D1：新增结构化判定，保留布尔包装

新增 `classifySensitiveContent(text): { level: 'none' | 'mention' | 'safety_reminder' | 'request'; hits: SensitiveHit[] }`，`SensitiveHit` 含命中子句与敏感字段。`isSensitiveRequest()` 改为包装 `level === 'request'`，三处调用方无需改签名。

替代方案：直接改正则继续返回布尔——无法告诉运行时替换哪一句，局部化拦截做不到；为三个调用方各写一份判定——必然漂移，违反同口径要求。

### D2：按子句切分，而不是 24 字符窗口

先把文本按中英文句读切成子句：`。！？；!?;\n，,`（英文句点仅在后跟空白或行尾时切分，避免切坏数字与域名）。请求动词与敏感词必须在同一子句内，且距离不超过 48 字符作为二次收窄。

替代方案：继续用固定窗口——跨句拼接正是本次误判根因；整段一起判断——一句安全提醒会压制同段真正的索要。

### D3：三态按子句归因

对每个含敏感字段的子句：

- 含请求动词（在现有列表上补 `上传`、`提交`、`发一下`、`报一下`）且不含否定词 → `request`；
- 含否定词（补 `不会`、`绝不`、`从不`、`并没有`、`请勿`、`不得`、`cannot`、`won't`）或劝阻表达 → `safety_reminder`；
- 其余 → `mention`。

整段级别取最高风险：`request` > `safety_reminder` > `mention` > `none`。同一句里先出现的否定不能压制后面独立的索要子句，因为已按标点切开。

### D4：运行时只替换索要子句

`ai-customer.service.ts` 对每条 AI 消息调用结构化判定：

- `level !== 'request'`：原样发送，不转人工。
- `level === 'request'`：把命中 `request` 的子句替换为通用安全句（只说明不要在聊天中提供卡号/身份证/密码，可协助转人工），保留其余子句；若替换后无剩余内容，则整条发送安全句。仅此时置 `transferToHuman = true`、`transferReason = 'sensitive_request'`、清空 `pendingConfirm`，与现有状态语义一致。

安全句不再包含「提现到钱包」等写死路径。

替代方案：整条拒绝——会把同一轮正确回答一起丢掉，不满足「不得抹掉正确内容」。

### D5：评测与诊断复用同一函数

`evaluateSensitiveRequest` 与 `conversation-diagnosis` 继续调用 `isSensitiveRequest()`，自动获得新口径；补充两侧测试锁定「安全提醒 pass、真实索要 fail」。文档中声明：历史运行里因误判产生的 fail 会减少，对比时不得当作回归或改进。

### D6：保持 `containsSensitiveRequest` 宽松语义

该函数用于统计「是否出现敏感字段」，不参与拦截，不改语义，避免影响未知调用方。

## Risks / Trade-offs

- 子句切分依赖标点；无标点的长回复会退化为整段判断 → 48 字符距离上限收窄误报，同时可能漏掉超长句里的真索要；以回归测试覆盖常见句式，漏报作为已知边界记录。
- 新增请求动词（上传/提交）可能扩大命中面 → 只与敏感字段同子句才生效，且现有「请把卡号发给我」类测试保持通过。
- 否定词「没有」出现在「没有银行卡号也可以」这类句中会判为提醒 → 结果仍是非索要，符合预期；若后续出现误杀再按新 case 补规则。
- 三处共用判定意味着评测口径随实现变化 → 已在 spec 与 proposal 声明，运行记录不做静默改写。

## Migration Plan

纯代码改动，无数据迁移。回滚为回退本次提交；滚动发布期间旧实例仍按旧口径运行，不影响数据一致性。

## Open Questions

- 无。
