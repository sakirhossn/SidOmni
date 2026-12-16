-- Phase 08.1 RC2 Final Release Closure: Persistent atomic pre-auth rate limiting
CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
  key VARCHAR(128) PRIMARY KEY,
  attempt_count INT NOT NULL DEFAULT 0,
  window_reset_at TIMESTAMPTZ NOT NULL,
  cooldown_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS auth_rate_limits_window_idx
  ON public.auth_rate_limits (window_reset_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.auth_rate_limits TO sidomni_app;
