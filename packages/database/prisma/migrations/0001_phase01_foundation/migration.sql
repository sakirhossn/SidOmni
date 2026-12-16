-- SidOmni Phase 01: Identity, Organization, RBAC, Session Security & FORCE RLS Migration
-- Executed by sidomni_migrator (schema owner). Never executed by sidomni_app.

-- gen_random_uuid() is built into PostgreSQL 13+ core (no superuser extension needed)

-- 1. Core Tables
CREATE TABLE IF NOT EXISTS "organizations" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "name" VARCHAR(160) NOT NULL,
  "slug" VARCHAR(80) NOT NULL UNIQUE,
  "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "organization_settings" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL UNIQUE REFERENCES "organizations"("id") ON DELETE CASCADE,
  "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
  "business_timezone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  "financial_year_start_month" INTEGER NOT NULL DEFAULT 4 CHECK ("financial_year_start_month" BETWEEN 1 AND 12),
  "financial_year_end_month" INTEGER NOT NULL DEFAULT 3 CHECK ("financial_year_end_month" BETWEEN 1 AND 12),
  "inventory_valuation_method" VARCHAR(32) NOT NULL DEFAULT 'WEIGHTED_AVERAGE',
  "rounding_mode" VARCHAR(32) NOT NULL DEFAULT 'ROUND_HALF_UP',
  "pos_mode" VARCHAR(32) NOT NULL DEFAULT 'ONLINE_FIRST',
  "allow_negative_inventory" BOOLEAN NOT NULL DEFAULT FALSE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "user_profiles" (
  "id" UUID PRIMARY KEY,
  "email" VARCHAR(320) NOT NULL UNIQUE,
  "full_name" VARCHAR(160) NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
  "mfa_enrolled" BOOLEAN NOT NULL DEFAULT FALSE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "roles" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "code" VARCHAR(64) NOT NULL UNIQUE,
  "name" VARCHAR(100) NOT NULL,
  "description" VARCHAR(255),
  "is_system" BOOLEAN NOT NULL DEFAULT TRUE,
  "requires_mfa" BOOLEAN NOT NULL DEFAULT FALSE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "permissions" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "code" VARCHAR(96) NOT NULL UNIQUE,
  "description" VARCHAR(255),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "role_permissions" (
  "role_id" UUID NOT NULL REFERENCES "roles"("id") ON DELETE CASCADE,
  "permission_id" UUID NOT NULL REFERENCES "permissions"("id") ON DELETE CASCADE,
  PRIMARY KEY ("role_id", "permission_id")
);

CREATE TABLE IF NOT EXISTS "org_memberships" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "user_id" UUID NOT NULL REFERENCES "user_profiles"("id") ON DELETE CASCADE,
  "role_id" UUID NOT NULL REFERENCES "roles"("id") ON DELETE RESTRICT,
  "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  UNIQUE ("organization_id", "user_id"),
  UNIQUE ("organization_id", "id")
);
CREATE INDEX IF NOT EXISTS "idx_org_memberships_user_id" ON "org_memberships" ("user_id");

CREATE TABLE IF NOT EXISTS "user_sessions" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "user_id" UUID NOT NULL REFERENCES "user_profiles"("id") ON DELETE CASCADE,
  "token_jti_hash" VARCHAR(128) NOT NULL UNIQUE,
  "aal" VARCHAR(16) NOT NULL DEFAULT 'aal1',
  "auth_time" TIMESTAMPTZ(6) NOT NULL,
  "last_activity_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "revoked_at" TIMESTAMPTZ(6),
  "revoked_reason" VARCHAR(128),
  "ip_hash" VARCHAR(128),
  "user_agent" VARCHAR(255),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_user_sessions_org_user" ON "user_sessions" ("organization_id", "user_id");
CREATE INDEX IF NOT EXISTS "idx_user_sessions_expires_at" ON "user_sessions" ("expires_at");

CREATE TABLE IF NOT EXISTS "audit_logs" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE RESTRICT,
  "actor_user_id" UUID,
  "action" VARCHAR(96) NOT NULL,
  "resource_type" VARCHAR(64) NOT NULL,
  "resource_id" VARCHAR(128),
  "correlation_id" VARCHAR(64) NOT NULL,
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_audit_logs_org_created" ON "audit_logs" ("organization_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_audit_logs_actor" ON "audit_logs" ("actor_user_id");

CREATE TABLE IF NOT EXISTS "worker_heartbeats" (
  "worker_id" VARCHAR(128) PRIMARY KEY,
  "status" VARCHAR(32) NOT NULL,
  "last_seen_at" TIMESTAMPTZ(6) NOT NULL,
  "active_jobs" INTEGER NOT NULL DEFAULT 0,
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- 2. Fail-Closed Row-Level Security (RLS) on all tenant-scoped tables
-- Missing or empty app.current_org_id evaluates NULLIF(..., '')::uuid to NULL, failing closed.
ALTER TABLE "organization_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organization_settings" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tenant_isolation_org_settings" ON "organization_settings";
CREATE POLICY "tenant_isolation_org_settings" ON "organization_settings"
  USING ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE "org_memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "org_memberships" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tenant_isolation_org_memberships" ON "org_memberships";
CREATE POLICY "tenant_isolation_org_memberships" ON "org_memberships"
  USING ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE "user_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "user_sessions" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tenant_isolation_user_sessions" ON "user_sessions";
CREATE POLICY "tenant_isolation_user_sessions" ON "user_sessions"
  USING ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tenant_isolation_audit_logs" ON "audit_logs";
CREATE POLICY "tenant_isolation_audit_logs" ON "audit_logs"
  USING ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

-- 3. Append-Only & Least-Privilege Grants for sidomni_app
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sidomni_app') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM sidomni_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      "organizations",
      "organization_settings",
      "user_profiles",
      "org_memberships",
      "user_sessions",
      "worker_heartbeats"
    TO sidomni_app;

    GRANT SELECT ON "roles", "permissions", "role_permissions" TO sidomni_app;

    -- audit_logs is strictly append-only for sidomni_app
    GRANT SELECT, INSERT ON "audit_logs" TO sidomni_app;
    REVOKE UPDATE, DELETE ON "audit_logs" FROM sidomni_app;
  END IF;
END
$$;
