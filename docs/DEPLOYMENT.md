# SidOmni — Deployment & Rollback Guide

**Last Updated:** 2026-12-16  
**Environment Setup Guide:** See [ENVIRONMENT-SETUP.md](./ENVIRONMENT-SETUP.md) for Windows, Docker, and non-Docker PostgreSQL setup.

---

## 1. Environment Separation

| Environment | Purpose | Hosting / Infrastructure | Approval Gate |
|---|---|---|---|
| **Local Dev** | Active feature development | `pnpm` monorepo + local/Docker PostgreSQL 16 + dev Supabase | Developer |
| **Testing (CI)** | Automated PR verification | GitHub Actions + ephemeral PostgreSQL 16 service container | Automated |
| **Staging** | Pre-production integration & sandbox testing | Managed Container Host (Web + API + Worker) + Managed Postgres + HTTPS | PR merge to `main` |
| **Production** | Live business operations | Managed Container Host (Web, API, independent Worker) + Managed Postgres (PITR) + Private Object Storage + KMS | **Explicit user approval + all Security Release Gates passed** |

---

## 2. Production & Staging Configuration Checklist

1. **HTTPS, Trusted Proxy & Rate Limiting:**
   - Terminate TLS 1.2+ at the load balancer/reverse proxy (`HSTS` `max-age=31536000; includeSubDomains` is enabled in both `apps/web/src/middleware.ts` and `apps/api/src/main.ts`).
   - **Trusted Proxy (`TRUST_PROXY_HOPS`):** `apps/api` defaults to `trust proxy = 1` when `NODE_ENV=production` (or `0` in dev/test), configurable via `TRUST_PROXY_HOPS` (`0`–`5`). Match this exactly to the number of trusted reverse-proxy hops in front of `apps/api` (e.g., `1` for Nginx/Caddy/ALB -> API; `2` for Cloudflare -> Nginx -> API). **Block direct public access** to `apps/api`'s origin port and configure the edge proxy to overwrite/set `X-Forwarded-For` from `$remote_addr` so clients cannot spoof `X-Forwarded-For` to bypass rate limits.
   - **Multi-Instance Rate Limiting:**
     - Authentication brute-force rate limiting (`public.auth_rate_limits` in `AuthController`) is **PostgreSQL-backed** and shared across all `apps/api` instances.
     - General API throttling (`ThrottlerGuard` in `AppModule`, `120 req/min` per IP) uses **in-memory** storage per `apps/api` process in v1.0. For horizontal scaling across multiple `apps/api` replicas, enforce global rate limits at the reverse proxy/WAF or run a single `apps/api` instance for the initial commercial launch.
2. **Environment Variables & Service Separation (Never committed to Git):**
   - Keep runtime configurations strictly separated across services so `DIRECT_DATABASE_URL` (`sidomni_migrator`) is **never** present in `api`, `worker`, or `web` containers:
     - **Migration only (`.env.migrate.production` / `migrate` profile):** `DIRECT_DATABASE_URL` (`sidomni_migrator`) + `DATABASE_URL` (`sidomni_app`).
     - **API (`.env.api.production`):** `NODE_ENV=production`, `APP_ENV=production`, `COOKIE_SECURE=true`, `CORS_ALLOWED_ORIGINS=https://app.sidomni.example`, `TRUST_PROXY_HOPS=1`, `PRIVATE_STORAGE_DIR=/var/lib/sidomni/storage`, `DATABASE_URL` (`sidomni_app`, `NOBYPASSRLS`), `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_JWKS_URL`, `SUPABASE_USE_LEGACY_HS256=false`, `CSRF_SECRET` (≥ 32 bytes), `HEALTH_CHECK_TOKEN`, `ACTIVE_CREDENTIALS_KEY_VERSION=v1`, `CREDENTIALS_ENCRYPTION_KEY_V1`.
     - **Worker (`.env.worker.production`):** `NODE_ENV=production`, `APP_ENV=production`, `PRIVATE_STORAGE_DIR=/var/lib/sidomni/storage`, `DATABASE_URL` (`sidomni_app`, `NOBYPASSRLS`), `ACTIVE_CREDENTIALS_KEY_VERSION=v1`, `CREDENTIALS_ENCRYPTION_KEY_V1`.
     - **Web (`.env.web.production` + `web.build.args`):** `NODE_ENV=production`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (no database URLs or server secrets).
3. **Authentication Hardening (Supabase Dashboard):**
   - Set **Confirm email = ON** and **Disable public self-signup** in production (use admin-provisioned invites or `OWNER_ONBOARDING_TOKEN` only when 0 organizations exist).
   - Enable TOTP MFA (`aal2`) for `ORG_OWNER`, `SUPER_ADMIN`, `FINANCE`, `OPS_MANAGER`, and sensitive permissions.
4. **Database Migrations:**
   - Export `DIRECT_DATABASE_URL` (`sidomni_migrator`) and `DATABASE_URL` (`sidomni_app`) in the deployment shell (`packages/database/prisma.config.ts` reads `process.env.DIRECT_DATABASE_URL ?? process.env.DATABASE_URL` and does not auto-load `.env.local`).
   - Run `pnpm db:migrate` (which executes `pnpm --filter @sidomni/database db:migrate` -> `prisma migrate deploy`) **before** rolling out new API/Worker containers.
   - Verify with `pnpm db:rls:verify` using `DATABASE_URL` (`sidomni_app`).
5. **Worker Deployment (`apps/worker`):**
   - Deploy `apps/worker` as an independent always-on process (no serverless timeout), writing `worker_heartbeats` every `WORKER_HEARTBEAT_INTERVAL_MS` (`30000 ms`) with graceful `SIGTERM` shutdown.
6. **Monitoring, Health Checks & Error Logging:**
   - Liveness: `GET /api/v1/health/live`
   - Readiness (DB + Worker heartbeats): `GET /api/v1/health/ready` with `X-Health-Token: $HEALTH_CHECK_TOKEN`
   - Structured error logging via `SafeExceptionFilter` (`apps/api/src/common/safe-exception.filter.ts`) with `X-Correlation-Id` propagation and zero secret/stack leakage to clients.
   - Alert on: worker heartbeat missed (`> 2 min`), `pg-boss` DLQ count `> 0`, channel `AUTH_EXPIRED` / `FAILED`, or 5xx spike.

---

## 3. Rollback Procedure

1. **Application Container Rollback:**
   - Re-deploy the previous immutable container/release tag for `apps/web`, `apps/api`, and `apps/worker`.
   - Keep `apps/worker` paused during rollback if a schema change is being reverted.
   - **Data-Loss Boundary:** Container rollback is **not** a zero-data-loss guarantee. Any database writes or local file uploads committed after the target restore timestamp will not be automatically reverted without a database PITR restore and corresponding `PRIVATE_STORAGE_DIR` volume restore (see [BACKUP-RECOVERY.md](./BACKUP-RECOVERY.md)).
2. **Database Rollback:**
   - Because Prisma migrations are forward-only and financial/inventory ledgers (`inventory_movements`, `audit_logs`) are append-only, **do not run destructive `DROP`/`TRUNCATE` commands**.
   - If a migration introduced a defect, either deploy a compensating forward migration or perform Point-in-Time Recovery (PITR) to the pre-deploy timestamp per [BACKUP-RECOVERY.md](./BACKUP-RECOVERY.md).

---

## 4. Hosting & Commercial-Use Policy

- **Free-Tier Restriction:** Free tiers may be used **only** for local development/prototyping. Production requires commercial-tier persistent worker support and PITR backups.
- **No Unapproved Provisioning:** Do not create paid cloud resources or deploy to production without explicit user approval.

---

## 5. Estimated Hosting Requirements

| Component | Staging (Synthetic Data) | Production (Initial Commercial Baseline) | Notes |
|---|---|---|---|
| **Web (`apps/web`)** | 1 vCPU, 1 GB RAM | 2 vCPU, 2 GB RAM (auto-scalable) | Next.js App Router behind TLS 1.2+ reverse proxy |
| **API (`apps/api`)** | 1 vCPU, 1 GB RAM | 2 vCPU, 2–4 GB RAM | NestJS monolith; handles PDF/barcode rendering & rate-limited REST |
| **Worker (`apps/worker`)** | 0.5 vCPU, 512 MB RAM | 1 vCPU, 1–2 GB RAM (always-on) | Persistent container/VM (never serverless); runs `pg-boss` & sweeps |
| **PostgreSQL 16+** | Dev/Staging DB (≥ 10 GB SSD; RPO ≤ 24h) | **Supabase Pro + PITR add-on** (or managed PG 16, ≥ 50 GB SSD, 2+ vCPU, 4+ GB RAM) | PITR required for **RPO ≤ 15 min / RTO ≤ 2 hours**; supports `FORCE RLS` & `pg-boss` |
| **Private File Storage** | Local `.storage/` or staging volume | Persistent mounted volume (`PRIVATE_STORAGE_DIR`) with daily encrypted snapshots | **v1.0 uses local/mounted filesystem (`PRIVATE_STORAGE_DIR`)**, not S3/GCS SDK; S3/R2 adapter is a post-v1.0 enhancement |
| **Secrets / KMS** | `.env` in staging host | Managed KMS / Vault | Stores `CREDENTIALS_ENCRYPTION_KEY_*`, `CSRF_SECRET`, `HEALTH_CHECK_TOKEN` |
| **Monitoring** | Console / log drain | Structured JSON log drain + uptime alerts | Alerts on `/health/ready`, worker heartbeat > 2m, DLQ > 0, 5xx spikes |

---

## 6. Step-by-Step Staging & Production Deployment Runbook

1. **Pre-Flight Verification:**
   - Confirm `main` CI is green (`quality-and-security`, `gitleaks`, `semgrep`, `trivy`, `osv-scanner`, `postgres-rls-verification`).
   - Run `pnpm install --frozen-lockfile && pnpm ci:validate && pnpm build`.
2. **Database Role & Schema Migration:**
   - On first provision, execute `infrastructure/postgres/init-roles.sql` as superuser/admin to create `sidomni_migrator`, `sidomni_app` (`NOBYPASSRLS`), and `sidomni_maintenance`.
   - Run `pnpm db:migrate` using `DIRECT_DATABASE_URL` (`sidomni_migrator`).
   - Run `pnpm db:rls:verify` using `DATABASE_URL` (`sidomni_app`) to verify `FORCE ROW LEVEL SECURITY`, `NOBYPASSRLS`, and locked `auth_rate_limits`.
3. **Service Rollout Order:**
   - Deploy `apps/api` (`node apps/api/dist/main.js`) and verify `GET /api/v1/health/live` (`200 OK`).
   - Deploy `apps/worker` (`node apps/worker/dist/main.js`) as an independent persistent process and verify `GET /api/v1/health/ready` (`X-Health-Token: $HEALTH_CHECK_TOKEN`) reports DB + worker heartbeats healthy.
   - Deploy `apps/web` (`pnpm --filter @sidomni/web start`) behind TLS 1.2+ reverse proxy.
4. **First-Owner Bootstrap (Empty Database Only):**
   - Complete `/onboarding` using `OWNER_ONBOARDING_TOKEN` (automatically disabled once `organizations` count > 0), then enroll TOTP MFA (`aal2`).

---

## 7. GitHub Branch Protection & Repository Security Settings

Configure the following on `sakirhossn/SidOmni` (`main` branch):
- **Require pull request before merging** (minimum 1 approving review, dismiss stale approvals on new commits).
- **Require status checks to pass before merging** (strict / up-to-date branch required):
  - `Lint, Typecheck, Unit Tests & Audit` (`quality-and-security`)
  - `Secret Scan (Gitleaks)` (`gitleaks`)
  - `SAST Scan (Semgrep)` (`semgrep`)
  - `Filesystem Vulnerability & Misconfig Scan (Trivy)` (`trivy`)
  - `OSV Vulnerability Scan` (`osv-scanner`)
  - `PostgreSQL Migrations & FORCE RLS Verification` (`postgres-rls-verification`)
- **Do not allow bypassing** the above settings (`enforce_admins: true`); disable force-pushes and branch deletions on `main`.
- **Repository Security:** Enable GitHub Dependabot alerts, Secret Scanning, and Push Protection; restrict `GITHUB_TOKEN` default workflow permissions to **Read repository contents** (`contents: read`).
