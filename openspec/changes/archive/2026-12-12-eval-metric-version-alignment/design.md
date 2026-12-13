# Design

## Context

动机见 `proposal.md`。当前实现的事实：

- 指标口径的文本真源是 `tools/eval/e2e/METRICS.md`，代码真源是 `tools/eval/e2e/metrics-spec.mjs` 的 `METRIC_SPEC_VERSION = 4`；服务端 `CURRENT_METRIC_SPEC_VERSION` 停在 `'3'`，用于基线登记与跨运行比较。
- `judgeAgreement` 已在代码里分成两层：每例由判定服务计算（多数票 / 成功次数），运行汇总由 harness 计算（全票一致用例 / ≥2 次成功用例），但契约正文只写了第三层含义，导致同名两义。
- 本地库现有 8 条 EXTERNAL 全量 run，`metric_spec_version` 均为 `3`，无基线；当前 harness 新跑出的 run 为 `4`，即「老 run 能登记、新 run 不能登记」。

## Goals / Non-Goals

**Goals**

- 让服务端接受版本与 harness / 口径文本一致，新外部 run 可登记基线。
- 把每例与运行汇总两层 `judgeAgreement` 的定义写进契约，并保证门槛只用汇总层。
- 用可执行检查防止版本再次漂移。

**Non-Goals**

- 不引入共享运行时包或新依赖。
- 不重命名任何持久化字段或接口字段。
- 不迁移、重算或改写历史 run。
- 不改判官输入、prompt、模型、schema。

## Decisions

### D1 版本真源：harness 常量权威，服务端镜像，测试锁死

`metrics-spec.mjs` 的 `METRIC_SPEC_VERSION` 为权威值（`METRICS.md` 标题同步该值），服务端 `CURRENT_METRIC_SPEC_VERSION` 必须是同一字符串。新增一个 harness 测试，直接读取服务端源码里的常量并与 `METRIC_SPEC_VERSION` 比较，不等即失败。

- 备选 A：抽到 `packages/shared`。否决——服务端经 `dist` 解析，harness 是独立 ESM，需要额外构建与导出，I0 成本远超收益。
- 备选 B：harness 启动时从管理端 API 读取当前版本。否决——把离线评测绑到 API 可用性，且外部 runner 未必有管理端凭证。
- 备选 C：只改常量、不加检查。否决——这正是本次漂移的成因。

### D2 两层同名靠作用域区分，不改字段名

保留每例 `judgeAgreement` 与运行汇总 `judgeAgreement` 两个字段名，在契约里按作用域分别定义；运行汇总只由 harness 计算并写入 `AiEvalRun.summary`，基线门槛只读汇总值。

- 备选：把每例字段改名为 `judgeMajorityShare`。否决——牵动判定结果、报告与既有 run 的读取路径，收益只是命名，且破坏兼容。
- 备选：只保留汇总、删掉每例值。否决——逐例值用于定位分歧用例，是诊断入口。

### D3 历史 run 只读，不迁移、不重算

版本不一致的 run 仍可查看，但登记基线与并排比较被拒绝，原因可读。不做数据回填：重算会把「换了口径」伪装成「质量变化」。

### D4 两个校验点共享同一常量

`promoteRun` 与 `run-evidence.util.ts` 都直接比较 `CURRENT_METRIC_SPEC_VERSION`；本次只把常量改为 `'4'`，不新增抽象。两边都引用同一导出值，漂移风险来自常量本身，新增包装函数不会降低风险。

### D5 测试落点

- 服务端 Jest：更新既有夹具与断言到 `'4'`；新增「v4 可登记 / v3 被拒且原因可读」用例。
- harness `node --test`：新增版本一致性检查；补充汇总层用例——全票一致 + 2:1 + 平票 → `1/3`，仅 1 次成功的用例不进分母；每例 2:1 → `0.67`。

## Risks / Trade-offs

- **版本检查读源码文本，格式变化会误伤** → 匹配范围收窄到常量声明行；失败信息直接打印两端实际值。
- **提升到 `4` 后，现存 8 条 v3 run 不可再登记基线** → 符合「旧版本只读」契约；部署前在各环境跑一次只读统计确认数量，并在变更记录中写明需要新跑一轮 v4 才能建立基线。
- **若线上存在 v3 基线，新 v4 run 将无法与它比较** → 这是正确行为；按既有流程重新登记一条 v4 基线，不提供自动跨版本比较。
- **两层同名仍可能被误读** → 在 `METRICS.md` 的两处定义旁明确标注「每例」与「运行汇总」，并在报告中保持现有标签「全票一致 / ≥2 次成功的用例」。

## Migration Plan

1. 服务端常量 `'3'` → `'4'`，同步更新夹具与断言。
2. 新增 harness 版本一致性测试与汇总层用例。
3. 本地只读核对：`SELECT mode, metric_spec_version, scope, is_baseline, count(*) FROM ai_eval_runs GROUP BY 1,2,3,4`，确认旧版本 run 数量并记录。
4. 回滚：把常量改回 `'3'` 即可，无 schema 与数据变更；已用 v4 登记的基线不会被自动撤销，按既有基线流程重新登记。

## Open Questions

无。
