-- SidOmni Phase 02.1: Inventory Integrity, Idempotency Binding, Import Row Tracking & Export Jobs

ALTER TYPE "ImportJobStatus" ADD VALUE IF NOT EXISTS 'PARTIALLY_FAILED';
ALTER TYPE "ImportJobStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

ALTER TABLE "inventory_movements"
  ADD COLUMN IF NOT EXISTS "idempotency_operation" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "idempotency_hash" VARCHAR(64);

ALTER TABLE "import_jobs"
  ADD COLUMN IF NOT EXISTS "skipped_rows" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "failed_rows" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "claimed_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "claimed_by" VARCHAR(128);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'import_jobs_organization_id_id_key'
  ) THEN
    ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_organization_id_id_key" UNIQUE ("organization_id", "id");
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS "import_job_rows" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "job_id" UUID NOT NULL,
  "row_number" INTEGER NOT NULL,
  "row_hash" VARCHAR(64) NOT NULL,
  "row_data" JSONB NOT NULL,
  "status" VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  "error_message" TEXT,
  "applied_at" TIMESTAMPTZ(6),
  UNIQUE ("organization_id", "job_id", "row_number"),
  FOREIGN KEY ("organization_id", "job_id") REFERENCES "import_jobs"("organization_id", "id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "import_job_rows_org_job_status_idx"
  ON "import_job_rows" ("organization_id", "job_id", "status");

CREATE TABLE IF NOT EXISTS "export_jobs" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "export_type" VARCHAR(32) NOT NULL,
  "format" VARCHAR(16) NOT NULL,
  "filters_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "status" VARCHAR(24) NOT NULL DEFAULT 'QUEUED',
  "record_count" INTEGER NOT NULL DEFAULT 0,
  "storage_key" VARCHAR(255),
  "error_message" TEXT,
  "created_by_user_id" UUID NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "completed_at" TIMESTAMPTZ(6)
);
CREATE INDEX IF NOT EXISTS "export_jobs_org_created_idx"
  ON "export_jobs" ("organization_id", "created_at" DESC);

-- FORCE ROW LEVEL SECURITY + Least-Privilege Grants
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['import_job_rows', 'export_jobs']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS "tenant_isolation_%s" ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation_%s" ON %I USING ("organization_id" = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid) WITH CHECK ("organization_id" = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid)',
      tbl, tbl
    );
    EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC', tbl);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sidomni_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO sidomni_app', tbl);
    END IF;
  END LOOP;
END
$$;
