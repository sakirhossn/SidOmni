# SidOmni Phase 07 — Security Report

**Date:** 2026-12-15  
**Phase:** Phase 07 — Returns, Finance, GST Reconciliation and Business Analytics

---

## 1. Security Controls Implemented & Verified

### 1.1 Pre-Development Gate Fixes (Section A)
- **POS Cross-Session & Cross-Warehouse Replay Protection:** `PosService.getCheckoutStatus` and `PosService.checkout` now verify that any replayed `Order` belongs to `session.id` (`posSessionId === session.id`) and `session.locationId` (`allocatedLocationId === session.locationId` and idempotency `hit.locationId === session.locationId`). Cross-session and cross-warehouse replay attempts are rejected with `ForbiddenException`.
- **Pick-List Reopening Integrity:** `WmsService.reopenPickList` reconciles `PickListItem` states (`packedQty: 0`, `status: pickedQty >= requiredQty ? 'PICKED' : 'PENDING'`) and header status (`PICKED` or `IN_PROGRESS`, `packedAt: null`) atomically inside tenant-scoped transactions.

### 1.2 Multi-Tenant Isolation & Row-Level Security (RLS)
- Migration `0015_phase07_returns_settlements` enables `ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` on `marketplace_settlements` and `marketplace_settlement_lines` using `app.current_org_id`.
- Verified via `pnpm db:rls:verify` (`sidomni_app`, `rolsuper=false`, `rolbypassrls=false`, `fail-closed=true`) and `scripts/verify-phase07.mjs` (Org B cannot query Org A settlement rows).

### 1.3 RBAC & Recent Authentication (`@RequireRecentAuth`)
- `FinanceController`:
  - `GET /finance/overview`, `GET /finance/gst`, `GET /finance/analytics`, `GET /finance/settlements` require `finance:read`.
  - `GET /finance/gst/export` requires `export:financial` and `@RequireRecentAuth()` (fresh MFA/re-authentication).
  - `POST /finance/settlements/import`, `POST /finance/settlements/lines/:lineId/resolve`, `POST /finance/settlements/:id/reconcile` require `finance:manage` (or `finance:reconcile`) and `@RequireRecentAuth()`.
- `OrdersController`:
  - `POST /orders/returns/:returnId/refund` and `POST /orders/invoices/:invoiceId/credit-note` require `refund:approve` and `@RequireRecentAuth()`.
  - `POST /orders/returns/:returnId/replacement` requires `order:manage` and enforces `assertOrderWarehouseScope` + `assertAuthorizedLocation`.

### 1.4 Financial Integrity, Concurrency & Idempotency
- **Integer-Paise Arithmetic:** All monetary values (gross sales, commissions, shipping/collection/ad fees, TCS/TDS, GST CGST/SGST/IGST, refunds, credit notes, COGS) are stored as `BIGINT` paise and computed without floating-point drift.
- **Duplicate Prevention:**
  - Settlement imports enforce unique `(organization_id, platform, settlement_ref)` and `file_hash` checks + transactional `FOR UPDATE` locking.
  - Refunds and replacement orders enforce `FOR UPDATE` row locking on `order_returns` and `orders` plus OMS idempotency keys (`ret-refund:${returnId}`, `ret-repl:${returnId}`).
- **Historical COGS Snapshot Integrity:** `FinanceService.getAnalytics` computes COGS from immutable `inventory_movements` (`STOCK_ISSUE`) `unit_cost_paise` snapshots rather than mutable `product_variants.avg_cost_paise`. Verified invariant in `scripts/verify-phase07.mjs`.

### 1.5 Export & Upload Hardening
- **Spreadsheet Formula Injection Protection:** `FinanceService.exportGstCsv` passes every cell through `sanitizeSpreadsheetCell` (`@sidomni/shared`), neutralizing leading `=`, `+`, `-`, `@`, tab, and CR characters.
- **CSV Upload Validation:** `parseCsvRecords` validates structured headers, non-empty rows, and numeric/paise bounds on settlement imports.

---

## 2. Security Scan Summary

- `pnpm security:audit` (`pnpm audit --audit-level=high`): **0 high / 0 critical** (1 low, 4 moderate in transitive tooling dependencies).
- `pnpm security:secrets`: Executed to verify zero committed credentials or secrets.
- **Playwright Authenticated Browser Tests:** Executed with ephemeral HS256 test tokens strictly under local `SUPABASE_USE_LEGACY_HS256=true` test harness; production JWT verification remains asymmetric JWKS/RS256/ES256.
