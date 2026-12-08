# Proposal

## Why

用户改口的信号目前只作用于当次合并，既不落库也不聚合，运营无法回答「近 7 天记忆被纠正多少次、哪些 key 最不稳定」。记忆 v2 已具备纠正识别与事件历史，补上这一层即可形成线上质量闭环，成本低且直接支撑企业侧的可观测要求。

## What Changes

- 记忆事件增加只读标注：用户纠正触发的 UPDATE/DELETE 事件记录 `reason='correction'`，不回填历史事件，不改变事件既有字段与隐私边界。
- 新增管理端只读聚合查询：按时间范围返回事件总数、各动作计数、纠正生效数与 Top keys，可选按天分桶；不返回记忆值或用户原文。
- 管理端记忆页顶部展示近 7 天质量卡片；单条记忆的变更历史对纠正事件标注「用户纠正」。
- 数据库增量：`ai_memory_events` 增加 nullable `reason` 列，无索引、无回填。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `ai-customer/agent-memory`: 新增「用户纠正必须留下可聚合的质量信号」要求，规定纠正事件的 reason 标注与隐私边界。
- `admin-ai/memory-admin`: 新增「记忆质量必须可聚合查看」要求，规定聚合查询、权限、空态、参数边界与管理端展示。

## Impact

- API：`admin/ai-memory` 增加统计接口；`common/ai/ai-memory` 的事件写入携带 reason。
- DB：`ai_memory_events` 新增 nullable `reason VARCHAR(32)`，迁移为增量、兼容旧数据。
- Admin：`ai-ops/memory` 页面新增只读卡片；变更历史抽屉新增纠正标签；API 客户端与类型同步。
- 测试：服务单测、统计 e2e、管理端页面与抽屉测试。
- 不涉及：Flutter、生产部署、CI/workflow、env 文件、完整看板/告警/导出、PII 处理。
