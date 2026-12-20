# Tasks

## 1. 数据库约束与迁移

- [x] 1.1 新增迁移 `apps/api/prisma/migrations/20261219150000_withdraw_single_active_order/migration.sql`：先校验同一用户不存在多笔状态 1/2/3 订单，存在则 `RAISE EXCEPTION` 中止；校验通过后创建部分唯一索引 `withdraw_orders_one_active_per_user_idx`（`user_id` WHERE `withdraw_status IN (1,2,3)`）。[Req: 数据库必须兜底在途提现唯一性] 验证：在空库/无重复库执行迁移成功并可用 `\d withdraw_orders` 看到该索引；在一次性库构造同用户两笔状态 1/2/3 订单后执行迁移失败且两笔订单与资金数据保持不变。
- [x] 1.2 在 `apps/api/prisma/schema.prisma` 的 `WithdrawOrder` 模型旁加注释说明部分唯一索引由迁移维护、不可删除；不改动其他模型与现有索引。[Req: 数据库必须兜底在途提现唯一性] 验证：`git diff` 仅包含注释改动，Prisma schema 校验（`yarn workspace @lucky/api prisma validate`）通过。

## 2. 共享提现执行点在途校验

- [x] 2.1 在 `ClientWalletService.applyWithdrawVerified` 的 `$transaction` 内先获取用户级事务锁 `SELECT pg_advisory_xact_lock(hashtext($1))::text`（键 `withdraw:<userId>`），再查询该用户是否存在状态 1/2/3 的在途订单；存在则抛出 `ConflictException('Active withdrawal request already exists')`，不进入建单与 `freezeCash`。确保公开入口与 AI 确认卡入口仍共用本方法。[Req: 提现资格与 KYC 要求必须与执行一致, 同一用户同一时间只允许一笔在途提现] 验证：单测断言加锁语句在在途查询前执行；已有在途单时抛 409 且 `withdrawOrder.create`、`freezeCash` 均未调用；终态（4/5/6）不在在途查询条件内。
- [x] 2.2 捕获事务抛出的 Prisma `P2002`：仅当冲突目标为在途唯一索引时翻译为同样的 409 `ConflictException('Active withdrawal request already exists')`，其他唯一约束冲突原样抛出；确认事务失败时订单创建与余额冻结整体回滚。[Req: 同一用户同一时间只允许一笔在途提现, 数据库必须兜底在途提现唯一性] 验证：单测覆盖在途索引 `P2002` 翻译为 409、`withdraw_no` 等其他 `P2002` 不被误翻译、`freezeCash` 抛错时异常向上传播且不吞错。
- [x] 2.3 在 `apps/api/src/client/wallet/client-wallet.service.spec.ts` 补齐在途校验相关单测（既有在途拒绝、在途状态集合、终态释放、加锁顺序、`P2002` 映射与事务失败传播）。[Req: 提现资格与 KYC 要求必须与执行一致, 同一用户同一时间只允许一笔在途提现] 验证：相关测试运行全部通过。

## 3. 数据库级并发与回滚验证

- [x] 3.1 新增数据库集成测试 `apps/api/test/wallet/withdraw-single-active-order.db.e2e-spec.ts`：同一用户并发发起两笔提现仅一笔成功且只冻结一次；直接插入第二笔状态 1/2/3 订单被唯一索引拒绝；订单更新为 SUCCESS/REJECTED/FAILED 后允许再次申请；冻结失败的事务不留下订单与冻结流水。测试结束清理自建数据。[Req: 同一用户同一时间只允许一笔在途提现, 数据库必须兜底在途提现唯一性] 验证：该 e2e 测试针对本地测试数据库运行通过，重复运行结果稳定。

## 4. 集成检查

- [x] 4.1 运行类型检查 `yarn workspace @lucky/api tsc --noEmit --pretty` 与第 2、3 组相关测试，确认全部通过；复查 `git diff` 确认未改动 OTP 行为、状态机、结算逻辑或无关文件。[Req: 提现资格与 KYC 要求必须与执行一致, 同一用户同一时间只允许一笔在途提现, 数据库必须兜底在途提现唯一性] 验证：类型检查与测试命令退出码均为 0，diff 范围与 proposal 一致。

## Workflow follow-up

- 实现与验证通过后运行 `openspec archive withdrawal-single-active-order`，并确认主 spec `wallet/withdrawal-limits` 已合并本次变更。
