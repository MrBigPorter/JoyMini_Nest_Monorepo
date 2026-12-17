## ADDED Requirements

### Requirement: 政策类评测参照必须与知识库和策略真源一致
政策或知识库变更时，受影响 golden 用例的 `expectedAnswer` SHALL 从 canonical 知识库与策略真源推演并同步；政策类用例集 MUST 至少覆盖「无券泛问」「有券问叠加」「闪购+券」三类场景。用例更新 MUST 先经管理端导入预校验，再通过管理端 API 导入并发布新数据集版本，MUST NOT 直接写数据库；本治理变更 MUST NOT 修改判官口径或 metric spec 版本。

#### Scenario: 政策用例对齐并发布
- **WHEN** 优惠策略与知识库完成收敛
- **THEN** 受影响用例的参照答案已更新、三类新用例已创建、新数据集版本已发布，且判官与 metric 版本保持不变
