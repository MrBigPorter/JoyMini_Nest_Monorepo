# Tasks

## 1. 后端写入契约：期望版本、幂等与审计

- [x] 1.1 为 evaluator 版本创建/激活/停用、规则追加版本、指派停用、用例更新增加可选 `expectedVersion` / `expectedCaseVersion`，事务内用对象级 advisory lock + 条件更新，冲突返回 409；验证：`eval-evaluator.service.spec.ts`、`eval-rule.service.spec.ts`、`ai-eval-dataset.service.spec.ts` 覆盖匹配成功、版本不匹配 409、未携带时保持旧行为。[Req: 配置写操作必须乐观并发且幂等]
- [x] 1.2 复制 evaluator 新版本按内容指纹幂等：指纹相同返回已有版本（`created=false`），显式 `force` 才新建；验证：service spec 覆盖重复复制只产生一个版本与 force 分支。[Req: Evaluator 编辑必须从模板复制且变更升版本]
- [x] 1.3 配置写服务在同一事务内调用 `AuditLogService.recordTx`（含操作者、目标、动作、改前/改后、原因），控制器标 `@Audit({ risk: 'high' })`；验证：spec 断言审计参数与「审计失败 → 配置回滚」。[Req: 配置写操作必须分级授权且与审计同事务]

## 2. 后端读取与运行快照

- [x] 2.1 `GET /admin/ai-eval/runs/:id` 增加 `pinnedVersions`：数据集版本号与 hash、映射版本、按本次 `EvalScore` 去重的判官版本（key/version/model/vendor/scoreType）；验证：dataset service spec 覆盖有分/无分两种运行，且不随当前激活版本变化。[Req: 运行与报告必须展示钉住的版本与模型]
- [x] 2.2 配置读取接口补齐 UI 所需形状：evaluator 列表含激活版本与历史版本、规则含当前/历史版本与指派启用状态、用例 versions 列表；验证：controller/service spec 断言字段存在且 VIEWER 可读。[Req: 评测配置管理端必须只以版本操作呈现]

## 3. 管理端基础与 Evaluator 配置面

- [x] 3.1 在 admin API 客户端与类型中补齐配置读写方法与权限判断；验证：客户端单测断言路径、方法与 VIEWER 只读判断。[Req: 评测配置管理端必须只以版本操作呈现]
- [x] 3.2 实现 Evaluator 列表、版本历史、复制为新版本、激活/回滚界面；激活版本不提供原地编辑入口；验证：组件测试断言复制/激活/回滚调用与历史版本渲染。[Req: Evaluator 编辑必须从模板复制且变更升版本]
- [x] 3.3 配置面补齐加载、空、错误与 403 状态：VIEWER 隐藏写按钮且接口 403 时有可读提示；验证：组件测试覆盖空列表、加载、403 三种状态。[Req: 配置写操作必须分级授权且与审计同事务]

## 4. 规则与指派配置面

- [x] 4.1 实现规则列表、当前/历史版本与指派启用/停用界面，停用后显示生效区间；验证：组件测试断言停用调用、状态文案与重复指派幂等展示。[Req: 规则与指派变更必须留版本与生效区间]

## 5. 数据集与用例配置面

- [x] 5.1 实现用例编辑表单（题干、expectedAnswer、标签、判分条件）、行级版本历史、软删与恢复；验证：组件测试断言保存调用、版本历史与恢复流程。[Req: 用例编辑必须保留预期答案并产生行级新版本]
- [x] 5.2 处理同数据集规范化题干重复：保存失败时表单显示冲突原因且不产生新版本；验证：组件测试覆盖重复题干错误分支。[Req: 用例编辑必须保留预期答案并产生行级新版本]

## 6. 运行详情与报告展示

- [x] 6.1 运行详情展示 `pinnedVersions`、判官模型、分数类型与模型间一致率，缺证据显示「不可计算」；验证：组件测试覆盖有版本/缺版本两种运行。[Req: 运行与报告必须展示钉住的版本与模型]
- [x] 6.2 harness `report.mjs` 在库内 summary 段展示钉住的数据集/判官版本与模型（字段缺失显示 `—`）；验证：`report.test.mjs` 覆盖有字段与缺字段两种输入。[Req: 运行与报告必须展示钉住的版本与模型]

## 7. 集成验证与文档

- [x] 7.1 跑全量回归：`yarn workspace @lucky/api tsc --noEmit --pretty`、`jest src/admin/ai-eval src/admin/rag`、admin-next 相关测试、`node --test tools/eval/e2e`；验证：全部通过并记录套件/用例数。[Req: 配置写操作必须乐观并发且幂等]
- [x] 7.2 更新 `tools/eval/e2e/README.md` 与 `docs/AI-joymini/132-AI模块配置面全景对齐与迭代.md` 的 I4 章节：说明管理端启用方式、回滚与审计、409 语义；验证：文档中的命令/字段名与实现一致，`openspec validate eval-config-console --strict` 通过。[Req: 评测配置管理端必须只以版本操作呈现]

## Workflow follow-up

- 实现与验证通过后归档本 change，并把 delta 同步进 `openspec/specs/admin-ai/quality-loop/spec.md`。
