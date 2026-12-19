# SidOmni — Staging Deployment & Verification Guide (Phase 10.5.3)

**Last Updated:** 2026-12-19  
**Target Environment:** Staging (Isolated from Production and Local UAT)

---

## 1. Prerequisites (Externally Provisioned)

   - **Compute (`BLR1`):** DigitalOcean Basic Droplet `2 vCPU / 4 GB RAM / 80 GB SSD` (`$24/mo`).
   - **Database (`BLR1`):** DigitalOcean Managed PostgreSQL 16 Basic `1 vCPU / 1 GB RAM / 10 GB SSD` (`$15/mo`, 7-day PITR included at `$0` extra).
   - **Temporary Restoration Cluster Cost:** Forking Managed PG for a 1–2 hour PITR drill provisions a temporary Basic cluster at `$0.0223/hr` (`~$0.05` total if destroyed immediately after verification; requires owner approval before creation).
   - Separate staging database with `sidomni_migrator` (migrations only) and `sidomni_app` (`NOBYPASSRLS`, non-owner runtime role).
   - Enable continuous WAL archiving / Point-in-Time Recovery (PITR).
2. **Supabase Auth (Staging Project):**
   - Confirm email = **ON**, Public self-signup = **DISABLED**, TOTP MFA = **ENABLED**.
   - Configure staging Site URL and Redirect URLs (`https://<staging-domain>/login`, `/reset-password`).
   - Use asymmetric ES256/RS256 JWKS (`SUPABASE_USE_LEGACY_HS256=false`).
3. **Persistent Private Storage Volume:**
   - Mount `PRIVATE_STORAGE_DIR` (e.g., `/var/lib/sidomni/storage`) on an encrypted, snapshotted persistent volume for product images and temporary exports.
4. **Secrets & Reverse Proxy:**
   - Provision `CREDENTIALS_ENCRYPTION_KEY_v1` (32-byte base64), `CSRF_SECRET` (>= 32 bytes), `HEALTH_CHECK_TOKEN`, `OWNER_ONBOARDING_TOKEN`, `COOKIE_SECURE=true`, `NODE_ENV=production`, `TRUST_PROXY_HOPS=1`.

---

## 2. Deployment Steps

1. **Build & Container Smoke Verification:**
   - Deploy images built from `docker/Dockerfile.api`, `docker/Dockerfile.web`, and `docker/Dockerfile.worker`.
2. **Run Forward-Only Migrations & RLS Gate:**
   - Execute `pnpm db:migrate` using `DIRECT_DATABASE_URL` (`sidomni_migrator`).
   - Execute `pnpm db:rls:verify` using `DATABASE_URL` (`sidomni_app`) and confirm `fail-closed=true`.
3. **Start Services & Health Checks:**
   - `GET /api/v1/health/live` -> `200 OK`
   - `GET /api/v1/health/ready` (with `X-Health-Token`) -> `200 OK` (DB connected)
   - Verify `apps/worker` heartbeat in `worker_heartbeats` and `pg-boss` queue processing.
4. **Monitoring & Alerting:**
   - Alert on `/api/v1/health/ready` non-200, worker heartbeat staleness (> 2 min), 5xx spike, and `DEAD_LETTER` sync jobs.

---

## 3. Staging Disaster Recovery & Rollback Verification

- **Database PITR Drill:** Restore staging DB to a timestamp 5 minutes prior to a synthetic marker row into an isolated clone; verify `pnpm db:rls:verify` and `GET /api/v1/inventory/reconcile`.
- **Private Storage Drill:** Snapshot `PRIVATE_STORAGE_DIR`, delete a test image from the staging clone, restore from snapshot, and verify `GET /api/v1/catalogue/images/:id` returns `200`.
- **Rollback Plan:** Revert container tags to previous verified SHA; never run destructive down-migrations on populated databases.

*(Note: Staging cloud infrastructure is not provisioned in the local Windows environment; these drills are **Externally gated** until staging is provisioned.)*
