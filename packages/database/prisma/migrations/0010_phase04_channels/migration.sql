-- SidOmni Phase 04: Channel Adapter Framework & Own-Website Integrations
-- Tenant-isolated tables, FORCE RLS, multi-account external order identity, durable inbox/outbox & DLQ.

CREATE TYPE "ChannelAccountStatus" AS ENUM ('DISCONNECTED', 'CONNECTED', 'AUTH_EXPIRED', 'ERROR', 'PAUSED');
CREATE TYPE "ChannelSyncJobType" AS ENUM ('ORDER_PULL', 'CATALOGUE_PULL', 'INVENTORY_PUSH', 'TRACKING_PUSH', 'RECONCILE', 'WEBHOOK_PROCESS');
CREATE TYPE "ChannelSyncStatus" AS ENUM ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'DEAD_LETTER');
CREATE TYPE "ChannelWebhookStatus" AS ENUM ('RECEIVED', 'PROCESSING', 'PROCESSED', 'FAILED', 'DEAD_LETTER');
CREATE TYPE "ChannelExceptionStatus" AS ENUM ('OPEN', 'RESOLVED', 'DISCARDED');

CREATE TABLE "channel_accounts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "platform" "OrderChannelCode" NOT NULL,
  "account_name" VARCHAR(120) NOT NULL,
  "store_domain" VARCHAR(255),
  "default_location_id" UUID,
  "status" "ChannelAccountStatus" NOT NULL DEFAULT 'DISCONNECTED',
  "capabilities_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "field_ownership_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "encrypted_credentials_json" JSONB,
  "credential_key_version" VARCHAR(32) NOT NULL DEFAULT 'v1',
  "token_expires_at" TIMESTAMPTZ(6),
  "last_verified_at" TIMESTAMPTZ(6),
  "last_sync_at" TIMESTAMPTZ(6),
  "sync_cursor" VARCHAR(255),
  "last_error" TEXT,
  "created_by_user_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  CONSTRAINT "channel_accounts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "channel_accounts_org_id_unique" UNIQUE ("organization_id", "id"),
  CONSTRAINT "channel_accounts_org_plat_name_unique" UNIQUE ("organization_id", "platform", "account_name"),
  CONSTRAINT "channel_accounts_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
  CONSTRAINT "channel_accounts_loc_fkey" FOREIGN KEY ("organization_id", "default_location_id") REFERENCES "locations"("organization_id", "id") ON DELETE SET NULL
);
CREATE INDEX "channel_accounts_org_plat_idx" ON "channel_accounts"("organization_id", "platform", "status");

CREATE TABLE "channel_sku_mappings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "channel_account_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "external_product_id" VARCHAR(128),
  "external_variant_id" VARCHAR(128),
  "external_sku" VARCHAR(128) NOT NULL,
  "sync_inventory" BOOLEAN NOT NULL DEFAULT TRUE,
  "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
  "last_synced_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  CONSTRAINT "channel_sku_mappings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "channel_sku_mappings_org_id_unique" UNIQUE ("organization_id", "id"),
  CONSTRAINT "channel_sku_mappings_ext_sku_unique" UNIQUE ("organization_id", "channel_account_id", "external_sku"),
  CONSTRAINT "channel_sku_mappings_variant_unique" UNIQUE ("organization_id", "channel_account_id", "variant_id"),
  CONSTRAINT "channel_sku_mappings_acct_fkey" FOREIGN KEY ("organization_id", "channel_account_id") REFERENCES "channel_accounts"("organization_id", "id") ON DELETE CASCADE,
  CONSTRAINT "channel_sku_mappings_var_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE CASCADE
);

CREATE TABLE "channel_webhook_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "channel_account_id" UUID NOT NULL,
  "platform" "OrderChannelCode" NOT NULL,
  "external_event_id" VARCHAR(160) NOT NULL,
  "topic" VARCHAR(64) NOT NULL,
  "payload_hash" VARCHAR(64) NOT NULL,
  "raw_headers_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "payload_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "status" "ChannelWebhookStatus" NOT NULL DEFAULT 'RECEIVED',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "max_attempts" INTEGER NOT NULL DEFAULT 5,
  "next_retry_at" TIMESTAMPTZ(6),
  "dead_lettered_at" TIMESTAMPTZ(6),
  "last_error" TEXT,
  "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "processed_at" TIMESTAMPTZ(6),
  CONSTRAINT "channel_webhook_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "channel_webhook_events_unique" UNIQUE ("organization_id", "channel_account_id", "external_event_id"),
  CONSTRAINT "channel_webhook_events_acct_fkey" FOREIGN KEY ("organization_id", "channel_account_id") REFERENCES "channel_accounts"("organization_id", "id") ON DELETE CASCADE
);
CREATE INDEX "channel_webhook_events_status_idx" ON "channel_webhook_events"("organization_id", "status", "received_at" DESC);

CREATE TABLE "channel_sync_jobs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "channel_account_id" UUID NOT NULL,
  "job_type" "ChannelSyncJobType" NOT NULL,
  "direction" VARCHAR(16) NOT NULL DEFAULT 'INBOUND',
  "status" "ChannelSyncStatus" NOT NULL DEFAULT 'QUEUED',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "max_attempts" INTEGER NOT NULL DEFAULT 5,
  "idempotency_key" VARCHAR(160) NOT NULL,
  "payload_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "summary_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "last_error" TEXT,
  "outbox_dispatched_at" TIMESTAMPTZ(6),
  "dead_lettered_at" TIMESTAMPTZ(6),
  "claimed_at" TIMESTAMPTZ(6),
  "claimed_by" VARCHAR(128),
  "lease_token" VARCHAR(64),
  "created_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "completed_at" TIMESTAMPTZ(6),
  CONSTRAINT "channel_sync_jobs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "channel_sync_jobs_idemp_unique" UNIQUE ("organization_id", "idempotency_key"),
  CONSTRAINT "channel_sync_jobs_acct_fkey" FOREIGN KEY ("organization_id", "channel_account_id") REFERENCES "channel_accounts"("organization_id", "id") ON DELETE CASCADE
);
CREATE INDEX "channel_sync_jobs_org_acct_idx" ON "channel_sync_jobs"("organization_id", "channel_account_id", "created_at" DESC);

CREATE TABLE "channel_order_exceptions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "channel_account_id" UUID NOT NULL,
  "external_order_id" VARCHAR(128) NOT NULL,
  "external_sku" VARCHAR(128) NOT NULL,
  "reason" TEXT NOT NULL,
  "payload_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "status" "ChannelExceptionStatus" NOT NULL DEFAULT 'OPEN',
  "resolved_order_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "resolved_at" TIMESTAMPTZ(6),
  CONSTRAINT "channel_order_exceptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "channel_order_exceptions_unique" UNIQUE ("organization_id", "channel_account_id", "external_order_id", "external_sku"),
  CONSTRAINT "channel_order_exceptions_acct_fkey" FOREIGN KEY ("organization_id", "channel_account_id") REFERENCES "channel_accounts"("organization_id", "id") ON DELETE CASCADE
);
CREATE INDEX "channel_order_exceptions_status_idx" ON "channel_order_exceptions"("organization_id", "status", "created_at" DESC);

-- Scope external order uniqueness by (organization_id, channel_code, channel_account_id, external_order_id)
ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "channel_account_id" UUID;

ALTER TABLE "orders"
  DROP CONSTRAINT IF EXISTS "orders_channel_account_fkey",
  ADD CONSTRAINT "orders_channel_account_fkey" FOREIGN KEY ("organization_id", "channel_account_id") REFERENCES "channel_accounts"("organization_id", "id") ON DELETE SET NULL;

DROP INDEX IF EXISTS "orders_external_unique_idx";
CREATE UNIQUE INDEX "orders_external_unique_idx"
  ON "orders"("organization_id", "channel_code", COALESCE("channel_account_id", '00000000-0000-0000-0000-000000000000'::uuid), "external_order_id")
  WHERE "external_order_id" IS NOT NULL;

-- Enable & Force Row-Level Security on all Phase 04 tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'channel_accounts',
    'channel_sku_mappings',
    'channel_webhook_events',
    'channel_sync_jobs',
    'channel_order_exceptions'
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

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sidomni_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      "channel_accounts",
      "channel_sku_mappings",
      "channel_webhook_events",
      "channel_sync_jobs",
      "channel_order_exceptions"
    TO sidomni_app;
  END IF;
END
$$;

-- Minimal SECURITY DEFINER helper to resolve organization_id for public webhook ingress
CREATE OR REPLACE FUNCTION public.lookup_channel_account_org(p_account_id UUID)
RETURNS TABLE(organization_id UUID, platform "OrderChannelCode")
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT ca.organization_id, ca.platform
  FROM public.channel_accounts ca
  WHERE ca.id = p_account_id
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.lookup_channel_account_org(UUID) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sidomni_app') THEN
    GRANT EXECUTE ON FUNCTION public.lookup_channel_account_org(UUID) TO sidomni_app;
  END IF;
END
$$;
