# SidOmni — Phase 02 Implementation & Verification Report

**Date:** 2026-12-14  
**Status:** Phase 02 **COMPLETE** *(Awaiting explicit user approval before Phase 03)*  
**Phase 03 Status:** **NOT STARTED**

---

## 1. Mandatory Phase 01 Closure Summary

1. **Stale Timestamp in `AuthController.verifyStepUp` (`apps/api/src/modules/auth/auth.controller.ts`):**
   - Captured fresh `verifiedAt = new Date()` **after** `verifyTotpWithProvider(...)` and `jwtVerifier.verifyAccessToken(...)`.
   - Used `verifiedAt` for final `expiresAt > verifiedAt` and idle-timeout `lastActivityAt > minLastActivityAt` validation, `stepUpVerifiedAt`, `lastActivityAt`, and remaining cookie `maxAge`.
   - Added timer-based regression tests in `apps/api/src/security/__tests__/session-lifecycle.test.ts` (11/11 passed).
2. **Tenant Isolation, Pool Isolation & Concurrent Last-Owner Protection (`scripts/verify-phase01-db-closure.mjs`):**
   - Verified positive presence of authorized org records and absence of unauthorized org records.
   - Verified `pg.Pool({ max: 1 })` does not leak `app.current_org_id` across pooled connections (`0` rows returned when unset after `COMMIT`).
   - Verified concurrent `ORG_OWNER` demotions are serialized via `FOR UPDATE OF m` (1 succeeds, 1 blocked, leaving 1 active `ORG_OWNER`).
3. **Password Recovery & Public Registration:**
   - Added `/reset-password` (`apps/web/src/app/(auth)/reset-password/page.tsx`) and updated `/forgot-password` `redirectTo` to `/reset-password`.
   - Confirmed no public `/signup` or `/register` route exists; `POST /api/v1/auth/onboarding` remains token-gated, `aal2`-enforced, and single-use.
4. **Supabase Dev Project & External Scanners:**
   - Live signup check (`scripts/verify-phase01-live.mjs`) hit Supabase free-tier `429 over_email_send_rate_limit`; restore **Confirm email = ON** and disable public signup in Supabase Dashboard (**Authentication → Providers → Email**).
   - External CLI scanners (`gitleaks`, `semgrep`, `trivy`, `osv-scanner`) remain unexecuted locally on Windows (configured in `.github/workflows/ci.yml`).

---

## 2. Phase 02 Deliverables & Migration Summary

- **Migration `0004_phase02_pim_inventory`:**
  - Created 15 tenant-owned tables (`categories`, `brands`, `products`, `product_variants`, `product_images`, `product_barcodes`, `bundle_components`, `locations`, `warehouse_bins`, `user_location_access`, `inventory_balances`, `inventory_movements`, `stock_transfers`, `stock_transfer_items`, `import_jobs`) with `FORCE ROW LEVEL SECURITY`, composite `(organization_id, <fk>)` constraints, `UNIQUE NULLS NOT DISTINCT` on `inventory_balances`, partial unique index on non-shared `product_barcodes`, and `REVOKE UPDATE, DELETE ON inventory_movements FROM sidomni_app`.
  - Seeded 6 Phase 02 permissions (`catalogue:archive`, `inventory:cost:read`, `inventory:transfer`, `location:manage`, `import:execute`, `export:catalogue`).
- **Backend Modules (`apps/api` & `apps/worker`):**
  - `LocationsModule`: Warehouses, retail stores, storage locations, bins, `user_location_access`, deletion protection.
  - `CatalogueModule`: Categories, brands, Simple/Variable/Bundle products, tenant-scoped SKU uniqueness, archival, magic-byte private image storage, `bwip-js` SVG barcodes, circular bundle BFS guard, virtual kit derived availability.
  - `InventoryModule`: Central `InventoryService`, `SELECT ... FOR UPDATE` with deterministic lock ordering, append-only ledger, reversals, transfers (`DRAFT -> DISPATCHED (in_transit) -> RECEIVED`), weighted average `BigInt` paise + `DECIMAL(18,6)` math, negative-stock block, and ledger reconciliation.
  - `ImportsModule` + `apps/worker`: 5 downloadable CSV/XLSX templates, ZIP central-directory expansion bounds, `.xlsm`/formula rejection, formula-neutralized exports, cost redaction, and `pg-boss` `import.execute` queue.
- **Frontend UI (`apps/web`):**
  - 12 operational pages under `docs/design.md` (Graphite & Neo Mint, Geist Sans & Mono): `/catalogue`, `/catalogue/new`, `/catalogue/[id]`, `/catalogue/categories`, `/catalogue/brands`, `/catalogue/barcodes`, `/inventory`, `/inventory/movements`, `/inventory/adjustments`, `/inventory/transfers`, `/locations`, `/imports`.

---

## 3. Executed Verification Results

| Check | Result | Observed Evidence |
|---|---|---|
| `pnpm db:migrate` | **PASSED** | Applied `0004_phase02_pim_inventory` as `sidomni_migrator` |
| `pnpm db:rls:verify` | **PASSED** | `role=sidomni_app (rolsuper=false, rolbypassrls=false, fail-closed=true)` across Phase 01 + Phase 02 tables |
| `node scripts/verify-phase01-db-closure.mjs` | **PASSED** | `2/2` DB closure checks: pool (`max: 1`) isolation + concurrent last-owner `FOR UPDATE OF m` |
| `node scripts/verify-phase02-db.mjs` | **PASSED** | `8/8` real PostgreSQL 16 (`sidomni_app`) checks: locations/auth, SKU uniqueness/barcodes/SVG, weighted avg/idempotency/cost redaction/append-only, concurrent 7-unit deduction race, transfer in-transit & reconciliation, deletion protection, virtual bundle & circularity, import security & `FORCE RLS` |
| `pnpm test` | **PASSED** | `42` unit & regression tests across 6 packages (`14` shared, `2` database, `23` api, `2` worker, `1` web) |
| `pnpm test:e2e` | **PASSED** | `8/8` Playwright + `@axe-core/playwright` WCAG 2.2 AA tests (0 violations across 360px, 768px, 1024px, 1440px, light/dark, `/reset-password`, Phase 02 route protection) |
| `pnpm security:audit` | **PASSED** | `0` Critical, `0` High (added `unzipper >=0.12.5` override for `GHSA-2756-j7rr-9464`) |
| `node scripts/check-secrets.mjs` | **PASSED (Source)** | `0` secrets in source/tracked files (flagged only gitignored `.env.local`) |

---

## 4. Remaining Limitations & Phase 03 Readiness

1. **Unresolved Cloud Deployment Items:** Managed KMS, private S3/GCS object storage (local `.storage/product-images` used in dev), and production hosting remain deferred to Phase 08.
2. **External Scanners:** `gitleaks`, `semgrep`, `trivy`, and `osv-scanner` run in GitHub Actions CI (`.github/workflows/ci.yml`).
3. **Phase 03 Readiness:** `InventoryService` already exposes `RESERVE` and `RELEASE` movement types and `reserved_qty` tracking, ready for Phase 03 OMS order reservations and GST invoicing.
