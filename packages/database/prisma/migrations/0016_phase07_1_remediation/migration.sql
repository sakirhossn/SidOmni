-- Phase 07.1: Financial Accuracy, Reconciliation & Security Remediation

CREATE UNIQUE INDEX IF NOT EXISTS order_returns_org_refund_ref_uidx
  ON public.order_returns (organization_id, refund_reference)
  WHERE refund_reference IS NOT NULL;

ALTER TABLE public.marketplace_settlements
  ADD COLUMN IF NOT EXISTS location_id UUID NULL,
  ADD COLUMN IF NOT EXISTS accepted_variance_paise BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS correction_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_corrected_by_user_id UUID NULL,
  ADD COLUMN IF NOT EXISTS last_corrected_at TIMESTAMPTZ(6) NULL;

ALTER TABLE public.marketplace_settlement_lines
  ADD COLUMN IF NOT EXISTS transaction_id VARCHAR(128) NULL,
  ADD COLUMN IF NOT EXISTS original_payload_json JSONB NULL;

CREATE UNIQUE INDEX IF NOT EXISTS mkt_sett_lines_org_sett_tx_uidx
  ON public.marketplace_settlement_lines (organization_id, settlement_id, transaction_id)
  WHERE transaction_id IS NOT NULL;
