-- SidOmni Phase 04.1: Channel Integration Integrity & Security Hardening

-- 1. Expand ChannelAccountStatus with operational states
ALTER TYPE "ChannelAccountStatus" ADD VALUE IF NOT EXISTS 'AUTH_REQUIRED';
ALTER TYPE "ChannelAccountStatus" ADD VALUE IF NOT EXISTS 'SYNCHRONIZING';
ALTER TYPE "ChannelAccountStatus" ADD VALUE IF NOT EXISTS 'PARTIALLY_SYNCED';
ALTER TYPE "ChannelAccountStatus" ADD VALUE IF NOT EXISTS 'SYNC_FAILED';
ALTER TYPE "ChannelAccountStatus" ADD VALUE IF NOT EXISTS 'REVOKED';

-- 2. Separate durable checkpoints & external inventory location mapping on channel_accounts
ALTER TABLE "channel_accounts"
  ADD COLUMN IF NOT EXISTS "external_location_id" VARCHAR(128),
  ADD COLUMN IF NOT EXISTS "orders_cursor" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "orders_last_sync_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "catalogue_cursor" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "catalogue_last_sync_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "inventory_last_sync_at" TIMESTAMPTZ(6);

-- 3. External inventory item ID & catalogue snapshot fields on channel_sku_mappings
ALTER TABLE "channel_sku_mappings"
  ADD COLUMN IF NOT EXISTS "external_inventory_item_id" VARCHAR(128),
  ADD COLUMN IF NOT EXISTS "external_title" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "external_price_paise" BIGINT;

-- 4. Explicit exception types (UNMAPPED_SKU, STOCK_SHORTAGE, DATA_INCONSISTENCY, SYNC_ERROR)
ALTER TABLE "channel_order_exceptions"
  ADD COLUMN IF NOT EXISTS "exception_type" VARCHAR(32) NOT NULL DEFAULT 'UNMAPPED_SKU';

-- 5. Durable retry schedule & per-job record counters on channel_sync_jobs
ALTER TABLE "channel_sync_jobs"
  ADD COLUMN IF NOT EXISTS "next_retry_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "imported_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "updated_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "skipped_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "failed_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "pending_count" INTEGER NOT NULL DEFAULT 0;

-- 6. Immutable channel source snapshot & stale-event timestamp on orders
ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "external_updated_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "source_snapshot_json" JSONB;
