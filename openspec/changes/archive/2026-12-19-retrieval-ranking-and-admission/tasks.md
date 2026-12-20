# Tasks

## 1. OpenSpec 与配置

- [x] 1.1 登记 `retrieval-ranking-and-admission` change 与 spec delta。
- [x] 1.2 在 `ai-config.registry.ts` 注册 `retrieval.lexicalGuarantee.enabled`（默认 true）与 `retrieval.lexicalGuarantee.maxExtra`（默认 1，范围 0–2）。验证：配置注册类型/单测通过。

## 2. 排序信号与章节匹配

- [x] 2.1 `rerank` 文档文本加入 `keywords`。验证：单测断言 rerank documents 包含 keywords。
- [x] 2.2 `expandSelectedDocuments` 接收 `queryVariants`；`sectionRelevance` 使用原问句+变体词项、轻量英文词形归一，并纳入章节正文（标题/路径/摘要权重更高）。验证：单测覆盖 `Shipping Timeline` 扩展与原有章节扩展测试。

## 3. 最终入选保底与观测

- [x] 3.1 实现 `keep-top-k + keywords/title 保底` 入选，新增 `selection` debug 字段并写入 trace。验证：单测覆盖保底入选、开关关闭回退、门卫拒绝时不保底。
- [x] 3.2 更新 `rag-retrieval.service.spec.ts` 既有断言并补新用例。

## 4. 验证

- [x] 4.1 `yarn jest src/client/ai-customer/knowledge/rag-retrieval.service.spec.ts` 与 `yarn workspace @lucky/api tsc --noEmit --pretty` 通过。
- [x] 4.2 本地检索 debug 重放三条问句（`answerTopK=3`），确认 `shipping-policy` 入选及章节扩展。
- [x] 4.3 本地 read 定向 3 轮（12/12、11/12、12/12，`order_by_id` / `order_logistics` 3/3 通过）+ knowledge 全量 1 轮（198/198 完成；Hit@3 92.2%、answerCompleteness 95.5%，剩余 incomplete 分诊为回答模型输出差异，检索引用文档与上轮一致）。
