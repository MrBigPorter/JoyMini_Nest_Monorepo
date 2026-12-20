# Tasks

## 1. 知识库文档收敛

- [x] 1.1 重写 `coupon/coupon-rules.en.md`：Stacking Rules 逐条采用 `describePromotionPolicy().rules`，删除未支持券类型与排除承诺，并补充 owner/effectiveDate/truthType [Req: 优惠叠加口径必须由唯一 canonical 文档定义]
- [x] 1.2 重写 `common/promotion-rules.en.md`：删除重复叠加矩阵与旧措辞，链接到 canonical 章节，清理未实现承诺并补充治理元数据 [Req: 优惠叠加口径必须由唯一 canonical 文档定义]
- [x] 1.3 重写 `coupon/coupon-faq.en.md`：删除退券返券、商品排除、地区限制、固定时效等未实现承诺，改为代码可验证事实并补充治理元数据 [Req: 知识文档不得承诺代码未实现的行为]
- [x] 1.4 最小修正 `product/product-faq.en.md` 闪购优惠券矛盾表述并补充治理元数据 [Req: 知识文档不得承诺代码未实现的行为]

## 2. 一致性测试

- [x] 2.1 重写 `knowledge-policy-consistency.spec.ts` 的 AIQ-002：从 `describePromotionPolicy()` 生成规则期望，校验 canonical、链接、无重复矩阵与旧措辞 [Req: 优惠叠加口径必须由唯一 canonical 文档定义]
- [x] 2.2 增加治理元数据校验与未实现承诺关键词断言 [Req: 政策类知识文档必须声明治理元数据]
- [x] 2.3 运行一致性 spec 定向测试，确认通过 [Req: 知识文档不得承诺代码未实现的行为]

## 3. 评测数据集对齐

- [x] 3.1 通过管理端 API precheck 校验受影响用例更新与 3 条新增用例（无券泛问 / 有券问叠加 / 闪购+券） [Req: 政策类评测参照必须与知识库和策略真源一致]
- [x] 3.2 通过管理端 API import 更新并创建用例，检查 draft-diff 后发布新数据集版本 [Req: 政策类评测参照必须与知识库和策略真源一致]
- [x] 3.3 确认判官口径与 metric spec 版本未变，并记录新数据集版本标识 [Req: 政策类评测参照必须与知识库和策略真源一致]

## 4. 文档与归档

- [x] 4.1 更新 `docs/AI-joymini/137-电商规则真源与知识库分层总纲.md` 的 P3 状态与变更记录 [Req: 优惠叠加口径必须由唯一 canonical 文档定义]
- [x] 4.2 运行 `openspec validate kb-policy-consistency --strict` 并归档，同步主 specs [Req: 知识文档不得承诺代码未实现的行为]

## Verification

- `yarn workspace @lucky/api jest src/client/ai-customer/knowledge/knowledge-policy-consistency.spec.ts --runInBand`：1 suite / 11 tests 通过。
- 管理端 API precheck：18/18 校验通过（willCreate=3、willUpdate=15、willSkip=0，errors/warnings 为空）。
- 管理端 API import：created=3、updated=15、skipped=0、failed=0；draft-diff 显示 3 新增、15 修改、0 删除。
- 发布新版本：`golden-kb` v4，versionId `cmxrv10ti003urr3zhvnp4bzq`，rowCount=198，contentHash `fc02597080043ee234b179c89711dff61ef3432ae8d5d03401efc29d8af08f83`；共享缓存已刷新。
- 判官与 metric spec 文件未改动；全量评测按约定留 P5。
