-- SidOmni Phase 06: Warehouse Management, Purchasing & Point of Sale

ALTER TABLE "public"."orders"
  ADD COLUMN IF NOT EXISTS "pos_session_id" UUID;

-- 1. Pick Lists & Pick List Items
CREATE TABLE IF NOT EXISTS "public"."pick_lists" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "pick_list_number" VARCHAR(64) NOT NULL,
  "location_id" UUID NOT NULL,
  "status" VARCHAR(24) NOT NULL DEFAULT 'OPEN',
  "assigned_user_id" UUID,
  "created_by_user_id" UUID NOT NULL,
  "picked_at" TIMESTAMPTZ(6),
  "packed_at" TIMESTAMPTZ(6),
  "notes" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "pick_lists_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "pick_lists_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "pick_lists_org_number_key" UNIQUE ("organization_id", "pick_list_number"),
  CONSTRAINT "pick_lists_location_fkey" FOREIGN KEY ("organization_id", "location_id") REFERENCES "public"."locations" ("organization_id", "id") ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS "pick_lists_org_loc_status_idx" ON "public"."pick_lists" ("organization_id", "location_id", "status");

CREATE TABLE IF NOT EXISTS "public"."pick_list_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "pick_list_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "order_item_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "bin_id" UUID,
  "required_qty" INTEGER NOT NULL,
  "picked_qty" INTEGER NOT NULL DEFAULT 0,
  "packed_qty" INTEGER NOT NULL DEFAULT 0,
  "status" VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  "last_scanned_barcode" VARCHAR(64),
  "scanned_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "pick_list_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "pick_list_items_org_pl_item_key" UNIQUE ("organization_id", "pick_list_id", "order_item_id"),
  CONSTRAINT "pick_list_items_pl_fkey" FOREIGN KEY ("organization_id", "pick_list_id") REFERENCES "public"."pick_lists" ("organization_id", "id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "pick_list_items_org_pl_idx" ON "public"."pick_list_items" ("organization_id", "pick_list_id");
CREATE INDEX IF NOT EXISTS "pick_list_items_org_order_idx" ON "public"."pick_list_items" ("organization_id", "order_id");

-- 2. Cycle Counting & Stock Discrepancies
CREATE TABLE IF NOT EXISTS "public"."cycle_count_sessions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "count_number" VARCHAR(64) NOT NULL,
  "location_id" UUID NOT NULL,
  "status" VARCHAR(24) NOT NULL DEFAULT 'OPEN',
  "created_by_user_id" UUID NOT NULL,
  "approved_by_user_id" UUID,
  "approved_at" TIMESTAMPTZ(6),
  "notes" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cycle_count_sessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "cycle_count_sessions_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "cycle_count_sessions_org_number_key" UNIQUE ("organization_id", "count_number"),
  CONSTRAINT "cycle_count_sessions_location_fkey" FOREIGN KEY ("organization_id", "location_id") REFERENCES "public"."locations" ("organization_id", "id") ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS "cycle_count_sessions_org_loc_status_idx" ON "public"."cycle_count_sessions" ("organization_id", "location_id", "status");

CREATE TABLE IF NOT EXISTS "public"."cycle_count_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "session_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "bin_id" UUID,
  "expected_qty" INTEGER NOT NULL,
  "counted_qty" INTEGER,
  "variance_qty" INTEGER NOT NULL DEFAULT 0,
  "discrepancy_reason" TEXT,
  "resolution_action" VARCHAR(24),
  "resolved_at" TIMESTAMPTZ(6),
  "movement_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cycle_count_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "cycle_count_lines_session_fkey" FOREIGN KEY ("organization_id", "session_id") REFERENCES "public"."cycle_count_sessions" ("organization_id", "id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "cycle_count_lines_org_sess_var_bin_uidx"
  ON "public"."cycle_count_lines" ("organization_id", "session_id", "variant_id", COALESCE("bin_id", '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS "cycle_count_lines_org_sess_idx" ON "public"."cycle_count_lines" ("organization_id", "session_id");

-- 3. Purchasing: Suppliers, Supplier Products, POs, GRNs, Invoices & Payments
CREATE TABLE IF NOT EXISTS "public"."suppliers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "code" VARCHAR(40) NOT NULL,
  "name" VARCHAR(160) NOT NULL,
  "gstin" VARCHAR(15),
  "contact_name" VARCHAR(120),
  "email" VARCHAR(160),
  "phone" VARCHAR(32),
  "address" TEXT,
  "payment_terms_days" INTEGER NOT NULL DEFAULT 30,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "suppliers_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "suppliers_org_code_key" UNIQUE ("organization_id", "code")
);
CREATE INDEX IF NOT EXISTS "suppliers_org_active_idx" ON "public"."suppliers" ("organization_id", "is_active");

CREATE TABLE IF NOT EXISTS "public"."supplier_products" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "supplier_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "supplier_sku" VARCHAR(64),
  "unit_cost_paise" BIGINT NOT NULL,
  "lead_time_days" INTEGER NOT NULL DEFAULT 7,
  "min_order_qty" INTEGER NOT NULL DEFAULT 1,
  "is_preferred" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "supplier_products_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "supplier_products_org_sup_var_key" UNIQUE ("organization_id", "supplier_id", "variant_id"),
  CONSTRAINT "supplier_products_supplier_fkey" FOREIGN KEY ("organization_id", "supplier_id") REFERENCES "public"."suppliers" ("organization_id", "id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "supplier_products_org_var_idx" ON "public"."supplier_products" ("organization_id", "variant_id");

CREATE TABLE IF NOT EXISTS "public"."purchase_orders" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "po_number" VARCHAR(64) NOT NULL,
  "supplier_id" UUID NOT NULL,
  "location_id" UUID NOT NULL,
  "status" VARCHAR(24) NOT NULL DEFAULT 'DRAFT',
  "subtotal_paise" BIGINT NOT NULL DEFAULT 0,
  "tax_paise" BIGINT NOT NULL DEFAULT 0,
  "total_paise" BIGINT NOT NULL DEFAULT 0,
  "gst_type" VARCHAR(16) NOT NULL DEFAULT 'INTRA_STATE',
  "expected_date" TIMESTAMPTZ(6),
  "notes" TEXT,
  "idempotency_key" VARCHAR(128) NOT NULL,
  "created_by_user_id" UUID NOT NULL,
  "approved_by_user_id" UUID,
  "approved_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "purchase_orders_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "purchase_orders_org_number_key" UNIQUE ("organization_id", "po_number"),
  CONSTRAINT "purchase_orders_org_idem_key" UNIQUE ("organization_id", "idempotency_key"),
  CONSTRAINT "purchase_orders_supplier_fkey" FOREIGN KEY ("organization_id", "supplier_id") REFERENCES "public"."suppliers" ("organization_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "purchase_orders_location_fkey" FOREIGN KEY ("organization_id", "location_id") REFERENCES "public"."locations" ("organization_id", "id") ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS "purchase_orders_org_status_idx" ON "public"."purchase_orders" ("organization_id", "status", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "public"."purchase_order_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "purchase_order_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "sku_snapshot" VARCHAR(64) NOT NULL,
  "product_name_snapshot" VARCHAR(200) NOT NULL,
  "hsn_code_snapshot" VARCHAR(16),
  "gst_rate_bps" INTEGER NOT NULL DEFAULT 0,
  "ordered_qty" INTEGER NOT NULL,
  "received_qty" INTEGER NOT NULL DEFAULT 0,
  "unit_cost_paise" BIGINT NOT NULL,
  "tax_paise" BIGINT NOT NULL DEFAULT 0,
  "line_total_paise" BIGINT NOT NULL DEFAULT 0,
  CONSTRAINT "purchase_order_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "purchase_order_items_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "purchase_order_items_po_fkey" FOREIGN KEY ("organization_id", "purchase_order_id") REFERENCES "public"."purchase_orders" ("organization_id", "id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "purchase_order_items_org_po_idx" ON "public"."purchase_order_items" ("organization_id", "purchase_order_id");

CREATE TABLE IF NOT EXISTS "public"."goods_receipt_notes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "grn_number" VARCHAR(64) NOT NULL,
  "purchase_order_id" UUID,
  "supplier_id" UUID,
  "location_id" UUID NOT NULL,
  "status" VARCHAR(24) NOT NULL DEFAULT 'QC_PENDING',
  "notes" TEXT,
  "idempotency_key" VARCHAR(128) NOT NULL,
  "received_by_user_id" UUID NOT NULL,
  "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "qc_by_user_id" UUID,
  "qc_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "goods_receipt_notes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "goods_receipt_notes_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "goods_receipt_notes_org_number_key" UNIQUE ("organization_id", "grn_number"),
  CONSTRAINT "goods_receipt_notes_org_idem_key" UNIQUE ("organization_id", "idempotency_key"),
  CONSTRAINT "goods_receipt_notes_po_fkey" FOREIGN KEY ("organization_id", "purchase_order_id") REFERENCES "public"."purchase_orders" ("organization_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "goods_receipt_notes_location_fkey" FOREIGN KEY ("organization_id", "location_id") REFERENCES "public"."locations" ("organization_id", "id") ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS "goods_receipt_notes_org_loc_status_idx" ON "public"."goods_receipt_notes" ("organization_id", "location_id", "status");

CREATE TABLE IF NOT EXISTS "public"."goods_receipt_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "grn_id" UUID NOT NULL,
  "po_item_id" UUID,
  "variant_id" UUID NOT NULL,
  "bin_id" UUID,
  "received_qty" INTEGER NOT NULL,
  "accepted_qty" INTEGER NOT NULL DEFAULT 0,
  "damaged_qty" INTEGER NOT NULL DEFAULT 0,
  "rejected_qty" INTEGER NOT NULL DEFAULT 0,
  "qc_status" VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  "qc_notes" TEXT,
  "unit_cost_paise" BIGINT NOT NULL,
  CONSTRAINT "goods_receipt_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "goods_receipt_items_grn_fkey" FOREIGN KEY ("organization_id", "grn_id") REFERENCES "public"."goods_receipt_notes" ("organization_id", "id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "goods_receipt_items_org_grn_idx" ON "public"."goods_receipt_items" ("organization_id", "grn_id");

CREATE TABLE IF NOT EXISTS "public"."supplier_invoices" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "invoice_number" VARCHAR(64) NOT NULL,
  "supplier_id" UUID NOT NULL,
  "purchase_order_id" UUID,
  "grn_id" UUID,
  "invoice_date" TIMESTAMPTZ(6) NOT NULL,
  "due_date" TIMESTAMPTZ(6),
  "subtotal_paise" BIGINT NOT NULL DEFAULT 0,
  "tax_paise" BIGINT NOT NULL DEFAULT 0,
  "total_paise" BIGINT NOT NULL,
  "paid_paise" BIGINT NOT NULL DEFAULT 0,
  "status" VARCHAR(24) NOT NULL DEFAULT 'UNPAID',
  "notes" TEXT,
  "created_by_user_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "supplier_invoices_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "supplier_invoices_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "supplier_invoices_org_sup_inv_key" UNIQUE ("organization_id", "supplier_id", "invoice_number"),
  CONSTRAINT "supplier_invoices_supplier_fkey" FOREIGN KEY ("organization_id", "supplier_id") REFERENCES "public"."suppliers" ("organization_id", "id") ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS "supplier_invoices_org_status_idx" ON "public"."supplier_invoices" ("organization_id", "status");

CREATE TABLE IF NOT EXISTS "public"."supplier_payments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "payment_number" VARCHAR(64) NOT NULL,
  "supplier_id" UUID NOT NULL,
  "supplier_invoice_id" UUID,
  "amount_paise" BIGINT NOT NULL,
  "payment_method" VARCHAR(24) NOT NULL,
  "reference_number" VARCHAR(64),
  "paid_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "notes" TEXT,
  "idempotency_key" VARCHAR(128) NOT NULL,
  "recorded_by_user_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "supplier_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "supplier_payments_org_number_key" UNIQUE ("organization_id", "payment_number"),
  CONSTRAINT "supplier_payments_org_idem_key" UNIQUE ("organization_id", "idempotency_key"),
  CONSTRAINT "supplier_payments_supplier_fkey" FOREIGN KEY ("organization_id", "supplier_id") REFERENCES "public"."suppliers" ("organization_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "supplier_payments_invoice_fkey" FOREIGN KEY ("organization_id", "supplier_invoice_id") REFERENCES "public"."supplier_invoices" ("organization_id", "id") ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS "supplier_payments_org_sup_idx" ON "public"."supplier_payments" ("organization_id", "supplier_id");

-- 4. Point of Sale (POS)
CREATE TABLE IF NOT EXISTS "public"."pos_registers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "location_id" UUID NOT NULL,
  "code" VARCHAR(40) NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "pos_registers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "pos_registers_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "pos_registers_org_code_key" UNIQUE ("organization_id", "code"),
  CONSTRAINT "pos_registers_location_fkey" FOREIGN KEY ("organization_id", "location_id") REFERENCES "public"."locations" ("organization_id", "id") ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS "pos_registers_org_loc_idx" ON "public"."pos_registers" ("organization_id", "location_id");

CREATE TABLE IF NOT EXISTS "public"."pos_sessions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "register_id" UUID NOT NULL,
  "location_id" UUID NOT NULL,
  "session_number" VARCHAR(64) NOT NULL,
  "opened_by_user_id" UUID NOT NULL,
  "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "opening_float_paise" BIGINT NOT NULL DEFAULT 0,
  "closed_by_user_id" UUID,
  "closed_at" TIMESTAMPTZ(6),
  "expected_cash_paise" BIGINT NOT NULL DEFAULT 0,
  "counted_cash_paise" BIGINT,
  "cash_variance_paise" BIGINT,
  "total_sales_paise" BIGINT NOT NULL DEFAULT 0,
  "total_cash_paise" BIGINT NOT NULL DEFAULT 0,
  "total_upi_paise" BIGINT NOT NULL DEFAULT 0,
  "total_card_paise" BIGINT NOT NULL DEFAULT 0,
  "status" VARCHAR(16) NOT NULL DEFAULT 'OPEN',
  "closing_notes" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "pos_sessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "pos_sessions_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "pos_sessions_org_number_key" UNIQUE ("organization_id", "session_number"),
  CONSTRAINT "pos_sessions_register_fkey" FOREIGN KEY ("organization_id", "register_id") REFERENCES "public"."pos_registers" ("organization_id", "id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS "pos_sessions_open_register_uidx"
  ON "public"."pos_sessions" ("organization_id", "register_id")
  WHERE "status" = 'OPEN';
CREATE INDEX IF NOT EXISTS "pos_sessions_org_reg_status_idx" ON "public"."pos_sessions" ("organization_id", "register_id", "status");

CREATE TABLE IF NOT EXISTS "public"."pos_payments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "pos_session_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "payment_method" VARCHAR(16) NOT NULL,
  "amount_paise" BIGINT NOT NULL,
  "reference_number" VARCHAR(64),
  "created_by_user_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "pos_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "pos_payments_session_fkey" FOREIGN KEY ("organization_id", "pos_session_id") REFERENCES "public"."pos_sessions" ("organization_id", "id") ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS "pos_payments_org_sess_idx" ON "public"."pos_payments" ("organization_id", "pos_session_id");
CREATE INDEX IF NOT EXISTS "pos_payments_org_order_idx" ON "public"."pos_payments" ("organization_id", "order_id");

-- 5. Fail-Closed Row-Level Security & sidomni_app Grants for all Phase 06 tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'pick_lists',
    'pick_list_items',
    'cycle_count_sessions',
    'cycle_count_lines',
    'suppliers',
    'supplier_products',
    'purchase_orders',
    'purchase_order_items',
    'goods_receipt_notes',
    'goods_receipt_items',
    'supplier_invoices',
    'supplier_payments',
    'pos_registers',
    'pos_sessions',
    'pos_payments'
  ]
  LOOP
    EXECUTE format('ALTER TABLE "public".%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE "public".%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON "public".%I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON "public".%I USING (organization_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid) WITH CHECK (organization_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid)',
      tbl
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON "public".%I TO sidomni_app', tbl);
  END LOOP;
END $$;
