-- SidOmni Phase 01.1: Security Remediation Migration
-- 1. Session state machine & provider_session_id + step_up_verified_at
-- 2. Controlled RBAC catalog seeding in migration (NOT at app runtime)
-- 3. Narrowly scoped SECURITY DEFINER functions for membership discovery, org switching, and atomic first-owner onboarding
-- 4. Least-privilege grant hardening (revoke PUBLIC, protect RBAC catalog)

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SessionStatus') THEN
    CREATE TYPE "SessionStatus" AS ENUM ('ACTIVE', 'REVOKED', 'EXPIRED');
  END IF;
END
$$;

ALTER TABLE "user_sessions"
  DROP COLUMN IF EXISTS "token_jti_hash",
  ADD COLUMN IF NOT EXISTS "provider_session_id" VARCHAR(128),
  ADD COLUMN IF NOT EXISTS "status" "SessionStatus" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS "step_up_verified_at" TIMESTAMPTZ(6);

-- Backfill safety if any rows existed during dev
DELETE FROM "user_sessions" WHERE "provider_session_id" IS NULL;
ALTER TABLE "user_sessions" ALTER COLUMN "provider_session_id" SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "user_sessions_provider_session_id_key"
  ON "user_sessions" ("provider_session_id");

-- Seed all 10 system roles and 24 permissions idempotently in migration
INSERT INTO "roles" ("code", "name", "description", "is_system", "requires_mfa") VALUES
  ('ORG_OWNER', 'Organization Owner', 'Full organization authority (MFA mandatory)', TRUE, TRUE),
  ('ADMIN', 'Administrator', 'Organization administration (MFA mandatory)', TRUE, TRUE),
  ('OPS_MANAGER', 'Operations Manager', 'Orders, inventory, and channels operations (MFA mandatory)', TRUE, TRUE),
  ('CATALOGUE_MANAGER', 'Catalogue Manager', 'Master catalogue and channel listings', TRUE, FALSE),
  ('INVENTORY_MANAGER', 'Inventory Manager', 'Stock balances, adjustments, and transfers', TRUE, FALSE),
  ('WAREHOUSE_STAFF', 'Warehouse Staff', 'Picking, packing, and cycle counts', TRUE, FALSE),
  ('ACCOUNTANT', 'Accountant', 'Finance, GST, refunds, and settlements (MFA mandatory)', TRUE, TRUE),
  ('CASHIER', 'Cashier', 'Point of Sale register operations', TRUE, FALSE),
  ('CUSTOMER_SUPPORT', 'Customer Support', 'Order support and customer inquiries', TRUE, FALSE),
  ('AUDITOR', 'Auditor', 'Read-only audit, finance, and inventory oversight', TRUE, FALSE)
ON CONFLICT ("code") DO UPDATE SET
  "name" = EXCLUDED."name",
  "requires_mfa" = EXCLUDED."requires_mfa";

INSERT INTO "permissions" ("code", "description") VALUES
  ('org:read', 'Read organization metadata and settings'),
  ('org:settings:update', 'Update organization settings'),
  ('user:read', 'Read organization users and roles'),
  ('user:admin', 'Administer organization users'),
  ('role:assign', 'Assign or modify user roles'),
  ('audit:read', 'Read audit logs'),
  ('session:revoke_all', 'Revoke all active user sessions'),
  ('gstin:update', 'Update organization GSTIN registrations'),
  ('catalogue:read', 'Read master product catalogue'),
  ('catalogue:write', 'Create and update master products'),
  ('inventory:read', 'Read inventory balances and movements'),
  ('inventory:adjust', 'Create inventory adjustments and transfers'),
  ('warehouse:operate', 'Execute warehouse picking/packing/GRN'),
  ('order:read', 'Read orders'),
  ('order:manage', 'Manage order lifecycle and fulfilment'),
  ('pos:operate', 'Operate Point of Sale billing'),
  ('finance:read', 'Read invoices, settlements, and GST summaries'),
  ('refund:approve', 'Approve customer refunds'),
  ('channel:read', 'Read sales channels and sync status'),
  ('channel:credentials', 'Manage marketplace API credentials'),
  ('export:financial', 'Export financial and GST reports'),
  ('export:customer', 'Export customer records'),
  ('support:read', 'Read customer support tickets/orders'),
  ('support:respond', 'Respond to customer support inquiries')
ON CONFLICT ("code") DO NOTHING;

-- Assign ORG_OWNER all permissions
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r CROSS JOIN "permissions" p
WHERE r."code" = 'ORG_OWNER'
ON CONFLICT DO NOTHING;

-- Assign ADMIN all permissions
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r CROSS JOIN "permissions" p
WHERE r."code" = 'ADMIN'
ON CONFLICT DO NOTHING;

-- Narrowly scoped SECURITY DEFINER helper: membership discovery for verified user_id
CREATE OR REPLACE FUNCTION "app_list_user_memberships"(p_user_id UUID)
RETURNS TABLE (
  organization_id UUID,
  organization_name VARCHAR(160),
  organization_slug VARCHAR(80),
  role_code VARCHAR(64)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    o.id AS organization_id,
    o.name AS organization_name,
    o.slug AS organization_slug,
    r.code AS role_code
  FROM public.org_memberships m
  INNER JOIN public.organizations o ON o.id = m.organization_id
  INNER JOIN public.roles r ON r.id = m.role_id
  INNER JOIN public.user_profiles u ON u.id = m.user_id
  WHERE m.user_id = p_user_id
    AND m.is_active = TRUE
    AND o.is_active = TRUE
    AND u.is_active = TRUE;
$$;

-- Narrowly scoped SECURITY DEFINER helper: atomic org switch for an ACTIVE session
CREATE OR REPLACE FUNCTION "app_switch_session_org"(
  p_session_id UUID,
  p_user_id UUID,
  p_target_org_id UUID,
  p_correlation_id VARCHAR(64)
)
RETURNS TABLE (role_code VARCHAR(64))
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_membership_id UUID;
  v_role_code VARCHAR(64);
  v_prev_org_id UUID;
BEGIN
  SELECT m.id, r.code INTO v_membership_id, v_role_code
  FROM public.org_memberships m
  INNER JOIN public.roles r ON r.id = m.role_id
  INNER JOIN public.organizations o ON o.id = m.organization_id
  WHERE m.organization_id = p_target_org_id
    AND m.user_id = p_user_id
    AND m.is_active = TRUE
    AND o.is_active = TRUE;

  IF v_membership_id IS NULL THEN
    RAISE EXCEPTION 'ORG_ACCESS_DENIED';
  END IF;

  SELECT s.organization_id INTO v_prev_org_id
  FROM public.user_sessions s
  WHERE s.id = p_session_id
    AND s.user_id = p_user_id
    AND s.status = 'ACTIVE'
    AND s.revoked_at IS NULL
    AND s.expires_at > NOW()
  FOR UPDATE;

  IF v_prev_org_id IS NULL THEN
    RAISE EXCEPTION 'SESSION_INVALID';
  END IF;

  UPDATE public.user_sessions
  SET organization_id = p_target_org_id,
      last_activity_at = NOW()
  WHERE id = p_session_id;

  INSERT INTO public.audit_logs (
    organization_id, actor_user_id, action, resource_type, resource_id, correlation_id, metadata
  ) VALUES (
    p_target_org_id,
    p_user_id,
    'ORG_SWITCHED',
    'org_membership',
    v_membership_id::text,
    p_correlation_id,
    jsonb_build_object('fromOrganizationId', v_prev_org_id, 'toOrganizationId', p_target_org_id)
  );

  RETURN QUERY SELECT v_role_code;
END;
$$;

-- Atomic first-owner onboarding with PostgreSQL advisory lock (prevents race conditions)
CREATE OR REPLACE FUNCTION "app_onboard_first_organization"(
  p_user_id UUID,
  p_email VARCHAR(320),
  p_full_name VARCHAR(160),
  p_org_name VARCHAR(160),
  p_org_slug VARCHAR(80),
  p_correlation_id VARCHAR(64)
)
RETURNS TABLE (organization_id UUID, organization_slug VARCHAR(80))
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_id UUID;
  v_owner_role_id UUID;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('sidomni_first_owner_onboarding'));

  IF EXISTS (SELECT 1 FROM public.organizations) THEN
    RAISE EXCEPTION 'ONBOARDING_CLOSED';
  END IF;

  SELECT id INTO v_owner_role_id FROM public.roles WHERE code = 'ORG_OWNER';
  IF v_owner_role_id IS NULL THEN
    RAISE EXCEPTION 'OWNER_ROLE_MISSING';
  END IF;

  INSERT INTO public.organizations (name, slug)
  VALUES (p_org_name, p_org_slug)
  RETURNING id INTO v_org_id;

  PERFORM set_config('app.current_org_id', v_org_id::text, true);

  INSERT INTO public.organization_settings (organization_id)
  VALUES (v_org_id);

  INSERT INTO public.user_profiles (id, email, full_name)
  VALUES (p_user_id, p_email, p_full_name)
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    full_name = EXCLUDED.full_name;

  INSERT INTO public.org_memberships (organization_id, user_id, role_id)
  VALUES (v_org_id, p_user_id, v_owner_role_id);

  INSERT INTO public.audit_logs (
    organization_id, actor_user_id, action, resource_type, resource_id, correlation_id
  ) VALUES (
    v_org_id, p_user_id, 'FIRST_OWNER_ONBOARDED', 'organization', v_org_id::text, p_correlation_id
  );

  RETURN QUERY SELECT v_org_id, p_org_slug;
END;
$$;

-- Harden PUBLIC and function/table privileges
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sidomni_app') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM sidomni_app;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM sidomni_app;

    -- Read-only on RBAC catalog & organizations (onboarding uses SECURITY DEFINER)
    GRANT SELECT ON "organizations", "roles", "permissions", "role_permissions" TO sidomni_app;
    GRANT SELECT, INSERT, UPDATE ON "organization_settings", "user_profiles", "org_memberships", "user_sessions" TO sidomni_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "worker_heartbeats" TO sidomni_app;
    GRANT SELECT, INSERT ON "audit_logs" TO sidomni_app;

    GRANT EXECUTE ON FUNCTION "app_list_user_memberships"(UUID) TO sidomni_app;
    GRANT EXECUTE ON FUNCTION "app_switch_session_org"(UUID, UUID, UUID, VARCHAR) TO sidomni_app;
    GRANT EXECUTE ON FUNCTION "app_onboard_first_organization"(UUID, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO sidomni_app;
  END IF;
END
$$;
