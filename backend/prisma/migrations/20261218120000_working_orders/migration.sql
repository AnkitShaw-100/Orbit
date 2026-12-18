-- Working orders: standing instructions the engine watches against the live
-- price and fills as market orders when triggered. Phase 2's stop-loss,
-- take-profit and trailing-stop exits reuse this table.

-- CreateEnum
CREATE TYPE "WorkingOrderType" AS ENUM ('LIMIT');

-- CreateEnum
CREATE TYPE "WorkingOrderStatus" AS ENUM ('ACTIVE', 'FILLING', 'FILLED', 'CANCELLED');

-- CreateTable
CREATE TABLE "working_orders" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "symbol" TEXT NOT NULL,
    "side" "OrderSide" NOT NULL,
    "type" "WorkingOrderType" NOT NULL DEFAULT 'LIMIT',
    "quantity" DECIMAL(24,8) NOT NULL,
    "trigger_price" DECIMAL(24,8) NOT NULL,
    "status" "WorkingOrderStatus" NOT NULL DEFAULT 'ACTIVE',
    "cancel_reason" TEXT,
    "filled_order_id" UUID,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "working_orders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "working_orders_filled_order_id_key" ON "working_orders"("filled_order_id");

-- CreateIndex: scoped to the user, so two people may pick the same key, and
-- Postgres treats each NULL as distinct so keyless orders never collide.
CREATE UNIQUE INDEX "working_orders_user_id_idempotency_key_key" ON "working_orders"("user_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "working_orders_user_id_status_idx" ON "working_orders"("user_id", "status");

-- CreateIndex: the sweep reads every ACTIVE order across all users each pass.
CREATE INDEX "working_orders_status_idx" ON "working_orders"("status");

-- AddForeignKey
ALTER TABLE "working_orders" ADD CONSTRAINT "working_orders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: a reset wipes the fills but leaves the working order's history
-- intact with a null link rather than cascading it away.
ALTER TABLE "working_orders" ADD CONSTRAINT "working_orders_filled_order_id_fkey" FOREIGN KEY ("filled_order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
