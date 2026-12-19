# SidOmni — Production Cutover Runbook

**Last Updated:** 2026-12-19  
**Pre-Condition:** Explicit written owner approval + all Phase 11 staging DR drills passed + `v1.0.0` release tag approved.

---

## 1. Pre-Cutover Checklist (T-24h)
- Confirm Staging soak test, physical DB PITR restore drill, and `PRIVATE_STORAGE_DIR` restore drill passed.
- Confirm Production Supabase project: Confirm Email ON, Self-Signup OFF, TOTP MFA ON, `SUPABASE_USE_LEGACY_HS256=false`, production Redirect URLs set.
- Confirm Production secrets provisioned in secret manager (`CREDENTIALS_ENCRYPTION_KEY_v1`, `CSRF_SECRET`, `HEALTH_CHECK_TOKEN`, `OWNER_ONBOARDING_TOKEN`, `DATABASE_URL`, `DIRECT_DATABASE_URL`).

## 2. Cutover Sequence (T-0)
1. **Database Migrations:** Run `pnpm db:migrate` using `DIRECT_DATABASE_URL` (`sidomni_migrator`).
2. **RLS Gate:** Run `pnpm db:rls:verify` using `DATABASE_URL` (`sidomni_app`) and confirm `fail-closed=true`.
3. **Deploy Containers:** Start `api` (`:3001`), `web` (`:3000`), and `worker` with production images (`b3223a5` or approved `v1.0.0` tag) behind TLS reverse proxy.
4. **Smoke Checks:**
   - `GET https://<prod-domain>/login` -> `200`
   - `GET https://<prod-domain>/api/v1/health/live` -> `200`
   - `GET https://<prod-domain>/api/v1/health/ready` (with `X-Health-Token`) -> `200`
   - Verify `worker_heartbeats` updates within 60 seconds.
5. **Owner Onboarding:** Complete first-owner TOTP enrollment + `/onboarding` with `OWNER_ONBOARDING_TOKEN`, then disable/rotate `OWNER_ONBOARDING_TOKEN`.
6. **Post-Cutover Monitoring:** Monitor Sentry, API 5xx logs, and DB connections for 2 hours.
