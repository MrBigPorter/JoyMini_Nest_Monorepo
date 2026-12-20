-- 用户优惠券每人限领数据库兜底（P0-5）。
-- perUserLimit 允许 >1（可领多张）与 -1（不限领），因此不能建
-- @@unique([userId, couponId])；改为 BEFORE INSERT 触发器：领券/兑换写入时
-- 锁券模板行后计数，超过 per_user_limit 拒绝写入。系统发放（receive_type=1，如抽奖）
-- 沿用现有口径不拦截。
-- 历史数据已存在领券张数超过 per_user_limit 时中止迁移，由人工处理后重跑；
-- 本迁移不修改任何优惠券或用户券数据。

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "user_coupons" uc
    JOIN "coupons" c ON c."coupon_id" = uc."coupon_id"
    WHERE uc."receive_type" IN (2, 3)
      AND c."per_user_limit" >= 0
    GROUP BY uc."user_id", uc."coupon_id", c."per_user_limit"
    HAVING COUNT(*) > c."per_user_limit"
  ) THEN
    RAISE EXCEPTION 'user_coupons has users exceeding coupon per_user_limit; resolve manually before migration';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION "enforce_user_coupon_per_user_limit"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_limit INTEGER;
  v_count INTEGER;
BEGIN
  -- 只守护领券/兑换码领取路径（receive_type 2/3）；系统发放沿用现有口径不拦截。
  IF NEW."receive_type" NOT IN (2, 3) THEN
    RETURN NEW;
  END IF;

  -- 锁券模板行：串行化同一张券的并发写入，保证后面的 COUNT 能看到已提交的领券记录。
  SELECT c."per_user_limit" INTO v_limit
  FROM "coupons" c
  WHERE c."coupon_id" = NEW."coupon_id"
  FOR UPDATE;

  IF NOT FOUND OR v_limit IS NULL OR v_limit < 0 THEN
    RETURN NEW;
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM "user_coupons" uc
  WHERE uc."user_id" = NEW."user_id"
    AND uc."coupon_id" = NEW."coupon_id";

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'per-user coupon limit exceeded: user_id=%, coupon_id=%, per_user_limit=%',
      NEW."user_id", NEW."coupon_id", v_limit
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "user_coupons_per_user_limit_guard" ON "user_coupons";

CREATE TRIGGER "user_coupons_per_user_limit_guard"
  BEFORE INSERT ON "user_coupons"
  FOR EACH ROW
  EXECUTE FUNCTION "enforce_user_coupon_per_user_limit"();
