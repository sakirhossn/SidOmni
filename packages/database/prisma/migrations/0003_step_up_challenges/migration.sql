-- SidOmni Phase 01.2: Single-Use Server-Controlled Step-Up Challenges
CREATE TABLE IF NOT EXISTS "step_up_challenges" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "user_id" UUID NOT NULL REFERENCES "user_profiles"("id") ON DELETE CASCADE,
  "session_id" UUID NOT NULL REFERENCES "user_sessions"("id") ON DELETE CASCADE,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "consumed_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "idx_step_up_challenges_session_exp"
  ON "step_up_challenges" ("session_id", "expires_at");

ALTER TABLE "step_up_challenges" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "step_up_challenges" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tenant_isolation_step_up_challenges" ON "step_up_challenges";
CREATE POLICY "tenant_isolation_step_up_challenges" ON "step_up_challenges"
  USING ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sidomni_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "step_up_challenges" TO sidomni_app;
  END IF;
END
$$;
