-- SidOmni Phase 04 Step 1: Final OMS Corrections (Virtual-Kit Snapshots & Invariants)

ALTER TABLE "order_items"
  ADD COLUMN IF NOT EXISTS "component_snapshots_json" JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE "order_reservations"
  ADD COLUMN IF NOT EXISTS "component_snapshots_json" JSONB NOT NULL DEFAULT '[]'::jsonb;
