# Proposal

## Why

本地对 admin AI 全链路做了结果导向审计，发现「链路能跑」不等于「结果可信」：重跑同一窗口后，旧事件、旧告警和空簇继续可见；告警在当日值低于基线时仍写「高于近 7 天基线」；改造前的 EXTERNAL 运行有判官失败却显示「判官正常」；工作表标注模式静默忽略 `traffic`；运行元数据丢失操作人且排除计数口径混乱；新指标维度在页面直出内部 code。运营会据此做出错误判断，因此先修结果一致性，再谈新功能。

## What Changes

- **窗口重跑改为对账**：重跑后，本轮不再产生的事件、不再满足条件的告警、已无事件的聚类不得继续以原状态可见；运行记录记录本次操作人。
- **告警规则修正**：仅在当日值显著高于近 7 天基线且达到最小绝对水位时告警；低于基线不得产生「高于」告警；文案与判定方向一致；重跑后不满足即撤销。
- **排除计数语义明确**：`excludedAcceptance.events` 表示因验收流量被移除的事件数，另记 `draftsFiltered` 区分「本轮草稿被过滤」。
- **历史运行判官状态推断**：改造前的 EXTERNAL 运行缺少 `judgeUnavailable` 时，按 `judgeError>0` 且 `judged=0` 判为「未记录」，不得显示「判官正常」或 `0/0`。
- **指标维度可读**：分析页把 `INTENT_CLASS` / `INTENT` 内部 code 映射为中文标签。
- **标注队列流量过滤补齐**：工作表模式与生产模式一样遵守 `traffic`（按行 `source` 过滤）；该修复归入进行中的 `annotation-production-queue` 收尾任务，不在本 change 的 delta 内。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `admin-ai/problem-analysis`: 新增「窗口重跑必须清除不再成立的结果」「告警只在指标确实高于基线时产生」两条要求。
- `admin-ai/quality-console`: 「管理端页面必须如实呈现失败、禁用与未知」追加历史 EXTERNAL 运行判官状态场景。

## Impact

- API：`apps/api/src/admin/ai-analysis/ai-analysis.service.ts`（重跑对账、告警规则与撤销、簇列表/建回归守卫、run metadata）。
- 前端：`apps/admin-next/src/lib/ai-ops-eval.ts`（旧运行判官状态）、`apps/admin-next/src/app/(dashboard)/ai-ops/analysis/page.tsx`（维度标签与告警展示）。
- 标注：`apps/api/src/admin/ai-eval/annotation-queue.service.ts`（工作表 traffic，归入进行中的 annotation change）。
- 测试：ai-analysis / ai-ops-eval / annotation-queue 单测与 batch5 e2e；本地窗口重跑验收。
- 不改 schema、不改 env/config/workflow、不回填历史窗口。

### 范围外

- `ai-ops-snapshot` 的 acceptance 隔离（另开 change）。
- `problem_rate` 分子/分母人群重构（本次只保证告警不再误报，口径问题另开 change）。
- 历史窗口回填、历史告警迁移。
