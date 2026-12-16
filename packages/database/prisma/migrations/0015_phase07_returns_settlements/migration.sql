-- SidOmni Phase 07: Returns/RTO Extensions & Marketplace Settlement Reconciliation

ALTER TABLE "public"."order_returns"
  ADD COLUMN IF NOT EXISTS "return_type" VARCHAR(24) NOT NULL DEFAULT 'CUSTOMER_RETURN',
  ADD COLUMN IF NOT EXISTS "inspection_notes" TEXT,
  ADD COLUMN IF NOT EXISTS "replacement_order_id" UUID;

ALTER TABLE "public"."order_return_items"
  ADD COLUMN IF NOT EXISTS "restock_qty" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "damaged_qty" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "rejected_qty" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "condition" VARCHAR(24) NOT NULL DEFAULT 'GOOD';

CREATE TABLE IF NOT EXISTS "public"."marketplace_settlements" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "channel_account_id" UUID,
  "platform" VARCHAR(32) NOT NULL,
  "settlement_ref" VARCHAR(128) NOT NULL,
  "settlement_date" TIMESTAMPTZ(6) NOT NULL,
  "gross_sales_paise" BIGINT NOT NULL DEFAULT 0,
  "commission_paise" BIGINT NOT NULL DEFAULT 0,
  "shipping_fee_paise" BIGINT NOT NULL DEFAULT 0,
  "collection_fee_paise" BIGINT NOT NULL DEFAULT 0,
  "ads_deduction_paise" BIGINT NOT NULL DEFAULT 0,
  "refund_deduction_paise" BIGINT NOT NULL DEFAULT 0,
  "tds_paise" BIGINT NOT NULL DEFAULT 0,
  "tcs_paise" BIGINT NOT NULL DEFAULT 0,
  "other_adjustment_paise" BIGINT NOT NULL DEFAULT 0,
  "net_settlement_paise" BIGINT NOT NULL DEFAULT 0,
  "actual_paid_paise" BIGINT NOT NULL DEFAULT 0,
  "variance_paise" BIGINT NOT NULL DEFAULT 0,
  "matched_count" INTEGER NOT NULL DEFAULT 0,
  "unmatched_count" INTEGER NOT NULL DEFAULT 0,
  "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING_RECONCILIATION',
  "file_hash" VARCHAR(64) NOT NULL,
  "imported_by_user_id" UUID NOT NULL,
  "reconciled_by_user_id" UUID,
  "reconciled_at" TIMESTAMPTZ(6),
  "notes" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "marketplace_settlements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "marketplace_settlements_org_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "marketplace_settlements_org_plat_ref_key" UNIQUE ("organization_id", "platform", "settlement_ref"),
  CONSTRAINT "marketplace_settlements_org_plat_hash_key" UNIQUE ("organization_id", "platform", "file_hash")
);
CREATE INDEX IF NOT EXISTS "marketplace_settlements_org_status_date_idx"
  ON "public"."marketplace_settlements" ("organization_id", "status", "settlement_date" DESC);

CREATE TABLE IF NOT EXISTS "public"."marketplace_settlement_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "settlement_id" UUID NOT NULL,
  "external_order_id" VARCHAR(128) NOT NULL,
  "order_id" UUID,
  "external_sku" VARCHAR(64),
  "transaction_type" VARCHAR(24) NOT NULL DEFAULT 'ORDER',
  "gross_sales_paise" BIGINT NOT NULL DEFAULT 0,
  "commission_paise" BIGINT NOT NULL DEFAULT 0,
  "shipping_fee_paise" BIGINT NOT NULL DEFAULT 0,
  "collection_fee_paise" BIGINT NOT NULL DEFAULT 0,
  "ads_deduction_paise" BIGINT NOT NULL DEFAULT 0,
  "refund_deduction_paise" BIGINT NOT NULL DEFAULT 0,
  "tds_paise" BIGINT NOT NULL DEFAULT 0,
  "tcs_paise" BIGINT NOT NULL DEFAULT 0,
  "other_adjustment_paise" BIGINT NOT NULL DEFAULT 0,
  "net_amount_paise" BIGINT NOT NULL DEFAULT 0,
  "match_status" VARCHAR(24) NOT NULL DEFAULT 'UNMATCHED',
  "discrepancy_reason" TEXT,
  "resolved_by_user_id" UUID,
  "resolved_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "marketplace_settlement_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "marketplace_settlement_lines_settlement_fkey"
    FOREIGN KEY ("organization_id", "settlement_id")
    REFERENCES "public"."marketplace_settlements" ("organization_id", "id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "marketplace_settlement_lines_org_set_match_idx"
  ON "public"."marketplace_settlement_lines" ("organization_id", "settlement_id", "match_status");
CREATE INDEX IF NOT EXISTS "marketplace_settlement_lines_org_ext_ord_idx"
  ON "public"."marketplace_settlement_lines" ("organization_id", "external_order_id");

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['marketplace_settlements', 'marketplace_settlement_lines']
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
