-- 运营指标按 UTC 日的快照长表（ai-ops-trends）。
--
-- 只做新增：不触碰既有表结构。本地库存在历史漂移（ai_action_requests
-- 列宽 64、LangGraph checkpoint 表不在 Prisma schema 中），`prisma migrate
-- dev` 会试图 alter 列并 drop checkpoint 表；因此该迁移以手写 + migrate
-- deploy 的方式应用。
--
-- 回滚：DROP TABLE "ai_ops_metric_daily"；三个索引可单独 DROP INDEX。

CREATE TABLE "ai_ops_metric_daily" (
    "id" VARCHAR(32) NOT NULL,
    "day" DATE NOT NULL,
    "metric" VARCHAR(48) NOT NULL,
    "dimension" VARCHAR(16) NOT NULL DEFAULT 'ALL',
    "dimension_value" VARCHAR(50) NOT NULL DEFAULT 'ALL',
    "numerator" INTEGER NOT NULL,
    "denominator" INTEGER NOT NULL,
    "value" DOUBLE PRECISION,
    "sample_size" INTEGER NOT NULL,
    "meta" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_ops_metric_daily_pkey" PRIMARY KEY ("id")
);

-- 同日重算靠 (day, metric, dimension, dimension_value) 幂等覆盖。
CREATE UNIQUE INDEX "ai_ops_metric_daily_day_metric_dimension_dimension_value_key"
    ON "ai_ops_metric_daily" ("day", "metric", "dimension", "dimension_value");

-- 趋势接口按天窗口读取。
CREATE INDEX "ai_ops_metric_daily_day_metric_idx"
    ON "ai_ops_metric_daily" ("day", "metric");

-- 快照按 UTC 日扫描会话与动作终态。
CREATE INDEX "idx_conv_created" ON "Conversation" ("createdAt");
CREATE INDEX "idx_conv_transferred" ON "Conversation" ("transferred_at");
CREATE INDEX "idx_ai_action_status_updated" ON "ai_action_requests" ("status", "updated_at");
