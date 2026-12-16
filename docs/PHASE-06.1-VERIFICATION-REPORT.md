# SidOmni — Phase 06.1 Verification Report (Final)

**Phase:** 06.1 — Security, Inventory Integrity & Functional Remediation  
**Date:** 2026-12-15  
**Status:** COMPLETE (Awaiting Explicit User Approval to Begin Phase 07)

---

## 1. Audit Findings & Targeted Resolutions

1. **Warehouse Integrity (`apps/api/src/modules/wms/wms.service.ts`, `wms.controller.ts`):**
   - Prevented duplicate pick lists for already-`PACKED` (as well as `OPEN`, `IN_PROGRESS`, `PICKED`) unshipped order items.
   - Reused `lockOrderAndItemsForUpdate` and `expandVariantComponentsInTx` from `@sidomni/database`.
   - Revalidated warehouse (`allocatedLocationId === pl.locationId`), order status (`ALLOCATED | PARTIALLY_SHIPPED`), non-expired active `OrderReservation`s, remaining unfulfilled quantities, and physical kit component capacity during both `scanPickListItem` and `packPickList`.
   - Added controlled `POST /wms/pick-lists/:id/cancel` (`cancelPickList`) and `POST /wms/pick-lists/:id/reopen` (`reopenPickList`) with `FOR UPDATE` locking, `assertAuthorizedLocation`, and `audit_logs`.
   - Confirmed inventory is never deducted twice during picking/packing (deduction remains exclusively in `OrdersService.createShipment`).
2. **Purchasing & Supplier Payment Security (`apps/api/src/modules/purchasing/purchasing.service.ts`):**
   - Enforced `assertAuthorizedLocation` and resource ownership **before** returning any idempotent PO, GRN, or supplier-payment replay.
   - Added `computeOmsPayloadHash` + `oms_idempotency_keys` verification for `createPurchaseOrder`, `createGrn`, and `recordSupplierPayment` so idempotency key reuse with conflicting payloads is rejected with `409 CONFLICT`.
3. **POS Refresh Recovery (`apps/web/src/app/(dashboard)/pos/page.tsx`, `apps/api/src/modules/pos/pos.service.ts`, `pos.controller.ts`):**
   - Stored only the non-sensitive `{ checkoutKey }` in `sessionStorage` (`sidomni_pos_pending_<sessionId>`), never storing customer PII or payment credentials.
   - Added `GET /pos/checkout-status` (enforcing `pos:operate`, `assertAuthorizedLocation`, and cashier session ownership) so page refreshes or network drops recover any completed sale/receipt automatically without duplicate invoices, payments, or stock deductions.
4. **Code Reuse (`apps/api/src/modules/orders/orders.service.ts`, `packages/database/src/oms-core.ts`):**
   - Reused `allocateNextInvoiceNumberInTx` in `OrdersService.issueInvoice` (`INV`) and `OrdersService.createCreditNote` (`CN`), preserving existing prefixes, financial year conventions, and `InvoiceSequence` continuity.
   - Consolidated `computeGstLine` in `packages/shared/src/inventory-math.ts` and `resolveVariantIdsByScanCodeInTx` in `packages/database/src/oms-core.ts`.
5. **Camera Barcode Scanning:**
   - Explicitly deferred for user approval; keyboard-emulated barcode/ISBN scanners (`Enter` + `F2`) are active without nonfunctional camera controls.

---

## 2. Verification Results

| Check | Command | Result |
|---|---|---|
| Unit & Security Tests | `pnpm test` | **PASS** (60/60 tests across 7 packages) |
| Typecheck | `pnpm typecheck` | **PASS** (9/9 tasks) |
| Lint | `pnpm lint` | **PASS** (9/9 tasks, 0 errors) |
| Production Build | `pnpm build` | **PASS** (6/6 tasks) |
| App-Level Integration & Regression Suite | `node scripts/verify-phase06_1.mjs` | **PASS** (20/20 scenarios, including duplicate pick list after packing, partial reservation release after picking, concurrent cancel vs. pack, unauthorized warehouse payment replay, conflicting purchasing payloads, POS refresh recovery, and concurrent invoice numbering) |
| Authenticated Browser E2E & WCAG 2.2 AA | `pnpm test:e2e tests/e2e/phase06-authenticated.spec.ts` | **PASS** (3/3 viewports: desktop 1440×900, tablet 768×1024, mobile 390×844 across `/wms`, `/purchasing`, `/pos` in both light & dark modes; 0 overflow, 0 Axe violations) |
| RLS Verification | `pnpm db:rls:verify` | **PASS** (`sidomni_app`, `NOBYPASSRLS`, fail-closed) |
| Dependency Audit | `pnpm security:audit` | **PASS** (0 High/Critical vulnerabilities; 1 low, 4 moderate) |

**Honest Notes:** Webcam `ZXing` video decoding is deferred pending approval; `gitleaks`/`semgrep`/`trivy`/`osv-scanner` execute in Linux CI (`.github/workflows/ci.yml`).
