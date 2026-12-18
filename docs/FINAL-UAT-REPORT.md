# SidOmni — Phase 10.3 Final UAT & Stabilization Report

**Date:** 2026-12-18  
**Branch:** `main`  
**Organization:** `BharatCraft Retail Pvt Ltd` (`bharatcraft-uat-rc3`)  
**Release Tag Status:** `v1.0.0` **NOT TAGGED** *(Awaiting explicit owner acceptance)*

---

## 1. Executive Summary

Phase 10.3 resolved all 10 reported UAT defects (`BUG-001` through `BUG-010`), reconciled financial and inventory records in the isolated UAT database (`sidomni_dev`), preserved SidOmni's Graphite & Neo Mint brand identity (`docs/design.md`), and modernized the application shell, shared formatting, and key operational workspaces.

---

## 2. Defect Resolution Summary

All 10 defects (`BUG-001`–`BUG-010`) are documented in [UAT-BUG-REGISTER.md](./UAT-BUG-REGISTER.md):
- **BUG-001 (P0):** Fixed `/pos` runtime crash (`customers.map`) caused by `/orders/customers` returning a direct array instead of `{ data }` envelope; added runtime contract validation in `apps/web/src/lib/pos-contracts.ts` and graceful empty/failed/malformed states.
- **BUG-002 (P1):** Added `recalculateOrderFulfilmentStatusInTx` in `oms-core.ts`, invoked it in `apps/worker/src/main.ts` (`releaseExpiredOrderReservations`), blocked unreserved dispatch in `OrdersService.createAndDispatchShipment` and `/orders/[id]`, and reconciled UAT order `ORD-MXRGW24P-66E0` from `ALLOCATED` → `CONFIRMED`.
- **BUG-003 (P1):** Unified `WmsService.getDashboard` and `WmsService.getPickingQueue` with `buildPickingQueueWhere`.
- **BUG-004 (P1):** Replaced SSR-evaluated `getApiUrl()` links in `/imports` with relative `/api/v1/imports/...` BFF routes.
- **BUG-005 & BUG-010 (P2):** Fixed blank WMS movement quantities (`quantityDelta`/`reservedDelta`/`damagedDelta`) and added `RESERVE`, `RELEASE`, `DAMAGE_RECOVER` filters to `/inventory/movements`.
- **BUG-006 (P2):** Aligned `OrdersService.listOrders` `statusCounts` with the active filter `where` clause.
- **BUG-007 (P1):** Excluded `FILE_BASED` and credential-less accounts from `scheduleChannelReconciliation`, blocked credential-less manual syncs, and prevented 5x retries on deterministic config errors. Reconciled UAT channels (Meesho → `FILE_BASED`, Amazon/Flipkart → `API_ACCESS_PENDING`).
- **BUG-008 & BUG-009 (P1):** Classified 5xx/429 vs 401 on `/login` and isolated `'unsafe-eval'` CSP strictly to `NODE_ENV === 'development'`.

---

## 3. Financial & Inventory Reconciliation

Verified against `bharatcraft-uat-rc3` in [FINANCIAL-RECONCILIATION-REPORT.md](./FINANCIAL-RECONCILIATION-REPORT.md):
- Gross Sales: **₹7,273.56** | Taxable Sales: **₹6,794.00** | Output GST: **₹479.56**
- Estimated Marketplace Receivables: **₹6,014.61** | Confirmed Pending Settlements: **₹0.00**
- Physical Inventory: **122 units** (`0` reserved, `0` damaged) | Valuation: **₹69,450.00**
- HSN `62052000` CGST `₹119.89` vs SGST `₹119.91` confirmed as valid odd-paise remainder assignment across `INV/FY2026-27/00001` and `INV/FY2026-27/00003`.

---

## 4. Verification Results

| Check | Outcome | Notes |
|---|---|---|
| `pnpm lint` | **PASS** | 0 errors (2 expected `no-console` warnings) |
| `pnpm typecheck` | **PASS** | 7/7 packages |
| `pnpm test` | **PASS** | All workspace unit test suites (including `pos-contracts.test.ts` & `oms-core.test.ts`) |
| `pnpm build` | **PASS** | 6/6 packages, 33 Next.js routes |
| `pnpm security:audit` | **PASS** | 0 high/critical vulnerabilities |
| `pnpm ci:validate` | **PASS** | 8/8 GitHub Actions jobs validated |
| `pnpm db:rls:verify` | **PASS** | `sidomni_app` fail-closed & `auth_rate_limits` locked |
| `pnpm exec playwright test tests/e2e/shell-and-a11y.spec.ts` | **PASS** | 8/8 passed (WCAG 2.2 AA & auth protection) |
| Full `pnpm test:e2e` against running local `next dev` | **PARTIAL (13 passed, 6 failed, 25 skipped)** | `next dev` on `:3000` includes dev `'unsafe-eval'` CSP and `:3001` rejects synthetic E2E `HS256` JWTs; full E2E runs against `next start` in GitHub Actions `e2e-accessibility` |

---

## 5. Remaining Limitations & Owner Actions

1. **Live Marketplace Credentials:** Amazon SP-API (`LWA`) and Flipkart Seller API (`OAuth`) remain in `API_ACCESS_PENDING` until real owner credentials are configured in **Sales Channels**.
2. **Meesho Integration:** Remains `FILE_BASED` (CSV/Excel import) as Meesho API sync is not enabled.
3. **Production Cutover:** Production deployment and `v1.0.0` tagging remain blocked pending explicit owner UAT sign-off.
