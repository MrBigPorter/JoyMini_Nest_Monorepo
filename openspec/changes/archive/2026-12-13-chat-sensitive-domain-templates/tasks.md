# Tasks

## 1. 模板结构与配置注册

- [x] 1.1 新增 `apps/api/src/common/ai/sensitive-domain-reply-schema.ts`：定义 `SensitiveDomainReplyConfig` 结构、默认 zh/en 模板（覆盖 `kyc_face_verification` / `kyc_document_upload` / `withdrawal_guide`）与归一化 `normalizeSensitiveDomainReplyConfig`（拒绝空模板、未知 key、缺 zh 或 en 的条目）；补单测，验证缺语言、未知 key、非空校验各返回拒绝及原因 [Req: 模板语言必须与问句一致]
- [x] 1.2 在 `ai-config.registry.ts` 注册 `support.sensitiveDomainReplies`（`json`，`validate` 指向归一化函数，`runtime` 生效）与 `switches.sensitiveDomainRepliesEnabled`（`boolean`，默认 `true`，env `AI_SENSITIVE_DOMAIN_REPLIES_ENABLED`）；补注册表单测，验证默认值可被 `getAiConfig` 读出、非法 JSON 写入被拒绝 [Req: 敏感业务域引导必须由确定性模板产生]

## 2. 选择与渲染

- [x] 2.1 新增 `apps/api/src/client/ai-customer/graph/nodes/orchestrator-utils/sensitive-domain-replies.ts`：实现 `selectSensitiveDomainReply`（开关、语言、信息类问句、`pendingConfirm` 为空、意图/标签 + 主题关键词四层命中）与 `renderSensitiveDomainReply`（替换 `{kycStatus}` / `{entryPath}`，缺失时移除占位）；补单测覆盖命中三场景、动作请求排除、`mixed`/`unknown` 语言排除 [Req: 敏感业务域引导必须由确定性模板产生]
- [x] 2.2 补单测：命中模板文本 MUST NOT 触发 `isSensitiveRequest`，且不含索要措辞；覆盖 zh 问句取 zh 模板、en 问句取 en 模板 [Req: 模板语言必须与问句一致]
- [x] 2.3 补单测：开关关闭、无匹配模板、第三种语言、配置缺失/校验失败、渲染异常五条路径均返回 `null` [Req: 模板不可用时必须回退既有路径]

## 3. 编排出口接线

- [x] 3.1 在 `orchestrator.node.ts` 转人工/咨询式分支之后、`resolveExecutionOrder` 派发之前插入模板出口：命中直接返回 `AIMessage`，显式带回 `transferToHuman: false`、`pendingConfirm: null`、`flowState`、`promptBinding`（`name: 'sensitive_domain_template'`, `source: 'code'`），并 `emitStage('intent', { fallback: 'sensitive_domain_template' })` [Req: 敏感业务域引导必须由确定性模板产生]
- [x] 3.2 在 `orchestrator.node.spec.ts` 补用例：人脸识别 / 证件上传 / 提现引导问句返回模板文本且不进入 agent 流水线；开关关闭与无模板时走原路径，返回结构与改动前一致 [Req: 模板不可用时必须回退既有路径]

## 4. 验证

- [x] 4.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 与受影响 Jest 套件（sensitive-domain-reply-schema、ai-config registry、orchestrator、sensitive-content），验证全绿 [Req: 敏感业务域引导必须由确定性模板产生]
- [x] 4.2 定向对话验证：本地后端重启后发送三条引导问句与一条英文问句，确认返回模板、不转人工、不出现索要措辞；关闭开关后再发同类问句，确认走 agent 且行为与改动前一致 [Req: 模板不可用时必须回退既有路径]

## Workflow follow-up

- 实现与验证通过后执行 `openspec archive chat-sensitive-domain-templates` 同步主 spec。
- 全量 e2e 回归放在新 UTC 日配额恢复后，与 C1/C2 基线 per-case 对比。
