-- SidOmni Phase 03.1: OMS Integrity, Security & Reliability Hardening

-- 1. Separate return_status and refund_status on orders (preserving status as fulfilment status)
CREATE TYPE "OrderReturnStatus" AS ENUM ('NONE', 'PARTIAL_REQUESTED', 'REQUESTED', 'PARTIAL_RETURNED', 'RETURNED');
CREATE TYPE "OrderRefundStatus" AS ENUM ('NONE', 'PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED');
CREATE TYPE "InvoiceDocumentType" AS ENUM ('TAX_INVOICE', 'CREDIT_NOTE');

ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "return_status" "OrderReturnStatus" NOT NULL DEFAULT 'NONE',
  ADD COLUMN IF NOT EXISTS "refund_status" "OrderRefundStatus" NOT NULL DEFAULT 'NONE';

-- 2. Track initial_qty on order_reservations and enforce valid status values
ALTER TABLE "order_reservations"
  ADD COLUMN IF NOT EXISTS "initial_qty" INTEGER;

UPDATE "order_reservations" SET "initial_qty" = "reserved_qty" WHERE "initial_qty" IS NULL;

ALTER TABLE "order_reservations"
  ALTER COLUMN "initial_qty" SET NOT NULL;

ALTER TABLE "order_reservations"
  DROP CONSTRAINT IF EXISTS "order_reservations_status_check",
  ADD CONSTRAINT "order_reservations_status_check" CHECK ("status" IN ('ACTIVE', 'CONSUMED', 'RELEASED', 'EXPIRED')),
  DROP CONSTRAINT IF EXISTS "order_reservations_initial_qty_check",
  ADD CONSTRAINT "order_reservations_initial_qty_check" CHECK ("initial_qty" > 0 AND "reserved_qty" <= "initial_qty");

CREATE INDEX IF NOT EXISTS "order_reservations_expiry_idx"
  ON "order_reservations"("organization_id", "status", "expires_at")
  WHERE "status" = 'ACTIVE' AND "expires_at" IS NOT NULL;

-- 3. Unique non-empty refund_reference per organization (prevents duplicate refund recording)
CREATE UNIQUE INDEX IF NOT EXISTS "order_returns_org_refund_ref_unique_idx"
  ON "order_returns"("organization_id", "refund_reference")
  WHERE "refund_reference" IS NOT NULL;

-- 4. Immutable invoice snapshots, credit notes, void metadata, and non-negative invariants
ALTER TABLE "invoices"
  ADD COLUMN IF NOT EXISTS "document_type" "InvoiceDocumentType" NOT NULL DEFAULT 'TAX_INVOICE',
  ADD COLUMN IF NOT EXISTS "parent_invoice_id" UUID,
  ADD COLUMN IF NOT EXISTS "seller_snapshot_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "customer_snapshot_json" JSONB,
  ADD COLUMN IF NOT EXISTS "address_snapshot_json" JSONB,
  ADD COLUMN IF NOT EXISTS "items_snapshot_json" JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "void_reason" TEXT;

ALTER TABLE "invoices"
  DROP CONSTRAINT IF EXISTS "invoices_amounts_non_negative",
  ADD CONSTRAINT "invoices_amounts_non_negative" CHECK (
    "subtotal_paise" >= 0 AND "discount_paise" >= 0 AND "cgst_paise" >= 0
    AND "sgst_paise" >= 0 AND "igst_paise" >= 0 AND "shipping_paise" >= 0 AND "total_paise" >= 0
  );

DROP INDEX IF EXISTS "invoices_active_order_unique_idx";
CREATE UNIQUE INDEX "invoices_active_order_unique_idx"
  ON "invoices"("organization_id", "order_id")
  WHERE "status" = 'ISSUED' AND "document_type" = 'TAX_INVOICE';

-- Prevent silent mutation of issued invoice amounts and immutable snapshots
CREATE OR REPLACE FUNCTION public.prevent_issued_invoice_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'VOID' THEN
    RAISE EXCEPTION 'VOID invoices are immutable';
  END IF;
  IF OLD.status = 'ISSUED' AND (
    NEW.invoice_number IS DISTINCT FROM OLD.invoice_number OR
    NEW.financial_year IS DISTINCT FROM OLD.financial_year OR
    NEW.document_type IS DISTINCT FROM OLD.document_type OR
    NEW.subtotal_paise IS DISTINCT FROM OLD.subtotal_paise OR
    NEW.discount_paise IS DISTINCT FROM OLD.discount_paise OR
    NEW.cgst_paise IS DISTINCT FROM OLD.cgst_paise OR
    NEW.sgst_paise IS DISTINCT FROM OLD.sgst_paise OR
    NEW.igst_paise IS DISTINCT FROM OLD.igst_paise OR
    NEW.shipping_paise IS DISTINCT FROM OLD.shipping_paise OR
    NEW.total_paise IS DISTINCT FROM OLD.total_paise OR
    NEW.gst_summary_json IS DISTINCT FROM OLD.gst_summary_json OR
    NEW.seller_snapshot_json IS DISTINCT FROM OLD.seller_snapshot_json OR
    NEW.customer_snapshot_json IS DISTINCT FROM OLD.customer_snapshot_json OR
    NEW.address_snapshot_json IS DISTINCT FROM OLD.address_snapshot_json OR
    NEW.items_snapshot_json IS DISTINCT FROM OLD.items_snapshot_json
  ) THEN
    RAISE EXCEPTION 'Issued invoice snapshots and amounts cannot be mutated';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "trg_prevent_issued_invoice_mutation" ON "invoices";
CREATE TRIGGER "trg_prevent_issued_invoice_mutation"
  BEFORE UPDATE ON "invoices"
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_issued_invoice_mutation();

-- 5. Exclusive worker lease fencing token on import_jobs
ALTER TABLE "import_jobs"
  ADD COLUMN IF NOT EXISTS "lease_token" VARCHAR(64);

-- 6. Payload-hash-based OMS idempotency table
CREATE TABLE IF NOT EXISTS "oms_idempotency_keys" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "idempotency_key" VARCHAR(160) NOT NULL,
  "operation" VARCHAR(64) NOT NULL,
  "payload_hash" VARCHAR(64) NOT NULL,
  "resource_type" VARCHAR(64) NOT NULL,
  "resource_id" UUID NOT NULL,
  "location_id" UUID,
  "response_json" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  CONSTRAINT "oms_idempotency_keys_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "oms_idempotency_keys_unique" UNIQUE ("organization_id", "idempotency_key"),
  CONSTRAINT "oms_idempotency_keys_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
);

ALTER TABLE "oms_idempotency_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "oms_idempotency_keys" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tenant_isolation_oms_idempotency_keys" ON "oms_idempotency_keys";
CREATE POLICY "tenant_isolation_oms_idempotency_keys" ON "oms_idempotency_keys"
  USING ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
REVOKE ALL ON TABLE "oms_idempotency_keys" FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sidomni_app') THEN
    GRANT SELECT, INSERT ON "oms_idempotency_keys" TO sidomni_app;
  END IF;
END
$$;
