# Tasks

## 1. 版本数据与发布/回滚原因

- [x] 1.1 在 `EvalDatasetVersion` 增加可空 `reason` 字段并生成迁移，验证 `npx prisma validate --schema apps/api/prisma/schema.prisma` 通过且迁移可在本地应用 [Req: 数据集版本历史必须展示变更、运行配置与评测结果]
- [x] 1.2 `publish()` 创建新版本时持久化去空白后的发布原因（空串存 null），同 hash 幂等命中已有版本时不改写原原因；在 `eval-dataset-version.service.spec.ts` 覆盖新建写入、空原因、重复发布保留原原因并通过 Jest [Req: 数据集版本历史必须展示变更、运行配置与评测结果]
- [x] 1.3 激活接口接受可选 body `reason`（DTO 校验长度），控制器审计声明 `reasonParam: 'reason'`，服务仍只切换激活指针；在控制器/服务测试中覆盖带原因、空原因、审计失败不阻塞回滚并通过 Jest [Req: 数据集回滚前必须确认并记录原因]

## 2. 版本历史聚合与变更明细

- [x] 2.1 抽出版本/草稿共用的用例字段级比较工具（含首版全量、新增/修改/删除、修改字段列表），新增单测覆盖字段变化与对象稳定比较并通过 Jest [Req: 数据集版本历史必须展示变更、运行配置与评测结果]
- [x] 2.2 扩展 `listVersions` 返回 `publishReason`（持久化优先、历史回查审计、查不到 null）、`createdByName`、`changeSummary` 与 `latestRun`（基线优先、否则最新全量完成运行、排除子集；按指标族归一 accuracy/passRate 与计数口径）；单测覆盖历史原因回查/缺失、发布人缺失、多运行选择、无运行、字段缺失与查询失败显式报错并通过 Jest [Req: 数据集版本历史必须展示变更、运行配置与评测结果]
- [x] 2.3 新增 `GET .../versions/:versionId/changes` 端点与服务方法返回相邻两版差异明细（首版列出全部用例），校验版本归属与只读角色；控制器/服务测试覆盖首版、修改字段、删除项与不存在版本并通过 Jest [Req: 数据集版本历史必须展示变更、运行配置与评测结果]

## 3. 管理端版本历史与回滚确认

- [x] 3.1 更新管理端版本类型与 API 客户端：版本历史返回扩展字段、新增读取版本变更详情、激活接口支持传 reason；相关类型检查通过 [Req: 数据集版本历史必须展示变更、运行配置与评测结果]
- [x] 3.2 `DatasetPublishPanel` 版本历史每条展示相对上一版变更摘要与展开明细、发布原因/发布人/时间，以及关联运行的配置与指标口径；无运行显示「未评测」、原因缺失显示「未填写」、字段缺失显示「未记录」；在 `DatasetPublishPanel.test.tsx` 覆盖这些状态并通过 Jest [Req: 数据集版本历史必须展示变更、运行配置与评测结果]
- [x] 3.3 「回滚到此版本」改为先展示目标版本与当前激活版本摘要的确认界面并支持填写原因，确认才调用激活接口、取消不发请求；更新 `DatasetPublishPanel.test.tsx` 覆盖点击不立即回滚、确认带原因、取消无请求并通过 Jest [Req: 数据集回滚前必须确认并记录原因]
- [x] 3.4 更新 `docs/AI-joymini/132-AI模块配置面全景对齐与迭代.md` 中数据集版本历史相关描述，使文档与实现一致 [Req: 数据集版本历史必须展示变更、运行配置与评测结果]

## 4. 集成验证

- [x] 4.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 与相关后端 Jest 测试，确认类型与测试全部通过 [Req: 数据集版本历史必须展示变更、运行配置与评测结果]
- [x] 4.2 运行 `DatasetPublishPanel.test.tsx` 与管理端类型检查，确认所有新增交互断言通过 [Req: 数据集回滚前必须确认并记录原因]
- [x] 4.3 运行 `openspec validate "dataset-version-history-context" --strict` 通过

## Workflow follow-up

- 实现验收通过后归档 change 并同步主 spec。
