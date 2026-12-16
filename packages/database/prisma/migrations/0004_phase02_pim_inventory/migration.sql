-- SidOmni Phase 02: Master Catalogue (PIM), Barcodes, Locations, Inventory Ledger & Import Jobs

-- 1. Enums
CREATE TYPE "ProductType" AS ENUM ('SIMPLE', 'VARIABLE', 'BUNDLE');
CREATE TYPE "BundleMode" AS ENUM ('VIRTUAL_KIT', 'PHYSICAL_KIT');
CREATE TYPE "ProductStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'ARCHIVED');
CREATE TYPE "BarcodeType" AS ENUM ('INTERNAL_CODE128', 'EAN13', 'UPC_A', 'MANUFACTURER_CODE128');
CREATE TYPE "LocationType" AS ENUM ('WAREHOUSE', 'RETAIL_STORE', 'STORAGE_LOCATION');
CREATE TYPE "InventoryMovementType" AS ENUM (
  'OPENING_STOCK',
  'STOCK_RECEIPT',
  'STOCK_ISSUE',
  'POSITIVE_ADJUSTMENT',
  'NEGATIVE_ADJUSTMENT',
  'DAMAGE_MARK',
  'DAMAGE_RECOVER',
  'TRANSFER_DISPATCH',
  'TRANSFER_RECEIPT',
  'RESERVE',
  'RELEASE',
  'REVERSAL'
);
CREATE TYPE "StockTransferStatus" AS ENUM ('DRAFT', 'DISPATCHED', 'RECEIVED', 'CANCELLED');
CREATE TYPE "ImportJobType" AS ENUM ('PRODUCTS', 'VARIANTS', 'OPENING_STOCK', 'STOCK_ADJUSTMENTS', 'LOCATIONS');
CREATE TYPE "ImportMode" AS ENUM ('CREATE_ONLY', 'UPDATE_EXISTING', 'UPSERT');
CREATE TYPE "ImportJobStatus" AS ENUM ('PREVIEWED', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED');

-- 2. Categories & Brands
CREATE TABLE "categories" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "parent_id" UUID,
  "name" VARCHAR(120) NOT NULL,
  "slug" VARCHAR(120) NOT NULL,
  "description" TEXT,
  "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  UNIQUE ("organization_id", "id"),
  UNIQUE ("organization_id", "slug"),
  FOREIGN KEY ("organization_id", "parent_id") REFERENCES "categories"("organization_id", "id") ON DELETE RESTRICT,
  CHECK ("parent_id" IS NULL OR "parent_id" <> "id")
);
CREATE INDEX "categories_org_parent_idx" ON "categories" ("organization_id", "parent_id");

CREATE TABLE "brands" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "name" VARCHAR(120) NOT NULL,
  "slug" VARCHAR(120) NOT NULL,
  "description" TEXT,
  "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  UNIQUE ("organization_id", "id"),
  UNIQUE ("organization_id", "slug")
);

-- 3. Products, Variants, Images, Barcodes & Bundles
CREATE TABLE "products" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "category_id" UUID,
  "brand_id" UUID,
  "name" VARCHAR(200) NOT NULL,
  "slug" VARCHAR(200) NOT NULL,
  "description" TEXT,
  "product_type" "ProductType" NOT NULL DEFAULT 'SIMPLE',
  "bundle_mode" "BundleMode",
  "status" "ProductStatus" NOT NULL DEFAULT 'ACTIVE',
  "unit_of_measurement" VARCHAR(32) NOT NULL DEFAULT 'PCS',
  "hsn_code" VARCHAR(16),
  "gst_rate_bps" INTEGER NOT NULL DEFAULT 0 CHECK ("gst_rate_bps" >= 0 AND "gst_rate_bps" <= 10000),
  "attributes" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "archived_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  UNIQUE ("organization_id", "id"),
  UNIQUE ("organization_id", "slug"),
  FOREIGN KEY ("organization_id", "category_id") REFERENCES "categories"("organization_id", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT,
  CHECK (("product_type" = 'BUNDLE' AND "bundle_mode" IS NOT NULL) OR ("product_type" <> 'BUNDLE' AND "bundle_mode" IS NULL))
);
CREATE INDEX "products_org_status_idx" ON "products" ("organization_id", "status");
CREATE INDEX "products_org_category_idx" ON "products" ("organization_id", "category_id");
CREATE INDEX "products_org_brand_idx" ON "products" ("organization_id", "brand_id");

CREATE TABLE "product_variants" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "product_id" UUID NOT NULL,
  "master_sku" VARCHAR(64) NOT NULL,
  "variant_name" VARCHAR(200) NOT NULL,
  "attributes" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "mrp_paise" BIGINT NOT NULL CHECK ("mrp_paise" >= 0),
  "selling_price_paise" BIGINT NOT NULL CHECK ("selling_price_paise" >= 0),
  "avg_cost_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("avg_cost_paise" >= 0),
  "avg_cost_exact" DECIMAL(18, 6) NOT NULL DEFAULT 0 CHECK ("avg_cost_exact" >= 0),
  "weight_grams" INTEGER CHECK ("weight_grams" IS NULL OR "weight_grams" >= 0),
  "length_mm" INTEGER CHECK ("length_mm" IS NULL OR "length_mm" >= 0),
  "width_mm" INTEGER CHECK ("width_mm" IS NULL OR "width_mm" >= 0),
  "height_mm" INTEGER CHECK ("height_mm" IS NULL OR "height_mm" >= 0),
  "reorder_level" INTEGER NOT NULL DEFAULT 0 CHECK ("reorder_level" >= 0),
  "safety_stock" INTEGER NOT NULL DEFAULT 0 CHECK ("safety_stock" >= 0),
  "status" "ProductStatus" NOT NULL DEFAULT 'ACTIVE',
  "archived_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  UNIQUE ("organization_id", "id"),
  UNIQUE ("organization_id", "master_sku"),
  FOREIGN KEY ("organization_id", "product_id") REFERENCES "products"("organization_id", "id") ON DELETE CASCADE
);
CREATE INDEX "product_variants_org_product_idx" ON "product_variants" ("organization_id", "product_id");
CREATE INDEX "product_variants_org_status_idx" ON "product_variants" ("organization_id", "status");

CREATE TABLE "product_images" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "product_id" UUID NOT NULL,
  "variant_id" UUID,
  "storage_key" VARCHAR(255) NOT NULL,
  "file_name" VARCHAR(255) NOT NULL,
  "mime_type" VARCHAR(64) NOT NULL,
  "size_bytes" INTEGER NOT NULL CHECK ("size_bytes" > 0),
  "alt_text" VARCHAR(255),
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "is_primary" BOOLEAN NOT NULL DEFAULT FALSE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  FOREIGN KEY ("organization_id", "product_id") REFERENCES "products"("organization_id", "id") ON DELETE CASCADE,
  FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE CASCADE
);
CREATE INDEX "product_images_org_product_idx" ON "product_images" ("organization_id", "product_id");

CREATE TABLE "product_barcodes" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "barcode_value" VARCHAR(64) NOT NULL,
  "barcode_type" "BarcodeType" NOT NULL,
  "is_internal" BOOLEAN NOT NULL DEFAULT FALSE,
  "is_primary" BOOLEAN NOT NULL DEFAULT FALSE,
  "allow_shared" BOOLEAN NOT NULL DEFAULT FALSE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  UNIQUE ("organization_id", "variant_id", "barcode_value"),
  FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE CASCADE
);
CREATE INDEX "product_barcodes_org_value_idx" ON "product_barcodes" ("organization_id", "barcode_value");
CREATE UNIQUE INDEX "product_barcodes_unique_nonshared_idx"
  ON "product_barcodes" ("organization_id", "barcode_value")
  WHERE "allow_shared" = FALSE;

CREATE TABLE "bundle_components" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "bundle_variant_id" UUID NOT NULL,
  "component_variant_id" UUID NOT NULL,
  "quantity" INTEGER NOT NULL CHECK ("quantity" > 0),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  UNIQUE ("organization_id", "bundle_variant_id", "component_variant_id"),
  FOREIGN KEY ("organization_id", "bundle_variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE CASCADE,
  FOREIGN KEY ("organization_id", "component_variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT,
  CHECK ("bundle_variant_id" <> "component_variant_id")
);
CREATE INDEX "bundle_components_org_component_idx" ON "bundle_components" ("organization_id", "component_variant_id");

-- 4. Locations, Bins & Location-Level Access
CREATE TABLE "locations" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "code" VARCHAR(40) NOT NULL,
  "name" VARCHAR(160) NOT NULL,
  "location_type" "LocationType" NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
  "is_default" BOOLEAN NOT NULL DEFAULT FALSE,
  "address_line1" VARCHAR(255),
  "city" VARCHAR(100),
  "state" VARCHAR(100),
  "pincode" VARCHAR(16),
  "country" VARCHAR(2) NOT NULL DEFAULT 'IN',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  UNIQUE ("organization_id", "id"),
  UNIQUE ("organization_id", "code")
);
CREATE INDEX "locations_org_active_idx" ON "locations" ("organization_id", "is_active");

CREATE TABLE "warehouse_bins" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "location_id" UUID NOT NULL,
  "code" VARCHAR(40) NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  UNIQUE ("organization_id", "id"),
  UNIQUE ("organization_id", "location_id", "code"),
  FOREIGN KEY ("organization_id", "location_id") REFERENCES "locations"("organization_id", "id") ON DELETE CASCADE
);

CREATE TABLE "user_location_access" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "user_id" UUID NOT NULL REFERENCES "user_profiles"("id") ON DELETE CASCADE,
  "location_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  UNIQUE ("organization_id", "user_id", "location_id"),
  FOREIGN KEY ("organization_id", "location_id") REFERENCES "locations"("organization_id", "id") ON DELETE CASCADE
);
CREATE INDEX "user_location_access_org_user_idx" ON "user_location_access" ("organization_id", "user_id");

-- 5. Inventory Balances & Append-Only Movement Ledger
CREATE TABLE "inventory_balances" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "location_id" UUID NOT NULL,
  "bin_id" UUID,
  "physical_qty" INTEGER NOT NULL DEFAULT 0 CHECK ("physical_qty" >= 0),
  "reserved_qty" INTEGER NOT NULL DEFAULT 0 CHECK ("reserved_qty" >= 0),
  "damaged_qty" INTEGER NOT NULL DEFAULT 0 CHECK ("damaged_qty" >= 0),
  "in_transit_qty" INTEGER NOT NULL DEFAULT 0 CHECK ("in_transit_qty" >= 0),
  "avg_cost_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("avg_cost_paise" >= 0),
  "avg_cost_exact" DECIMAL(18, 6) NOT NULL DEFAULT 0 CHECK ("avg_cost_exact" >= 0),
  "total_value_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("total_value_paise" >= 0),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  UNIQUE ("organization_id", "id"),
  UNIQUE NULLS NOT DISTINCT ("organization_id", "variant_id", "location_id", "bin_id"),
  FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("organization_id", "location_id") REFERENCES "locations"("organization_id", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("organization_id", "bin_id") REFERENCES "warehouse_bins"("organization_id", "id") ON DELETE RESTRICT,
  CHECK ("physical_qty" - "reserved_qty" - "damaged_qty" >= 0)
);
CREATE INDEX "inventory_balances_org_variant_idx" ON "inventory_balances" ("organization_id", "variant_id");
CREATE INDEX "inventory_balances_org_location_idx" ON "inventory_balances" ("organization_id", "location_id");

CREATE TABLE "inventory_movements" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "location_id" UUID NOT NULL,
  "bin_id" UUID,
  "related_location_id" UUID,
  "movement_type" "InventoryMovementType" NOT NULL,
  "quantity_delta" INTEGER NOT NULL,
  "reserved_delta" INTEGER NOT NULL DEFAULT 0,
  "damaged_delta" INTEGER NOT NULL DEFAULT 0,
  "in_transit_delta" INTEGER NOT NULL DEFAULT 0,
  "unit_cost_exact" DECIMAL(18, 6) NOT NULL DEFAULT 0 CHECK ("unit_cost_exact" >= 0),
  "unit_cost_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("unit_cost_paise" >= 0),
  "total_cost_paise" BIGINT NOT NULL DEFAULT 0,
  "balance_after_physical" INTEGER NOT NULL CHECK ("balance_after_physical" >= 0),
  "balance_after_reserved" INTEGER NOT NULL CHECK ("balance_after_reserved" >= 0),
  "balance_after_damaged" INTEGER NOT NULL CHECK ("balance_after_damaged" >= 0),
  "balance_after_in_transit" INTEGER NOT NULL CHECK ("balance_after_in_transit" >= 0),
  "reference_type" VARCHAR(48),
  "reference_id" VARCHAR(128),
  "reversed_movement_id" UUID,
  "reason" VARCHAR(255) NOT NULL,
  "actor_user_id" UUID NOT NULL,
  "idempotency_key" VARCHAR(128) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  UNIQUE ("organization_id", "idempotency_key"),
  FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("organization_id", "location_id") REFERENCES "locations"("organization_id", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("organization_id", "bin_id") REFERENCES "warehouse_bins"("organization_id", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("organization_id", "related_location_id") REFERENCES "locations"("organization_id", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("reversed_movement_id") REFERENCES "inventory_movements"("id") ON DELETE RESTRICT
);
CREATE INDEX "inventory_movements_org_var_created_idx" ON "inventory_movements" ("organization_id", "variant_id", "created_at" DESC);
CREATE INDEX "inventory_movements_org_loc_created_idx" ON "inventory_movements" ("organization_id", "location_id", "created_at" DESC);
CREATE UNIQUE INDEX "inventory_movements_reversed_unique_idx"
  ON "inventory_movements" ("organization_id", "reversed_movement_id")
  WHERE "reversed_movement_id" IS NOT NULL;

-- 6. Stock Transfers
CREATE TABLE "stock_transfers" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "transfer_number" VARCHAR(48) NOT NULL,
  "source_location_id" UUID NOT NULL,
  "destination_location_id" UUID NOT NULL,
  "status" "StockTransferStatus" NOT NULL DEFAULT 'DRAFT',
  "notes" VARCHAR(500),
  "created_by_user_id" UUID NOT NULL,
  "dispatched_at" TIMESTAMPTZ(6),
  "received_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  UNIQUE ("organization_id", "id"),
  UNIQUE ("organization_id", "transfer_number"),
  FOREIGN KEY ("organization_id", "source_location_id") REFERENCES "locations"("organization_id", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("organization_id", "destination_location_id") REFERENCES "locations"("organization_id", "id") ON DELETE RESTRICT,
  CHECK ("source_location_id" <> "destination_location_id")
);
CREATE INDEX "stock_transfers_org_status_idx" ON "stock_transfers" ("organization_id", "status");

CREATE TABLE "stock_transfer_items" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "transfer_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "quantity" INTEGER NOT NULL CHECK ("quantity" > 0),
  "unit_cost_exact" DECIMAL(18, 6) NOT NULL DEFAULT 0 CHECK ("unit_cost_exact" >= 0),
  "total_cost_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("total_cost_paise" >= 0),
  UNIQUE ("organization_id", "transfer_id", "variant_id"),
  FOREIGN KEY ("organization_id", "transfer_id") REFERENCES "stock_transfers"("organization_id", "id") ON DELETE CASCADE,
  FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT
);

-- 7. Import Jobs
CREATE TABLE "import_jobs" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "job_type" "ImportJobType" NOT NULL,
  "import_mode" "ImportMode" NOT NULL,
  "status" "ImportJobStatus" NOT NULL DEFAULT 'PREVIEWED',
  "file_name" VARCHAR(255) NOT NULL,
  "file_hash" VARCHAR(64) NOT NULL,
  "idempotency_key" VARCHAR(128) NOT NULL,
  "total_rows" INTEGER NOT NULL DEFAULT 0,
  "valid_rows" INTEGER NOT NULL DEFAULT 0,
  "error_rows" INTEGER NOT NULL DEFAULT 0,
  "applied_rows" INTEGER NOT NULL DEFAULT 0,
  "errors_json" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "payload_json" JSONB,
  "created_by_user_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "completed_at" TIMESTAMPTZ(6),
  UNIQUE ("organization_id", "idempotency_key")
);
CREATE INDEX "import_jobs_org_created_idx" ON "import_jobs" ("organization_id", "created_at" DESC);

-- 8. FORCE ROW LEVEL SECURITY on all Phase 02 tenant-owned tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'categories',
    'brands',
    'products',
    'product_variants',
    'product_images',
    'product_barcodes',
    'bundle_components',
    'locations',
    'warehouse_bins',
    'user_location_access',
    'inventory_balances',
    'inventory_movements',
    'stock_transfers',
    'stock_transfer_items',
    'import_jobs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS "tenant_isolation_%s" ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation_%s" ON %I USING ("organization_id" = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid) WITH CHECK ("organization_id" = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid)',
      tbl, tbl
    );
    EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC', tbl);
  END LOOP;
END
$$;

-- 9. Least-Privilege Grants for sidomni_app (inventory_movements is strictly APPEND-ONLY)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sidomni_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      "categories",
      "brands",
      "products",
      "product_variants",
      "product_images",
      "product_barcodes",
      "bundle_components",
      "locations",
      "warehouse_bins",
      "user_location_access",
      "inventory_balances",
      "stock_transfers",
      "stock_transfer_items",
      "import_jobs"
    TO sidomni_app;

    -- Append-only ledger: NO UPDATE or DELETE
    GRANT SELECT, INSERT ON "inventory_movements" TO sidomni_app;
    REVOKE UPDATE, DELETE ON "inventory_movements" FROM sidomni_app;
  END IF;
END
$$;

-- 10. Seed Phase 02 RBAC Permissions
INSERT INTO "permissions" ("code", "description") VALUES
  ('catalogue:archive', 'Archive products and variants'),
  ('inventory:cost:read', 'View inventory unit costs and stock valuation'),
  ('inventory:transfer', 'Create, dispatch, and receive stock transfers'),
  ('location:manage', 'Create, update, and deactivate locations and bins'),
  ('import:execute', 'Upload and confirm bulk catalogue/inventory imports'),
  ('export:catalogue', 'Export catalogue and inventory records')
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r
CROSS JOIN "permissions" p
WHERE
  (r."code" IN ('ORG_OWNER', 'ADMIN', 'OPS_MANAGER') AND p."code" IN (
    'catalogue:archive', 'inventory:cost:read', 'inventory:transfer', 'location:manage', 'import:execute', 'export:catalogue'
  ))
  OR (r."code" = 'CATALOGUE_MANAGER' AND p."code" IN ('catalogue:archive', 'import:execute', 'export:catalogue'))
  OR (r."code" = 'INVENTORY_MANAGER' AND p."code" IN ('inventory:cost:read', 'inventory:transfer', 'location:manage', 'import:execute', 'export:catalogue'))
  OR (r."code" = 'WAREHOUSE_STAFF' AND p."code" IN ('inventory:transfer'))
  OR (r."code" IN ('ACCOUNTANT', 'AUDITOR') AND p."code" IN ('inventory:cost:read', 'export:catalogue'))
ON CONFLICT DO NOTHING;
