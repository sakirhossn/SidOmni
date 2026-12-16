-- SidOmni Phase 02.2: Explicit Location Scopes, Import Outbox Tracking & Export Permission Snapshots

CREATE TYPE "LocationAccessScope" AS ENUM ('ALL_LOCATIONS', 'ASSIGNED_LOCATIONS', 'NO_LOCATIONS');

ALTER TABLE "org_memberships"
  ADD COLUMN IF NOT EXISTS "location_scope" "LocationAccessScope" NOT NULL DEFAULT 'NO_LOCATIONS';

-- Migrate existing memberships without silently expanding location-scoped roles or removing valid access:
-- 1) Memberships with explicit user_location_access rows -> ASSIGNED_LOCATIONS
UPDATE "org_memberships" m
SET "location_scope" = 'ASSIGNED_LOCATIONS'
WHERE EXISTS (
  SELECT 1 FROM "user_location_access" ula
  WHERE ula."organization_id" = m."organization_id" AND ula."user_id" = m."user_id"
);

-- 2) Non-location-scoped roles without explicit rows -> ALL_LOCATIONS
UPDATE "org_memberships" m
SET "location_scope" = 'ALL_LOCATIONS'
FROM "roles" r
WHERE r."id" = m."role_id"
  AND r."code" IN ('ORG_OWNER', 'ADMIN', 'OPS_MANAGER', 'CATALOGUE_MANAGER', 'INVENTORY_MANAGER', 'ACCOUNTANT', 'AUDITOR')
  AND NOT EXISTS (
    SELECT 1 FROM "user_location_access" ula
    WHERE ula."organization_id" = m."organization_id" AND ula."user_id" = m."user_id"
  );

-- 3) Remaining location-scoped roles (WAREHOUSE_STAFF, CASHIER, CUSTOMER_SUPPORT) without rows stay NO_LOCATIONS (fail closed).

ALTER TABLE "import_jobs"
  ADD COLUMN IF NOT EXISTS "column_mapping_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "outbox_dispatched_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "outbox_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "last_error" TEXT;

ALTER TABLE "export_jobs"
  ADD COLUMN IF NOT EXISTS "required_cost_read" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "location_scope_snapshot" JSONB;
