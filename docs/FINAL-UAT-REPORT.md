# SidOmni — Phase 10 Final UAT & Release Candidate Report

**Date:** 2026-12-17  
**Baseline:** `main` @ `bf38887b6c7142d6b54626d44984f5ca3904bc10`  
**Baseline CI Run:** [GitHub Actions Run #50037119326](https://github.com/sakirhossn/SidOmni/actions/runs/50037119326) (**8/8 jobs passed**)  
**Release Candidate Status:** **FROZEN** *(No new features, no speculative changes)*  

---

## 1. Executive Summary & GO / NO-GO Recommendation

### Recommendation: **CONDITIONAL GO (Ready for Owner Approval & Staging/Production Cutover)**

All automated engineering, security, database isolation, UI/UX accessibility, backup/restore, and end-to-end business lifecycle acceptance checks passed against the frozen release candidate baseline (`bf38887`) plus the isolated UAT seed & lifecycle harness (`scripts/seed-uat.mjs`).

**Conditions before live production launch (Approval Gate):**
1. Explicit project owner approval to provision cloud infrastructure, tag `v1.0.0`, and deploy.
2. External configuration of production Supabase Auth (`Confirm email = ON`, public signup disabled, TOTP MFA), Managed PostgreSQL 16 + PITR, and private S3/DigitalOcean Spaces encrypted backups.
3. Entry of live Amazon SP-API (`LWA`) and Flipkart Seller API (`OAuth`) credentials inside **Sales Channels** when ready for live marketplace sync (no website credentials required).

---

## 2. Development Freeze Compliance

- Zero new product features or architectural restructures were introduced during Phase 10.
- Existing services, validation schemas, API contracts, and `FORCE ROW LEVEL SECURITY` policies were reused without modification.
- `scripts/seed-uat.mjs` was added strictly as an isolated local UAT seed and lifecycle verification script guarded by `assertIsolatedTestDatabase('seed-uat')` (fails closed if `NODE_ENV=production`, `APP_ENV=production`, or non-local DB without explicit confirmation).

---

## 3. Local UAT Environment, PostgreSQL Compatibility & Synthetic Data

- **Database Version Reconciliation:**
  - **Local Workstation:** `PostgreSQL 19.0 on x86_64-windows` (verified via `SELECT version()`).
  - **CI & Intended Production (`docs/DEPLOYMENT.md`):** **PostgreSQL 16+** (`postgres:16-alpine` in GitHub Actions; Managed PostgreSQL 16 in DigitalOcean `BLR1` / Supabase).
  - **Compatibility:** All 19 Prisma migrations (`0001`–`0019`), `FORCE ROW LEVEL SECURITY` policies, `pg@8.23.1`, and `@prisma/client@7.10.1` are verified on **both** PostgreSQL 16 (CI) and PostgreSQL 19.0 (local).
- **Seed Script Safety (`scripts/seed-uat.mjs`):**
  - Guarded by `assertIsolatedTestDatabase('seed-uat')` — fails closed if `NODE_ENV=production`, `APP_ENV=production`, or non-local host without `SIDOMNI_TEST_DB_CONFIRMED=true`.
  - Safe idempotent re-execution (`ALREADY_SEEDED` check + `ON CONFLICT` on `user_profiles`) and supports `UAT_OWNER_USER_ID` / `UAT_OWNER_EMAIL` to bind an existing Supabase Auth operator account to `bharatcraft-uat-rc3`.

Executed `node scripts/seed-uat.mjs` against the isolated local PostgreSQL (`sidomni_dev`) instance:
- **Organization:** `BharatCraft Retail Pvt Ltd` (`slug: bharatcraft-uat-rc3`, `id: 34d87181-277f-46af-9188-d05853badedb`)
- **Locations (3):** `BLR-WH-01` (Bangalore Fulfillment Center), `DEL-WH-02` (Delhi NCR Hub), `BLR-POS-01` (Indiranagar Flagship Store)
- **Catalogue (2 products, 3 SKUs):** `Handloom Cotton Kurta` (HSN `62052000`, 5% GST, `BC-KURTA-INDIGO`), `Terracotta Tea Set` (HSN `69120010`, 12% GST, `BC-TEA-4CUP` & `BC-TEA-6CUP`) with opening stock balances
- **Suppliers (2) & Purchasing:** `Jaipur Handloom Exports` (`08AABCJ1234F1Z5`), `Surat Textile Mills` (`24AABCS5678G1Z2`), approved PO, and supplier invoice (`JPR-UAT-2026-01`)
- **Customers (2):** `Ananya Rao` (Karnataka B2C, intra-state CGST/SGST), `Veda Lifestyle Store` (Maharashtra B2B with GSTIN `27AABCV9876M1Z1`, inter-state IGST)
- **Orders & Lifecycle:**
  - Amazon order `AMZ-UAT-408-1001`: Confirmed → Allocated → Dispatched (`BlueDart` / `BD-UAT-990011`) → GST Invoice issued → Partial Return & Restock inspection
  - Flipkart order `OD-UAT-FK-2002`: Confirmed → Allocated → Inter-state IGST Invoice issued
  - Meesho order `MSH-UAT-3003`: Overselling guard verified (999 units rejected) → Cancelled cleanly
- **Local Shop POS:** Register `POS-BLR-01`, open shift session (₹2,000.00 float), UPI checkout (`₹1,258.95` including 5% GST; payment mismatch guard verified)

---

## 4. Module-by-Module Acceptance Results

| Module | Verification Method | Result | Notes |
|---|---|---|---|
| **Auth, MFA, RBAC & Sessions** | `pnpm test`, `shell-and-a11y.spec.ts`, `verify-phase08-pregate.mjs` | **PASS** | Server-side `/overview` & protected route guards, TOTP `aal2` step-up, atomic persistent `auth_rate_limits` |
| **PIM, Barcodes & Locations** | `phase02-authenticated.spec.ts`, `seed-uat.mjs` | **PASS** | Simple/Variable/Bundle products, Code 128/EAN-13/UPC-A, `user_location_access` enforcement |
| **Inventory & Concurrency** | `verify-phase05-marketplaces.mjs`, `verify-phase06_1.mjs`, `seed-uat.mjs` | **PASS** | Append-only `inventory_movements`, `FOR UPDATE` locking, negative-stock block, oversell prevention |
| **OMS & GST Invoicing** | `phase03-oms.spec.ts`, `verify-phase07_1.mjs`, `seed-uat.mjs` | **PASS** | Duplicate `externalOrderId` prevention, intra-state vs inter-state GST math, sequential invoice numbering |
| **WMS, Purchasing & POS** | `verify-phase06.mjs`, `verify-phase06_1.mjs`, `phase06-authenticated.spec.ts` | **PASS** | 20/20 targeted regression scenarios, pick-list reservation guards, POS payment total validation |
| **Returns, Settlements & Finance** | `verify-phase07.mjs`, `verify-phase07_1.mjs`, `phase07-authenticated.spec.ts` | **PASS** | Split restock/damage inspection, partial credit notes, historical COGS invariance, GST CSV formula neutralization |
| **Channels & Worker Queue** | `verify-phase04-channels.mjs`, `verify-phase05-marketplaces.mjs` | **PASS** | SSRF allowlists, credential encryption/rotation, `SIGKILL` recovery, `STOCK_SHORTAGE` retry locking |

### Stale `pg-boss` Job Investigation
- Reviewed `apps/worker/src/job-runner.ts` and `apps/worker/src/main.ts`:
  - Queues (`import.execute`, `channel.sync`) use `QUEUE_LEASE_SECONDS = 300` (5-minute lease) and `MAX_OUTBOX_ATTEMPTS = 5` with exponential backoff.
  - Abandoned jobs are recovered via `recoverAbandonedOutboxJobs` and `recoverAbandonedChannelSyncJobs` using `FOR UPDATE SKIP LOCKED` and `singletonKey` deduplication.
  - Least-privilege DB roles (`sidomni_app`, `sidomni_migrator`) are intentionally blocked from direct ad-hoc `pgboss` schema inspection (`permission denied for schema pgboss`), confirming schema isolation. No genuine business jobs were modified or deleted.

---

## 5. Security Acceptance Summary

- **Health Token Finding (`bf38887`):** Confirmed that `YOUR_HEALTH_CHECK_TOKEN` previously flagged in `docs/DEPLOYMENT.md` by Gitleaks (`curl-auth-header`) was a **synthetic documentation placeholder**, not a genuine credential. Replaced with `${HEALTH_CHECK_TOKEN}` runtime environment reference; no secret rotation required.
- **Database Isolation:** `pnpm db:rls:verify` passed (`role=sidomni_app`, `rolsuper=false`, `rolbypassrls=false`, `fail-closed=true`, `auth_rate_limits=locked`).
- **Backup & Restore Coverage (`docs/BACKUP-RECOVERY.md`):**
  - **Database:** `node scripts/verify-backup-restore-drill.mjs` returned `DRILL_PASSED` (`10` tables verified, `9` RLS-verified tables, SHA-256 checksum verified).
  - **Private File Storage (`PRIVATE_STORAGE_DIR`):** `docs/BACKUP-RECOVERY.md` specifies independent daily encrypted volume snapshots for `PRIVATE_STORAGE_DIR/product-images` (`exports/` are 15-minute ephemeral files).
  - **Remaining Staging-Only Recovery Tests:** Physical `pg_dump`/`pg_restore` PITR restoration and `PRIVATE_STORAGE_DIR` volume snapshot restoration must be drilled on staging/Supabase Pro prior to production cutover (`pg_dump`/`pg_restore` are not installed on the local Windows workstation).
- **Worker Health & Authenticated UAT Access:**
  - Started `apps/worker/dist/main.js` and `apps/api/dist/main.js`; `/api/v1/health/ready` returned `200 OK` (`database: "connected"`, `worker` status `HEALTHY`, `activeJobs: 0`).
  - Verified authenticated `ORG_OWNER` access to `bharatcraft-uat-rc3` across `/api/v1/auth/me`, `/api/v1/locations`, `/api/v1/catalogue/products`, `/api/v1/orders`, `/api/v1/pos/registers`, `/api/v1/finance/overview`, `/api/v1/finance/gst`, and `/api/v1/channels/accounts` (all `200 OK`).
- **Supply Chain & Static Scanners:** `pnpm security:audit` found `0` high/critical vulnerabilities; CI run `50037119326` passed Gitleaks, Semgrep, Trivy, and OSV-Scanner.
- *Disclaimer:* Security controls and automated scanners reduce risk and verify known control invariants, but cannot guarantee protection against all possible threats or zero-day vulnerabilities.

---

## 6. UI/UX & Accessibility Acceptance Summary

- Executed `pnpm test:e2e` (Playwright + `@axe-core/playwright`) against the production Next.js build (`apps/web`) and local API (`apps/api` on port `3001`):
  - **38 / 38 tests passed** across **mobile (360px)**, **tablet (768px)**, **laptop (1024px)**, and **desktop (1440px)** viewports in both **light** and **dark** themes.
  - Zero WCAG 2.2 AA violations, zero horizontal overflow, verified keyboard navigation, and consistent SidOmni design tokens (`docs/design.md`).

---

## 7. Maintenance Warnings Review

1. **GitHub Actions Node.js 20 Deprecation Warnings:**
   - `.github/workflows/ci.yml` currently pins `actions/checkout@11d5960a326750d5838078e36cf38b85af677262` (`v4`), `actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020` (`v4`), `pnpm/action-setup@b906affcce14559ad1aafd4ab0e942779e9f58b1` (`v4`), `gitleaks/gitleaks-action@ff98106e4c7b2bc287b24eaf42907196329070c7` (`v2.3.9`), `aquasecurity/trivy-action@ed142fd0673e97e23eac54620cfb913e5ce36c25` (`v0.36.0`), and `google/osv-scanner-action` (`v2.7.1`).
   - **Recommendation:** Keep immutable full-length commit SHA pins. When upgrading past Node 20 runner deprecation deadlines, update `actions/checkout` and `actions/setup-node` to their Node 24-compatible major releases using verified commit SHAs, and re-run `pnpm ci:validate` plus all 8 CI jobs.
2. **ESLint `no-console` Warnings (2 total, 0 errors):**
   - `packages/database/src/verify-rls.ts:66:5` (`console.info` CLI verification output)
   - `apps/worker/src/logger.ts:23:5` (`console.info` structured JSON stdout logger)
   - **Recommendation:** Both are intentional stdout informational logs; retain as-is under the release freeze (or add targeted `eslint-disable-next-line no-console` in a future maintenance window).

---

## 8. Final Verification Evidence

| Check / Command | Outcome | Scope / Notes |
|---|---|---|
| `pnpm ci:validate` | **PASS** | 8 CI jobs validated |
| `pnpm lint` | **PASS** | 0 errors, 2 expected `no-console` warnings |
| `pnpm typecheck` | **PASS** | 7/7 packages |
| `pnpm test` | **PASS** | All unit test suites across workspace packages |
| `pnpm build` | **PASS** | 6/6 buildable packages |
| `pnpm security:audit` | **PASS** | 0 vulnerabilities (`--audit-level=high`) |
| `pnpm db:rls:verify` | **PASS** | `sidomni_app` fail-closed & `auth_rate_limits` locked |
| `pnpm test:e2e` | **PASS** | **38 / 38** Playwright + axe-core WCAG 2.2 AA tests |
| `node scripts/verify-phase04-channels.mjs` | **PASS** | 6/6 channel security & sync checks |
| `node scripts/verify-phase05-marketplaces.mjs` | **PASS** | 7/7 marketplace & worker recovery checks |
| `node scripts/verify-phase06.mjs` & `verify-phase06_1.mjs` | **PASS** | 5/5 DB/RLS + 20/20 POS/WMS/Purchasing scenarios |
| `node scripts/verify-phase07.mjs` & `verify-phase07_1.mjs` | **PASS** | Returns, settlements, GST & COGS checks |
| `node scripts/verify-phase08-pregate.mjs` | **PASS** | 13/13 financial & auth rate-limit gate checks |
| `node scripts/verify-backup-restore-drill.mjs` | **PASS** | `DRILL_PASSED` (10 tables, 9 RLS tables) |
| `node scripts/seed-uat.mjs` | **PASS** | `UAT_SEED_AND_LIFECYCLE_PASSED` |
| Production Container Build & Smoke Test | **PASS (CI)** | Passed in CI run `50037119326` (Docker Engine not installed on local Windows host) |

---

## 9. Known Limitations & Unresolved External Dependencies

1. **Docker Engine on Local Windows Host:** Docker is not installed locally; container build/smoke verification was executed and passed in GitHub Actions (`Production Container Build & Smoke Test` in run `50037119326`).
2. **External Marketplace Credentials:** Amazon SP-API (`LWA`) and Flipkart Seller API (`OAuth`) were verified using mocked/simulated adapters (`verify-phase05-marketplaces.mjs`); live seller API sync requires real production credentials.
3. **Website Integrations:** Shopify and WooCommerce remain optional/disconnected; no website credentials are required.
4. **Supabase Auth Email Rate Limits:** Live signup email testing on Supabase free-tier previously encountered `429 over_email_send_rate_limit`; ensure **Confirm email = ON** and **Disable public signup** in Supabase Dashboard for production.

---

## 10. Local Application Access & Non-Technical Owner Testing Guide

### Starting the Local UAT Environment (PostgreSQL, API, Web & Worker)
> **Local Startup Fix Verified:** `packages/database/src/env.ts` (`loadLocalDevEnv`) now loads the monorepo root `.env.local` automatically in local development for `@sidomni/api` and `@sidomni/worker` (strictly a no-op in `production` and `ci`, and never overwrites explicit shell environment variables). `apps/api/package.json` `"dev"` uses `tsc && node --watch dist/main.js` so NestJS `emitDecoratorMetadata` is preserved.

1. Confirm the Windows service `postgresql-x64-19` is **Running**.
2. Seed the UAT dataset and bind your Supabase Auth user UUID (found in **Supabase Dashboard → Authentication → Users**) as `ORG_OWNER` of `BharatCraft Retail Pvt Ltd`:
   ```powershell
   $env:UAT_OWNER_USER_ID="<YOUR_SUPABASE_USER_UUID>"
   $env:UAT_OWNER_EMAIL="<YOUR_SUPABASE_LOGIN_EMAIL>"
   node scripts/seed-uat.mjs
   ```
   *(Do not commit or share passwords or JWTs; sign in only via the `/login` UI using your Supabase Auth credentials and TOTP MFA.)*
3. Start API, Web, and Worker together from the repository root:
   ```powershell
   pnpm dev
   ```
   *(Equivalent individual commands: `pnpm --filter @sidomni/api dev`, `pnpm --filter @sidomni/web dev`, `pnpm --filter @sidomni/worker dev`.)*
4. Open **`http://localhost:3000`** in your browser and sign in at `/login`.

### Simple Non-Technical Testing Checklist for the Owner
1. **Sign In & MFA:** Sign in on `/login` with your local Supabase operator account and verify the dashboard (`/overview`) loads without errors.
2. **Check Catalogue & Stock:** Open **Catalogue** and **Inventory** to confirm `Handloom Cotton Kurta` and `Terracotta Tea Set` appear with stock across `BLR-WH-01`, `DEL-WH-02`, and `BLR-POS-01`.
3. **Check Orders & GST Invoices:** Open **Orders** to inspect the Amazon (`AMZ-UAT-408-1001`), Flipkart (`OD-UAT-FK-2002`), and cancelled Meesho (`MSH-UAT-3003`) orders, and verify CGST/SGST vs IGST totals.
4. **Test POS:** Open **POS**, select `Indiranagar Counter 1`, add a product to the cart, and verify UPI/Cash checkout updates stock immediately.
5. **Test Meesho Import & Finance:** Open **Imports** / **Finance** to preview a Meesho CSV/XLSX file, verify duplicate detection, and review the **GST Report** and **Analytics** pages in both Light and Dark mode.
