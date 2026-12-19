# Design

## Context

提现申请目前只有两个入口：客户端 `POST /wallet/withdraw/apply`（经 `applyWithdraw` 校验 OTP 后调用）与 AI 确认卡执行路径（OTP 核销后调用），二者最终都汇聚到 `ClientWalletService.applyWithdrawVerified`。该方法在 `prismaService.$transaction` 中创建 `withdraw_orders` 订单并调用 `WalletService.freezeCash`，但没有检查该用户是否已有在途订单；`withdraw_orders` 表也只有普通索引，没有在途唯一性约束。

现有状态定义（`packages/shared/src/types/finance.ts`）：在途为 `PENDING_AUDIT=1 / APPROVED=2 / PROCESSING=3`，终态为 `SUCCESS=4 / REJECTED=5 / FAILED=6`。`freezeCash` 已用条件 `updateMany`（`realBalance >= amount`）原子扣减余额，不会透支，但同一事务中仍可重复建单、重复冻结。数据库为 PostgreSQL（Prisma），服务多实例部署，不能用进程内锁。

要求见 `proposal.md` 与 `specs/wallet/withdrawal-limits/spec.md`。

## Goals / Non-Goals

**Goals:**

- 所有提现入口复用同一执行点，在途检查、建单、冻结在同一数据库事务内完成。
- 多实例并发下同一用户最多一笔在途订单，失败方得到明确、一致的拒绝。
- 数据库层用部分唯一索引兜底，即使绕过服务层也无法写入第二笔在途单。
- 迁移遇到历史重复在途单时中止，不自动删单、不动资金。
- 新增测试覆盖既有在途拒绝、并发、终态释放、事务回滚、数据库约束与迁移中止。

**Non-Goals:**

- 不处理 OTP 开关与 Flutter OTP 流程（本次仅记录 `ai-customer/action-confirmation` 的 SPEC-DRIFT）。
- 不清理历史重复在途单（由人工按迁移报错清单处理）。
- 不改提现状态机、审核/结算/退款逻辑，不新增日限额、黑名单或前端改动。
- 不引入 Redis 分布式锁或新依赖。

## Decisions

### 1. 在共享执行点的事务内用 PostgreSQL 事务级 advisory lock 串行化同一用户

在 `applyWithdrawVerified` 的交互式事务中，建单前先执行：

```sql
SELECT pg_advisory_xact_lock(hashtext($1))::text
```

参数为带前缀的用户键（如 `withdraw:<userId>`），随后在**同一事务**内查询该用户是否存在 `withdraw_status IN (1,2,3)` 的订单；存在则抛出冲突错误，否则建单并 `freezeCash`。事务结束（提交或回滚）自动释放锁。

理由：锁由数据库持有，跨实例生效、无需新依赖；与现有 `ai-feedback`、`ai-eval` 等模块已有写法一致。锁在在途查询之前获取，保证并发请求看到前一笔已提交的订单；`hashtext` 碰撞只会造成无关用户短暂串行，不影响正确性。

备选方案：
- 仅靠唯一索引 → 也能保证不重复，但正常路径的并发冲突只能靠异常捕获，且错误翻译依赖数据库错误细节；保留索引作为兜底而非唯一手段。
- Redis 分布式锁 → 引入 TTL/续期/时钟等额外故障模式，数据库约束仍不可少，复杂度更高。
- `SELECT ... FOR UPDATE` 锁用户行或钱包行 → 钱包行可能尚不存在（`ensureWallet`），锁用户行会阻塞其他用户资料更新；advisory lock 侵入更小。

### 2. 数据库部分唯一索引兜底在途唯一性

新增 Prisma 迁移（如 `20261219150000_withdraw_single_active_order/migration.sql`）：

```sql
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "withdraw_orders"
    WHERE "withdraw_status" IN (1, 2, 3)
    GROUP BY "user_id"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'withdraw_orders has duplicate active withdrawals per user; resolve manually before migration';
  END IF;
END $$;

CREATE UNIQUE INDEX "withdraw_orders_one_active_per_user_idx"
  ON "withdraw_orders" ("user_id")
  WHERE "withdraw_status" IN (1, 2, 3);
```

- 迁移只读校验并在存在重复时抛异常中止，不执行任何数据修改；报错信息提示人工处理。
- Prisma schema 无法声明部分唯一索引，因此在 `WithdrawOrder` 模型旁加注释说明该索引由迁移维护，避免后续开发者误删；`schema.prisma` 不添加无法映射的伪字段。
- 服务层在事务外层捕获 Prisma `P2002`，仅当冲突目标是该索引（或 `user_id` 在途索引冲突）时翻译为与前置检查相同的冲突错误，其余唯一冲突（如 `withdraw_no` 碰撞）原样抛出。事务出错时 Prisma 自动回滚建单与冻结。

备选方案：
- 在订单表加可空“在途槽位”唯一列（活跃时写 `userId`，终态置空）→ 兼容 Prisma schema 声明，但需要改所有状态迁移点维护该列，遗漏即出错，影响面更大。
- 应用层预先查询不建索引 → 多实例下无法兜底，不满足要求。

### 3. 冲突错误使用 HTTP 409 与固定文案

既有业务错误码 `error-codes.gen.ts` 由 Google Sheets 生成，本次不新增错误码。前置检查与 `P2002` 兜底统一抛出 Nest `ConflictException`（HTTP 409），文案固定为 `Active withdrawal request already exists`，与现有提现校验错误风格一致。客户端与 AI 确认卡现有错误处理会展示该消息，AI 卡片同时按既有逻辑把动作记为失败。

### 4. 测试策略

- 服务单测（`client-wallet.service.spec.ts`）：模拟 `$transaction` 与 `$executeRaw`，验证 advisory lock 在在途查询前执行；已有状态 1/2/3 订单时抛 409 且不建单、不冻结；在途查询仅匹配状态 1/2/3；终态 4/5/6 不阻止申请；`P2002`（目标为在途索引）翻译为 409，其他 `P2002` 不被吞；`freezeCash` 抛错时事务错误向上传播（真实原子回滚由数据库事务保证）。
- 数据库集成测试（新增 `apps/api/test/wallet/withdraw-single-active-order.db.e2e-spec.ts`，使用现有 e2e 数据库配置）：同一用户并发两次申请只成功一笔且只冻结一次；直接写入第二笔在途单被唯一索引拒绝；订单更新为 4/5/6 后可再次申请；失败事务不留下订单与冻结记录。
- 迁移中止：在一次性测试库中构造同一用户两笔状态 1/2/3 订单，运行迁移（或迁移中的校验块）确认失败且数据未变；完成后清理测试数据。

## Risks / Trade-offs

- [历史数据存在重复在途单导致上线迁移失败] → 迁移失败时保持数据不变并输出明确异常；上线前先按迁移报错或只读查询人工处理重复单，再重跑迁移。
- [advisory lock 哈希碰撞导致无关用户短暂串行] → 仅影响同一哈希桶的并发提现吞吐，不影响正确性；提现为低频操作，可接受。
- [Prisma 无法在 schema 表达部分索引，后续 `migrate dev` 可能生成删除索引的漂移 SQL] → 在 schema 模型处注释说明；评审迁移时禁止删除该索引。
- [AI 确认卡把 409 记为该次动作失败，用户需重新发起] → 与现有业务失败处理一致；本次不改确认卡文案与交互。
- [事务中先加锁后查库，若 `freezeCash` 较慢会延长持锁时间] → 事务只包含一次查询、一次建单、一次余额原子更新与流水写入，耗时短；锁仅针对同一用户。

## Migration Plan

1. 先只读排查生产/各环境是否存在同用户多笔状态 1/2/3 订单，列出明细交人工处理（退款/驳回/完结由业务决定，本次不自动改）。
2. 部署包含服务层校验的版本与迁移：迁移先校验重复，发现则失败且数据不变；无重复则创建部分唯一索引。
3. 验证：`yarn workspace @lucky/api tsc --noEmit --pretty`、相关单测与数据库集成测试通过；在上线环境抽样确认只能存在一笔在途单。
4. 回滚：如需回退，可删除部分唯一索引（`DROP INDEX "withdraw_orders_one_active_per_user_idx"`）并回滚应用版本；删除索引不会修改订单或资金数据。服务层新增的在途校验回滚后恢复原有行为。

## SPEC-DRIFT 记录（本次不处理）

`ai-customer/action-confirmation` 的「提现必须经过确认与 OTP 双闸门」要求与现状不一致：`WITHDRAW_OTP_ENFORCE` 默认关闭时公开提现入口允许不传 `otpCode`，且 Flutter App 提现页未提供 OTP 输入与发送流程（`/otp/request` 也不支持指定提现验证码类型）。该问题留到下一项另行立项处理，不在本次范围。
