-- Phase 10.2: Editable Organization Settings & Operational Preferences (Additive)
ALTER TABLE public.organization_settings
  ADD COLUMN IF NOT EXISTS legal_name VARCHAR(200),
  ADD COLUMN IF NOT EXISTS gstin VARCHAR(15),
  ADD COLUMN IF NOT EXISTS pan VARCHAR(10),
  ADD COLUMN IF NOT EXISTS address_line1 VARCHAR(240),
  ADD COLUMN IF NOT EXISTS address_line2 VARCHAR(240),
  ADD COLUMN IF NOT EXISTS city VARCHAR(80),
  ADD COLUMN IF NOT EXISTS state VARCHAR(80),
  ADD COLUMN IF NOT EXISTS state_code VARCHAR(4),
  ADD COLUMN IF NOT EXISTS pincode VARCHAR(10),
  ADD COLUMN IF NOT EXISTS contact_email VARCHAR(160),
  ADD COLUMN IF NOT EXISTS contact_phone VARCHAR(32),
  ADD COLUMN IF NOT EXISTS invoice_prefix VARCHAR(16) NOT NULL DEFAULT 'INV',
  ADD COLUMN IF NOT EXISTS receipt_footer VARCHAR(500),
  ADD COLUMN IF NOT EXISTS default_location_id UUID REFERENCES public.locations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS low_stock_threshold_default INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS reservation_expiry_hours INTEGER NOT NULL DEFAULT 24,
  ADD COLUMN IF NOT EXISTS pos_auto_print_receipt BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pos_allow_discount BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS notify_low_stock BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS notify_reservation_expiry BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS notify_channel_sync_failure BOOLEAN NOT NULL DEFAULT true;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_org_settings_low_stock_nonneg'
  ) THEN
    ALTER TABLE public.organization_settings
      ADD CONSTRAINT chk_org_settings_low_stock_nonneg
      CHECK (low_stock_threshold_default >= 0 AND low_stock_threshold_default <= 10000);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_org_settings_res_expiry_range'
  ) THEN
    ALTER TABLE public.organization_settings
      ADD CONSTRAINT chk_org_settings_res_expiry_range
      CHECK (reservation_expiry_hours >= 1 AND reservation_expiry_hours <= 168);
  END IF;
END $$;
