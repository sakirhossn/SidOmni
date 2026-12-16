-- SidOmni Phase 03: Unified Order Management System (OMS)
-- Tenant-isolated tables, composite foreign keys, check constraints, FORCE RLS, and append-only order_events.

CREATE TYPE "OrderSourceType" AS ENUM ('MANUAL', 'LOCAL_SHOP', 'WHOLESALE', 'WEBSITE', 'MARKETPLACE', 'BULK_IMPORT');
CREATE TYPE "OrderChannelCode" AS ENUM ('DIRECT', 'LOCAL_SHOP', 'WHOLESALE', 'SHOPIFY', 'WOOCOMMERCE', 'CUSTOM_WEB', 'AMAZON', 'FLIPKART', 'MEESHO');
CREATE TYPE "OrderStatus" AS ENUM ('DRAFT', 'CONFIRMED', 'ALLOCATED', 'PARTIALLY_SHIPPED', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'RETURN_REQUESTED', 'RETURNED');
CREATE TYPE "ShipmentStatus" AS ENUM ('PENDING', 'PACKED', 'DISPATCHED', 'DELIVERED', 'CANCELLED');
CREATE TYPE "ReturnStatus" AS ENUM ('REQUESTED', 'APPROVED', 'RECEIVED', 'REFUNDED', 'REJECTED');
CREATE TYPE "ReturnDisposition" AS ENUM ('RESTOCK', 'DAMAGED');
CREATE TYPE "InvoiceStatus" AS ENUM ('ISSUED', 'VOID');

CREATE TABLE "customers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "customer_code" VARCHAR(64) NOT NULL,
  "full_name" VARCHAR(160) NOT NULL,
  "email" VARCHAR(320),
  "phone" VARCHAR(32),
  "gstin" VARCHAR(15),
  "customer_type" VARCHAR(24) NOT NULL DEFAULT 'RETAIL',
  "notes" TEXT,
  "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  CONSTRAINT "customers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "customers_org_id_unique" UNIQUE ("organization_id", "id"),
  CONSTRAINT "customers_org_code_unique" UNIQUE ("organization_id", "customer_code"),
  CONSTRAINT "customers_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
);
CREATE INDEX "customers_org_name_idx" ON "customers"("organization_id", "full_name");

CREATE TABLE "customer_addresses" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "customer_id" UUID NOT NULL,
  "label" VARCHAR(64) NOT NULL DEFAULT 'Shipping',
  "recipient_name" VARCHAR(160) NOT NULL,
  "phone" VARCHAR(32),
  "line1" VARCHAR(255) NOT NULL,
  "line2" VARCHAR(255),
  "city" VARCHAR(100) NOT NULL,
  "state" VARCHAR(100) NOT NULL,
  "state_code" VARCHAR(2),
  "pincode" VARCHAR(16) NOT NULL,
  "country" VARCHAR(2) NOT NULL DEFAULT 'IN',
  "is_default" BOOLEAN NOT NULL DEFAULT FALSE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  CONSTRAINT "customer_addresses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "customer_addresses_org_id_unique" UNIQUE ("organization_id", "id"),
  CONSTRAINT "customer_addresses_customer_fkey" FOREIGN KEY ("organization_id", "customer_id") REFERENCES "customers"("organization_id", "id") ON DELETE CASCADE
);
CREATE INDEX "customer_addresses_org_cust_idx" ON "customer_addresses"("organization_id", "customer_id");

CREATE TABLE "sales_channel_sources" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "code" "OrderChannelCode" NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "adapter_type" VARCHAR(48) NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
  "capabilities_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "config_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  CONSTRAINT "sales_channel_sources_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_channel_sources_org_id_unique" UNIQUE ("organization_id", "id"),
  CONSTRAINT "sales_channel_sources_org_code_unique" UNIQUE ("organization_id", "code"),
  CONSTRAINT "sales_channel_sources_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
);

CREATE TABLE "orders" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "order_number" VARCHAR(64) NOT NULL,
  "external_order_id" VARCHAR(128),
  "source_type" "OrderSourceType" NOT NULL,
  "channel_code" "OrderChannelCode" NOT NULL DEFAULT 'DIRECT',
  "status" "OrderStatus" NOT NULL DEFAULT 'DRAFT',
  "customer_id" UUID,
  "shipping_address_id" UUID,
  "shipping_snapshot_json" JSONB,
  "allocated_location_id" UUID,
  "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
  "subtotal_paise" BIGINT NOT NULL DEFAULT 0,
  "discount_paise" BIGINT NOT NULL DEFAULT 0,
  "tax_paise" BIGINT NOT NULL DEFAULT 0,
  "shipping_paise" BIGINT NOT NULL DEFAULT 0,
  "total_paise" BIGINT NOT NULL DEFAULT 0,
  "gst_type" VARCHAR(16) NOT NULL DEFAULT 'INTRA_STATE',
  "notes" TEXT,
  "idempotency_key" VARCHAR(128) NOT NULL,
  "created_by_user_id" UUID NOT NULL,
  "confirmed_at" TIMESTAMPTZ(6),
  "cancelled_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  CONSTRAINT "orders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "orders_org_id_unique" UNIQUE ("organization_id", "id"),
  CONSTRAINT "orders_org_num_unique" UNIQUE ("organization_id", "order_number"),
  CONSTRAINT "orders_org_idemp_unique" UNIQUE ("organization_id", "idempotency_key"),
  CONSTRAINT "orders_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
  CONSTRAINT "orders_customer_fkey" FOREIGN KEY ("organization_id", "customer_id") REFERENCES "customers"("organization_id", "id") ON DELETE SET NULL,
  CONSTRAINT "orders_address_fkey" FOREIGN KEY ("organization_id", "shipping_address_id") REFERENCES "customer_addresses"("organization_id", "id") ON DELETE SET NULL,
  CONSTRAINT "orders_location_fkey" FOREIGN KEY ("organization_id", "allocated_location_id") REFERENCES "locations"("organization_id", "id") ON DELETE SET NULL,
  CONSTRAINT "orders_amounts_non_negative" CHECK ("subtotal_paise" >= 0 AND "discount_paise" >= 0 AND "tax_paise" >= 0 AND "shipping_paise" >= 0 AND "total_paise" >= 0)
);
CREATE UNIQUE INDEX "orders_external_unique_idx" ON "orders"("organization_id", "channel_code", "external_order_id") WHERE "external_order_id" IS NOT NULL;
CREATE INDEX "orders_org_status_created_idx" ON "orders"("organization_id", "status", "created_at" DESC);
CREATE INDEX "orders_org_channel_created_idx" ON "orders"("organization_id", "channel_code", "created_at" DESC);

CREATE TABLE "order_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "sku_snapshot" VARCHAR(64) NOT NULL,
  "product_name_snapshot" VARCHAR(200) NOT NULL,
  "hsn_code_snapshot" VARCHAR(16),
  "gst_rate_bps" INTEGER NOT NULL DEFAULT 0,
  "quantity" INTEGER NOT NULL,
  "reserved_qty" INTEGER NOT NULL DEFAULT 0,
  "shipped_qty" INTEGER NOT NULL DEFAULT 0,
  "cancelled_qty" INTEGER NOT NULL DEFAULT 0,
  "returned_qty" INTEGER NOT NULL DEFAULT 0,
  "unit_price_paise" BIGINT NOT NULL,
  "discount_paise" BIGINT NOT NULL DEFAULT 0,
  "taxable_paise" BIGINT NOT NULL DEFAULT 0,
  "cgst_paise" BIGINT NOT NULL DEFAULT 0,
  "sgst_paise" BIGINT NOT NULL DEFAULT 0,
  "igst_paise" BIGINT NOT NULL DEFAULT 0,
  "line_total_paise" BIGINT NOT NULL DEFAULT 0,
  "allocated_location_id" UUID,
  CONSTRAINT "order_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "order_items_org_id_unique" UNIQUE ("organization_id", "id"),
  CONSTRAINT "order_items_order_fkey" FOREIGN KEY ("organization_id", "order_id") REFERENCES "orders"("organization_id", "id") ON DELETE CASCADE,
  CONSTRAINT "order_items_variant_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "order_items_location_fkey" FOREIGN KEY ("organization_id", "allocated_location_id") REFERENCES "locations"("organization_id", "id") ON DELETE SET NULL,
  CONSTRAINT "order_items_qty_check" CHECK (
    "quantity" > 0 AND "reserved_qty" >= 0 AND "shipped_qty" >= 0 AND "cancelled_qty" >= 0 AND "returned_qty" >= 0
    AND ("shipped_qty" + "cancelled_qty") <= "quantity"
    AND "reserved_qty" <= ("quantity" - "shipped_qty" - "cancelled_qty")
    AND "returned_qty" <= "shipped_qty"
  )
);
CREATE INDEX "order_items_org_order_idx" ON "order_items"("organization_id", "order_id");

CREATE TABLE "order_reservations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "order_item_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "location_id" UUID NOT NULL,
  "reserved_qty" INTEGER NOT NULL,
  "status" VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
  "expires_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  CONSTRAINT "order_reservations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "order_reservations_org_id_unique" UNIQUE ("organization_id", "id"),
  CONSTRAINT "order_reservations_order_fkey" FOREIGN KEY ("organization_id", "order_id") REFERENCES "orders"("organization_id", "id") ON DELETE CASCADE,
  CONSTRAINT "order_reservations_item_fkey" FOREIGN KEY ("organization_id", "order_item_id") REFERENCES "order_items"("organization_id", "id") ON DELETE CASCADE,
  CONSTRAINT "order_reservations_variant_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "order_reservations_location_fkey" FOREIGN KEY ("organization_id", "location_id") REFERENCES "locations"("organization_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "order_reservations_qty_positive" CHECK ("reserved_qty" >= 0)
);
CREATE INDEX "order_reservations_org_order_idx" ON "order_reservations"("organization_id", "order_id", "status");
CREATE INDEX "order_reservations_org_var_loc_idx" ON "order_reservations"("organization_id", "variant_id", "location_id", "status");

CREATE TABLE "shipments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "shipment_number" VARCHAR(64) NOT NULL,
  "location_id" UUID NOT NULL,
  "status" "ShipmentStatus" NOT NULL DEFAULT 'PENDING',
  "carrier_name" VARCHAR(120),
  "tracking_number" VARCHAR(120),
  "idempotency_key" VARCHAR(128) NOT NULL,
  "dispatched_by_user_id" UUID,
  "dispatched_at" TIMESTAMPTZ(6),
  "delivered_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  CONSTRAINT "shipments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "shipments_org_id_unique" UNIQUE ("organization_id", "id"),
  CONSTRAINT "shipments_org_num_unique" UNIQUE ("organization_id", "shipment_number"),
  CONSTRAINT "shipments_org_idemp_unique" UNIQUE ("organization_id", "idempotency_key"),
  CONSTRAINT "shipments_order_fkey" FOREIGN KEY ("organization_id", "order_id") REFERENCES "orders"("organization_id", "id") ON DELETE CASCADE,
  CONSTRAINT "shipments_location_fkey" FOREIGN KEY ("organization_id", "location_id") REFERENCES "locations"("organization_id", "id") ON DELETE RESTRICT
);
CREATE INDEX "shipments_org_order_idx" ON "shipments"("organization_id", "order_id");

CREATE TABLE "shipment_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "shipment_id" UUID NOT NULL,
  "order_item_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "quantity" INTEGER NOT NULL,
  CONSTRAINT "shipment_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "shipment_items_unique" UNIQUE ("organization_id", "shipment_id", "order_item_id"),
  CONSTRAINT "shipment_items_shipment_fkey" FOREIGN KEY ("organization_id", "shipment_id") REFERENCES "shipments"("organization_id", "id") ON DELETE CASCADE,
  CONSTRAINT "shipment_items_order_item_fkey" FOREIGN KEY ("organization_id", "order_item_id") REFERENCES "order_items"("organization_id", "id") ON DELETE CASCADE,
  CONSTRAINT "shipment_items_variant_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "shipment_items_qty_positive" CHECK ("quantity" > 0)
);

CREATE TABLE "order_returns" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "return_number" VARCHAR(64) NOT NULL,
  "location_id" UUID NOT NULL,
  "status" "ReturnStatus" NOT NULL DEFAULT 'REQUESTED',
  "disposition" "ReturnDisposition" NOT NULL DEFAULT 'RESTOCK',
  "reason" TEXT NOT NULL,
  "refund_amount_paise" BIGINT NOT NULL DEFAULT 0,
  "refund_reference" VARCHAR(128),
  "idempotency_key" VARCHAR(128) NOT NULL,
  "requested_by_user_id" UUID NOT NULL,
  "approved_by_user_id" UUID,
  "approved_at" TIMESTAMPTZ(6),
  "received_at" TIMESTAMPTZ(6),
  "refunded_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  CONSTRAINT "order_returns_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "order_returns_org_id_unique" UNIQUE ("organization_id", "id"),
  CONSTRAINT "order_returns_org_num_unique" UNIQUE ("organization_id", "return_number"),
  CONSTRAINT "order_returns_org_idemp_unique" UNIQUE ("organization_id", "idempotency_key"),
  CONSTRAINT "order_returns_order_fkey" FOREIGN KEY ("organization_id", "order_id") REFERENCES "orders"("organization_id", "id") ON DELETE CASCADE,
  CONSTRAINT "order_returns_location_fkey" FOREIGN KEY ("organization_id", "location_id") REFERENCES "locations"("organization_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "order_returns_refund_non_negative" CHECK ("refund_amount_paise" >= 0)
);
CREATE INDEX "order_returns_org_order_idx" ON "order_returns"("organization_id", "order_id");

CREATE TABLE "order_return_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "return_id" UUID NOT NULL,
  "order_item_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "quantity" INTEGER NOT NULL,
  CONSTRAINT "order_return_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "order_return_items_unique" UNIQUE ("organization_id", "return_id", "order_item_id"),
  CONSTRAINT "order_return_items_return_fkey" FOREIGN KEY ("organization_id", "return_id") REFERENCES "order_returns"("organization_id", "id") ON DELETE CASCADE,
  CONSTRAINT "order_return_items_order_item_fkey" FOREIGN KEY ("organization_id", "order_item_id") REFERENCES "order_items"("organization_id", "id") ON DELETE CASCADE,
  CONSTRAINT "order_return_items_variant_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "order_return_items_qty_positive" CHECK ("quantity" > 0)
);

CREATE TABLE "invoice_sequences" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "financial_year" VARCHAR(16) NOT NULL,
  "prefix" VARCHAR(16) NOT NULL DEFAULT 'INV',
  "next_number" INTEGER NOT NULL DEFAULT 1,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  CONSTRAINT "invoice_sequences_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "invoice_sequences_unique" UNIQUE ("organization_id", "financial_year", "prefix"),
  CONSTRAINT "invoice_sequences_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
  CONSTRAINT "invoice_sequences_next_positive" CHECK ("next_number" >= 1)
);

CREATE TABLE "invoices" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "invoice_number" VARCHAR(64) NOT NULL,
  "financial_year" VARCHAR(16) NOT NULL,
  "status" "InvoiceStatus" NOT NULL DEFAULT 'ISSUED',
  "subtotal_paise" BIGINT NOT NULL,
  "discount_paise" BIGINT NOT NULL DEFAULT 0,
  "cgst_paise" BIGINT NOT NULL DEFAULT 0,
  "sgst_paise" BIGINT NOT NULL DEFAULT 0,
  "igst_paise" BIGINT NOT NULL DEFAULT 0,
  "shipping_paise" BIGINT NOT NULL DEFAULT 0,
  "total_paise" BIGINT NOT NULL,
  "gst_summary_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "issued_by_user_id" UUID NOT NULL,
  "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "voided_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  CONSTRAINT "invoices_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "invoices_org_id_unique" UNIQUE ("organization_id", "id"),
  CONSTRAINT "invoices_org_num_unique" UNIQUE ("organization_id", "invoice_number"),
  CONSTRAINT "invoices_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
  CONSTRAINT "invoices_order_fkey" FOREIGN KEY ("organization_id", "order_id") REFERENCES "orders"("organization_id", "id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX "invoices_active_order_unique_idx" ON "invoices"("organization_id", "order_id") WHERE "status" = 'ISSUED';
CREATE INDEX "invoices_org_order_idx" ON "invoices"("organization_id", "order_id");

CREATE TABLE "order_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "event_type" VARCHAR(64) NOT NULL,
  "from_status" VARCHAR(32),
  "to_status" VARCHAR(32),
  "summary" TEXT NOT NULL,
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "actor_user_id" UUID,
  "correlation_id" VARCHAR(64),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  CONSTRAINT "order_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "order_events_order_fkey" FOREIGN KEY ("organization_id", "order_id") REFERENCES "orders"("organization_id", "id") ON DELETE CASCADE
);
CREATE INDEX "order_events_org_order_created_idx" ON "order_events"("organization_id", "order_id", "created_at" DESC);

-- Enable & Force Row-Level Security on all Phase 03 OMS tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'customers',
    'customer_addresses',
    'sales_channel_sources',
    'orders',
    'order_items',
    'order_reservations',
    'shipments',
    'shipment_items',
    'order_returns',
    'order_return_items',
    'invoice_sequences',
    'invoices',
    'order_events'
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

-- Least-privilege grants for sidomni_app (order_events is strictly APPEND-ONLY)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sidomni_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      "customers",
      "customer_addresses",
      "sales_channel_sources",
      "orders",
      "order_items",
      "order_reservations",
      "shipments",
      "shipment_items",
      "order_returns",
      "order_return_items",
      "invoice_sequences",
      "invoices"
    TO sidomni_app;

    GRANT SELECT, INSERT ON "order_events" TO sidomni_app;
    REVOKE UPDATE, DELETE ON "order_events" FROM sidomni_app;
  END IF;
END
$$;

-- Ensure Phase 03 OMS permissions exist in permissions/role_permissions
INSERT INTO "permissions" ("code", "description") VALUES
  ('order:read', 'View orders, shipments, returns, and invoices'),
  ('order:manage', 'Create, confirm, allocate, ship, cancel orders and manage customers'),
  ('refund:approve', 'Approve order returns and record refunds'),
  ('warehouse:operate', 'Operate warehouse packing and dispatch'),
  ('export:customer', 'Export customer data'),
  ('export:financial', 'Export financial and invoice data')
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r
CROSS JOIN "permissions" p
WHERE
  (r."code" IN ('ORG_OWNER', 'ADMIN') AND p."code" IN ('order:read', 'order:manage', 'refund:approve', 'warehouse:operate', 'export:customer', 'export:financial'))
  OR (r."code" = 'OPS_MANAGER' AND p."code" IN ('order:read', 'order:manage', 'refund:approve', 'warehouse:operate'))
  OR (r."code" = 'WAREHOUSE_STAFF' AND p."code" IN ('order:read', 'warehouse:operate'))
  OR (r."code" = 'ACCOUNTANT' AND p."code" IN ('order:read', 'refund:approve', 'export:financial'))
  OR (r."code" = 'CUSTOMER_SUPPORT' AND p."code" IN ('order:read'))
  OR (r."code" = 'AUDITOR' AND p."code" IN ('order:read'))
ON CONFLICT DO NOTHING;
