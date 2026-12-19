-- Bracket orders: the stop-loss and take-profit prices to attach to a position
-- once a limit entry fills. Both nullable — set only on a bracketed entry.

-- AlterTable
ALTER TABLE "working_orders" ADD COLUMN "attach_stop_loss" DECIMAL(24,8);
ALTER TABLE "working_orders" ADD COLUMN "attach_take_profit" DECIMAL(24,8);
