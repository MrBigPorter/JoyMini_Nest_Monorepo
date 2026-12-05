# Proposal

## Why

发布证据门禁（`ai-truth-layer` 交付）已经校验了运行完成、语料指纹稳定、判官错误率与 codeSha，但没有把发布时的 `codeSha / kbVer / promptVer / indexVer` 四元组绑定到发布记录。结果是：证据证明的是「某次运行达标」，而不是「本次部署的代码 + 知识库 + 提示词 + 索引」这四样东西同时达标——版本漂移或版本不齐的发布仍可能放行。

## What Changes

- 新增「发布必须绑定完整版本清单」能力：每次发布生成并持久化 `codeSha + kbVer + promptVer + indexVer` 四元组，随发布证据返回
- 扩展发布证据校验：证据 MUST 携带版本清单，`codeSha` 以服务端健康检查返回值为准；清单缺失或与实际服务不一致时，advisory 报告不通过、enforce 阻断部署
- 版本读取失败（不可达 / 超时 / 缺字段）一律判定失败并给出原因，MUST NOT 跳过或填默认值
- 幂等：同一环境 + 同一 `codeSha` 重复发布，清单一致且不重复创建
- 回滚：回滚到缺少清单的旧版本允许，但发布记录 MUST 显式标记「清单缺失」，不得静默

## Capabilities

### New Capabilities

无。复用既有能力。

### Modified Capabilities

- `admin-ai/kb-regression`：
  - ADDED「发布必须绑定完整版本清单」
  - MODIFIED「发布证据必须可核验」（追加清单校验，保留全部既有场景）

## Impact

- 代码：发布证据生成与查询（`apps/api/src/admin/ai-eval/`）、健康检查版本标识；部署 workflow 的证据校验步骤
- API：证据端点返回体新增版本清单字段（向后兼容，不删既有字段）
- 存储：清单随发布记录持久化；若现有运行记录无法承载，需新增字段或表，在 `design.md` 单列并评审
- 依赖：不新增外部服务；版本来源全部复用已有只读查询
- 风险：enforce 模式下清单读取失败会阻断发布——预期行为，需在灰度前确认各环境版本查询可用
