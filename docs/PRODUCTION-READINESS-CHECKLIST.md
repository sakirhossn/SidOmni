# SidOmni — Production Readiness Checklist

**Last Updated:** 2026-12-16  
**Release Target:** Version 1.0 *(Code Frozen — Production Acceptance Candidate)*  
**Overall Release Gate Status:** **READY FOR STAGING ACCEPTANCE / AWAITING EXTERNAL INFRASTRUCTURE & APPROVAL**

---

## 1. Release Gate Verification Summary (Verified 2026-12-16)

| Gate | Requirement | Status | Observed Evidence / Notes |
|---|---|---|---|
| **Build & Quality** | Clean lint, typecheck, unit tests & build | **PASS** | `pnpm lint` (0 errors, 2 pre-existing `no-console` warnings), `pnpm typecheck` (0 errors), `pnpm test` (**66/66** across 7 packages), `pnpm build` (6/6 packages, 32 Next.js routes) |
| **Migrations & Startup** | Forward-only migrations, API & Worker startup | **PASS** | `pnpm db:migrate` (18 migrations, 0 pending); `apps/api` `/api/v1/health/live` (`ok`) & `/api/v1/health/ready` (`ready`, DB connected); `apps/worker` (`HEALTHY` heartbeat + outbox recovery + `channel.sync` sweeps) |
| **Pre-Gate A.1–A.6** | Receivables, settlement auth, duplicate detection, mixed-rate GST CN, COGS, variance acceptance | **PASS** | `node scripts/verify-phase08-pregate.mjs` (**13/13** checks passed) |
| **Module Regressions** | OMS, WMS, Purchasing, POS, Returns, Finance/GST, Analytics | **PASS** | `verify-phase06_1.mjs` (20/20 scenarios), `verify-phase07.mjs` (all checks), `verify-phase07_1.mjs` (all checks) |
| **Marketplace Sandboxes** | Shopify, Amazon SP-API, Flipkart, Meesho adapters | **PASS (Harness)** | `node scripts/verify-phase05-marketplaces.mjs` (7/7 scenarios: OAuth/API/file flows, `AUTH_EXPIRED`, SIGKILL recovery, `STOCK_SHORTAGE` locking) |
| **Security C.1 (DB/RLS/Auth)** | `NOBYPASSRLS`, fail-closed RLS, concurrent last-owner, login cooldown | **PASS** | `pnpm db:rls:verify` (`sidomni_app`, `rolsuper=false`, `rolbypassrls=false`, `fail-closed=true`, `auth_rate_limits=locked`); `verify-phase01-db-closure.mjs` (`[DB-1]`, `[DB-2]` passed) |
| **Security C.2 (Deps & Secrets)** | Dependency vulnerability audit & local secret scan | **PASS** | `pnpm security:audit` (0 Critical / 0 High; 4 Moderate, 1 Low); `node scripts/check-secrets.mjs` (0 secrets in tracked source; flagged gitignored `.env.local` dev tokens only) |
| **Security C.3 (CI Scanners)** | Gitleaks, Semgrep, Trivy, OSV-Scanner | **PENDING CI** | Configured in `.github/workflows/ci.yml` (`ubuntu-latest`); **not installed or executed locally on Windows** |
| **Backup & DR E** | Backup export, isolated restore & RLS parity | **PASS (Logical Drill)** | `node scripts/verify-backup-restore-drill.mjs` (`DRILL_PASSED`, 10 tables, SHA-256 verified, `24.98 ms` export / `68.25 ms` restore, 9 RLS tables) |
| **E2E & A11y H** | Full Playwright E2E + WCAG 2.2 AA (Desktop/Tablet/Mobile, Light/Dark) | **PASS** | `pnpm test:e2e` (**38/38 passed** in `4.3m` against live `apps/api` with `SUPABASE_USE_LEGACY_HS256=true` for synthetic HS256 test JWTs) |

---

## 2. Production Environment & Cutover Checklist

- [ ] **CI Security Scanners:** Push/PR to `main` and confirm `Gitleaks`, `Semgrep`, `Trivy`, and `OSV-Scanner` pass in `.github/workflows/ci.yml`.
- [ ] **Managed PostgreSQL + PITR:** Upgrade Supabase to **Pro + PITR add-on** (or equivalent managed PostgreSQL 16+ with continuous WAL) to meet **RPO ≤ 15 min**, and run a physical PITR restore drill.
- [ ] **Supabase Auth Dashboard:** Confirm **Confirm email = ON**, **Disable public self-signup**, **TOTP MFA enabled**, and production **Site URL / Redirect URLs** set.
- [ ] **Production Secrets & KMS:** Provision `CREDENTIALS_ENCRYPTION_KEY_<version>`, `CSRF_SECRET` (≥ 32 bytes), `HEALTH_CHECK_TOKEN`, and `OWNER_ONBOARDING_TOKEN` in managed KMS/secret store.
- [ ] **Private Object Storage & TLS:** Configure versioned private S3/GCS bucket and TLS 1.2+ reverse proxy (`COOKIE_SECURE=true`, `NODE_ENV=production`, `SUPABASE_USE_LEGACY_HS256=false`).
- [ ] **Live Marketplace Credentials:** Authorize production/sandbox seller credentials for Shopify, Amazon SP-API, and Flipkart Seller API via the encrypted channel onboarding flow.
- [ ] **Explicit User Approval:** Obtain written authorization before provisioning paid infrastructure or deploying to production.

---

## 3. Outstanding Limitations

1. **Local Windows Scanner Gap:** `gitleaks`, `semgrep`, `trivy`, `osv-scanner`, `docker`, and `psql`/`pg_dump`/`pg_restore` are not installed on the local Windows workstation; CI scanners and physical `pg_restore`/PITR must run on Linux CI / managed Supabase Pro.
2. **Supabase Free Tier RPO:** The current dev Supabase project is on the Free tier (24h daily snapshots, no PITR).
3. **External Marketplace Sandboxes:** Live external seller sandbox accounts are not configured in `.env.local`; marketplace integration tests verified adapter contracts, OAuth/API/file flows, and failure modes using the local mock/sandbox test harness.
