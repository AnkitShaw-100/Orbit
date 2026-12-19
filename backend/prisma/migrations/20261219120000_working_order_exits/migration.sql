-- Phase 2 exits: the stop-loss and take-profit order types, and the reduce-only
-- flag that keeps an exit from opening or adding to a position. The new enum
-- values are only added here, not used, so this is safe to run in one step.

-- AlterEnum
ALTER TYPE "WorkingOrderType" ADD VALUE 'STOP';
ALTER TYPE "WorkingOrderType" ADD VALUE 'TAKE_PROFIT';

-- AlterTable
ALTER TABLE "working_orders" ADD COLUMN "reduce_only" BOOLEAN NOT NULL DEFAULT false;
