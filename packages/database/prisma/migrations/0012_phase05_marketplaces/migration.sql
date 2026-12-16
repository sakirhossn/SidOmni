-- SidOmni Phase 05: Channel Integrity Prerequisites & Marketplace Integrations (Amazon, Flipkart, Meesho)

-- 1. Expand ChannelAccountStatus with explicit marketplace/file-based statuses
ALTER TYPE "ChannelAccountStatus" ADD VALUE IF NOT EXISTS 'API_ACCESS_PENDING';
ALTER TYPE "ChannelAccountStatus" ADD VALUE IF NOT EXISTS 'FILE_BASED';

-- 2. Credential revision, integration mode, region, and seller identity on channel_accounts
ALTER TABLE "channel_accounts"
  ADD COLUMN IF NOT EXISTS "credential_revision" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "integration_mode" VARCHAR(16) NOT NULL DEFAULT 'API',
  ADD COLUMN IF NOT EXISTS "marketplace_region" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "seller_id" VARCHAR(128);

-- 3. Expected credential revision on channel_sync_jobs to fence stale workers
ALTER TABLE "channel_sync_jobs"
  ADD COLUMN IF NOT EXISTS "expected_credential_revision" INTEGER;

-- 4. External line item ID on order_items for exact partial shipment / fulfillment-order mapping
ALTER TABLE "order_items"
  ADD COLUMN IF NOT EXISTS "external_line_id" VARCHAR(128);

-- 5. Safely migrate existing Shopify numeric external identifiers to canonical GID format without creating duplicates
UPDATE "public"."orders" o
SET "external_order_id" = 'gid://shopify/Order/' || o."external_order_id"
WHERE o."channel_code" = 'SHOPIFY'
  AND o."external_order_id" ~ '^[0-9]+$'
  AND NOT EXISTS (
    SELECT 1 FROM "public"."orders" dup
    WHERE dup."organization_id" = o."organization_id"
      AND dup."channel_account_id" IS NOT DISTINCT FROM o."channel_account_id"
      AND dup."external_order_id" = 'gid://shopify/Order/' || o."external_order_id"
  );

UPDATE "public"."channel_order_exceptions" e
SET "external_order_id" = 'gid://shopify/Order/' || e."external_order_id"
FROM "public"."channel_accounts" ca
WHERE e."channel_account_id" = ca."id"
  AND e."organization_id" = ca."organization_id"
  AND ca."platform" = 'SHOPIFY'
  AND e."external_order_id" ~ '^[0-9]+$'
  AND NOT EXISTS (
    SELECT 1 FROM "public"."channel_order_exceptions" dup
    WHERE dup."organization_id" = e."organization_id"
      AND dup."channel_account_id" = e."channel_account_id"
      AND dup."external_order_id" = 'gid://shopify/Order/' || e."external_order_id"
      AND dup."external_sku" = e."external_sku"
  );

UPDATE "public"."channel_sku_mappings" m
SET
  "external_product_id" = CASE WHEN m."external_product_id" ~ '^[0-9]+$' THEN 'gid://shopify/Product/' || m."external_product_id" ELSE m."external_product_id" END,
  "external_variant_id" = CASE WHEN m."external_variant_id" ~ '^[0-9]+$' THEN 'gid://shopify/ProductVariant/' || m."external_variant_id" ELSE m."external_variant_id" END,
  "external_inventory_item_id" = CASE WHEN m."external_inventory_item_id" ~ '^[0-9]+$' THEN 'gid://shopify/InventoryItem/' || m."external_inventory_item_id" ELSE m."external_inventory_item_id" END
FROM "public"."channel_accounts" ca
WHERE m."channel_account_id" = ca."id"
  AND m."organization_id" = ca."organization_id"
  AND ca."platform" = 'SHOPIFY'
  AND (
    m."external_product_id" ~ '^[0-9]+$'
    OR m."external_variant_id" ~ '^[0-9]+$'
    OR m."external_inventory_item_id" ~ '^[0-9]+$'
  );

UPDATE "public"."channel_accounts"
SET "external_location_id" = 'gid://shopify/Location/' || "external_location_id"
WHERE "platform" = 'SHOPIFY'
  AND "external_location_id" ~ '^[0-9]+$';

-- Prevent duplicate external order records per channel account
CREATE UNIQUE INDEX IF NOT EXISTS "orders_org_account_external_order_uidx"
  ON "public"."orders" ("organization_id", "channel_account_id", "external_order_id")
  WHERE "channel_account_id" IS NOT NULL AND "external_order_id" IS NOT NULL;

-- 6. Meesho / structured file-based channel imports table with fail-closed RLS
CREATE TABLE IF NOT EXISTS "public"."channel_file_imports" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "channel_account_id" UUID NOT NULL,
  "import_type" VARCHAR(32) NOT NULL,
  "file_name" VARCHAR(255) NOT NULL,
  "file_hash" VARCHAR(64) NOT NULL,
  "status" VARCHAR(24) NOT NULL DEFAULT 'PREVIEWED',
  "total_rows" INTEGER NOT NULL DEFAULT 0,
  "valid_rows" INTEGER NOT NULL DEFAULT 0,
  "duplicate_rows" INTEGER NOT NULL DEFAULT 0,
  "error_rows" INTEGER NOT NULL DEFAULT 0,
  "applied_rows" INTEGER NOT NULL DEFAULT 0,
  "preview_json" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "errors_json" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "created_by_user_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "applied_at" TIMESTAMPTZ(6),
  CONSTRAINT "channel_file_imports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "channel_file_imports_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "channel_file_imports_account_fkey"
    FOREIGN KEY ("organization_id", "channel_account_id")
    REFERENCES "public"."channel_accounts" ("organization_id", "id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "channel_file_imports_org_acct_created_idx"
  ON "public"."channel_file_imports" ("organization_id", "channel_account_id", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "channel_file_imports_org_acct_hash_idx"
  ON "public"."channel_file_imports" ("organization_id", "channel_account_id", "file_hash");

ALTER TABLE "public"."channel_file_imports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."channel_file_imports" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON "public"."channel_file_imports";
CREATE POLICY tenant_isolation ON "public"."channel_file_imports"
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."channel_file_imports" TO sidomni_app;
