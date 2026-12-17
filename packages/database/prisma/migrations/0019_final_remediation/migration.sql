-- Phase 09 Final Remediation: Append-Only Triggers, Least-Privilege Revokes, Concurrency & Queue Indexes, Function Search Path, and RBAC Seed Sync

-- 1. Append-only DB triggers for audit_logs, inventory_movements, and order_events (defense-in-depth beyond REVOKE)
CREATE OR REPLACE FUNCTION public.prevent_append_only_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'Table % is strictly append-only; % is not permitted', TG_TABLE_NAME, TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

DROP TRIGGER IF EXISTS trg_inventory_movements_append_only ON public.inventory_movements;
CREATE TRIGGER trg_inventory_movements_append_only
  BEFORE UPDATE OR DELETE ON public.inventory_movements
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

DROP TRIGGER IF EXISTS trg_order_events_append_only ON public.order_events;
CREATE TRIGGER trg_order_events_append_only
  BEFORE UPDATE OR DELETE ON public.order_events
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

-- 2. Harden search_path on existing security/trigger functions
ALTER FUNCTION public.prevent_issued_invoice_mutation() SET search_path = pg_catalog, public;
ALTER FUNCTION public.lookup_channel_account_org(UUID) SET search_path = pg_catalog, public;

-- 3. Revoke default PUBLIC privileges on tables created in 0012, 0013, and 0015
REVOKE ALL ON TABLE
  public.channel_file_imports,
  public.pick_lists,
  public.pick_list_items,
  public.cycle_count_sessions,
  public.cycle_count_lines,
  public.suppliers,
  public.supplier_products,
  public.purchase_orders,
  public.purchase_order_items,
  public.goods_receipt_notes,
  public.goods_receipt_items,
  public.supplier_invoices,
  public.supplier_payments,
  public.pos_registers,
  public.pos_sessions,
  public.pos_payments,
  public.marketplace_settlements,
  public.marketplace_settlement_lines
FROM PUBLIC;

-- 4. Drop duplicate partial unique index on order_returns (keep order_returns_org_refund_ref_unique_idx from 0008)
DROP INDEX IF EXISTS public.order_returns_org_refund_ref_uidx;

-- 5. Concurrency & worker recovery indexes
CREATE UNIQUE INDEX IF NOT EXISTS uq_channel_sync_jobs_active_reconcile
  ON public.channel_sync_jobs (organization_id, channel_account_id)
  WHERE job_type = 'RECONCILE' AND status IN ('QUEUED', 'PROCESSING');

CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_sessions_open_register
  ON public.pos_sessions (organization_id, register_id)
  WHERE status = 'OPEN';

CREATE INDEX IF NOT EXISTS idx_import_jobs_outbox_recovery
  ON public.import_jobs (organization_id, status, outbox_dispatched_at, created_at)
  WHERE status IN ('QUEUED', 'PROCESSING');

CREATE INDEX IF NOT EXISTS idx_channel_sync_jobs_recovery
  ON public.channel_sync_jobs (organization_id, status, next_retry_at, claimed_at)
  WHERE status IN ('QUEUED', 'PROCESSING');

CREATE INDEX IF NOT EXISTS idx_order_returns_org_order
  ON public.order_returns (organization_id, order_id);

-- 6. Seed missing RBAC permissions (pos:manage, purchasing:*) idempotently
INSERT INTO public.permissions (id, code, description)
VALUES
  (gen_random_uuid(), 'pos:manage', 'Permission: pos:manage'),
  (gen_random_uuid(), 'purchasing:read', 'Permission: purchasing:read'),
  (gen_random_uuid(), 'purchasing:write', 'Permission: purchasing:write'),
  (gen_random_uuid(), 'purchasing:approve', 'Permission: purchasing:approve')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON (
  (r.code = 'ORG_OWNER' AND p.code IN ('pos:manage', 'purchasing:read', 'purchasing:write', 'purchasing:approve'))
  OR (r.code = 'ADMIN' AND p.code IN ('pos:manage', 'purchasing:read', 'purchasing:write', 'purchasing:approve'))
  OR (r.code = 'OPS_MANAGER' AND p.code IN ('pos:manage', 'purchasing:read', 'purchasing:write', 'purchasing:approve'))
  OR (r.code = 'INVENTORY_MANAGER' AND p.code IN ('purchasing:read', 'purchasing:write'))
  OR (r.code = 'ACCOUNTANT' AND p.code IN ('purchasing:read'))
  OR (r.code = 'AUDITOR' AND p.code IN ('purchasing:read'))
)
ON CONFLICT (role_id, permission_id) DO NOTHING;
