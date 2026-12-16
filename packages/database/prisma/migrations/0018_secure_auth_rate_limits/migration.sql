-- Phase 08.1 RC2 Final Closure: Explicitly lock down auth_rate_limits from PUBLIC, anon, and authenticated roles
REVOKE ALL ON public.auth_rate_limits FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.auth_rate_limits FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public.auth_rate_limits FROM authenticated;
  END IF;
END $$;

ALTER TABLE public.auth_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_rate_limits FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS auth_rate_limits_backend_only ON public.auth_rate_limits;
CREATE POLICY auth_rate_limits_backend_only ON public.auth_rate_limits
  USING (CURRENT_USER IN ('sidomni_app', 'sidomni_migrator', 'postgres'))
  WITH CHECK (CURRENT_USER IN ('sidomni_app', 'sidomni_migrator', 'postgres'));
