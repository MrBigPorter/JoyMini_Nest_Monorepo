# Tasks

## 1. 元数据补齐与治理模块

- [x] 1.1 为 12 篇缺失元数据的内置文档补 `owner`、`effectiveDate`、`truthType` [Req: 政策类知识文档必须声明治理元数据]
- [x] 1.2 新增 `knowledge-governance.ts`：元数据/业务键/动态值/旧口径/canonical 重复检查与显式历史豁免 [Req: 知识库治理漂移检查必须可执行并拦截违规]

## 2. 测试与验证

- [x] 2.1 在 `knowledge-policy-consistency.spec.ts` 追加 P4d 块：真实全量通过、示例变更报错、豁免可审计 [Req: 知识库治理漂移检查必须可执行并拦截违规]
- [x] 2.2 运行相关 jest 定向测试与 `yarn workspace @lucky/api tsc --noEmit --pretty` [Req: 知识库治理漂移检查必须可执行并拦截违规]

## 3. 文档与归档

- [x] 3.1 更新 `docs/AI-joymini/137-电商规则真源与知识库分层总纲.md` 的 P4d 状态、矩阵与残余风险 [Req: 知识库治理漂移检查必须可执行并拦截违规]
- [x] 3.2 运行 `openspec validate kb-policy-governance --strict` 并归档，同步主 specs [Req: 政策类知识文档必须声明治理元数据]

## Verification

- 定向 jest：2 suites / 77 tests 全部通过（`knowledge-policy-consistency.spec.ts` 42、`prompt-consistency.spec.ts` 35）。
- 类型检查：`yarn workspace @lucky/api tsc --noEmit --pretty` 通过（exit 0）。
- `openspec validate kb-policy-governance --strict`：通过。
