-- 同一用户同一时间只允许一笔在途提现（PENDING_AUDIT=1 / APPROVED=2 / PROCESSING=3）。
-- 历史数据存在重复在途单时中止迁移，由人工处理后重跑；本迁移不修改任何订单或资金数据。

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "withdraw_orders"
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
