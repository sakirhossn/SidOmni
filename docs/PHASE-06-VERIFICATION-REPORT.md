# SidOmni — Phase 06 Verification Report

**Phase:** 06 — Warehouse Management, Purchasing & Point of Sale  
**Date:** 2026-12-15  
**Status:** COMPLETE (Local Verification Gates Passed; Awaiting Explicit User Approval for Phase 07)

---

## 1. Pre-Development Corrections (Section A)

1. **Reservation Idempotency (`packages/database/src/oms-core.ts`):**
   - `reserveOrderItemInTx` now checks `mutRes.idempotentReplay` from `executeStockMutationInTx('RESERVE')` and throws `DomainError(409, CONFLICT)` if a movement was replayed, preventing replayed inventory movements from creating unsupported `OrderReservation` rows or incrementing `OrderItem.reservedQty`.
   - `cancelOrderInTx` similarly guards against replayed `RELEASE` movements when `reservedQty > 0`.
   - `ChannelsService.resolveException` (`STOCK_SHORTAGE`) generates a fresh per-attempt `idempotencySeed` (`${exc.id}:${randomUUID()}`) under `FOR UPDATE` row lock so expired reservations can be retried cleanly.
2. **Stock Shortage Retry UI (`apps/web/src/app/(dashboard)/channels/page.tsx` & `apps/api/src/modules/channels/channels.service.ts`):**
   - `resolveException` now returns `{ resolved, partialResolution, reservedLinesCount, remainingShortageLinesCount, reservedQtyNow }`.
   - `channels/page.tsx` distinguishes complete resolution (`info` banner) from partial resolution (`warning` banner with reserved vs. remaining shortage counts).
3. **Regression Tests:**
   - `packages/database/src/__tests__/oms-core.test.ts` (2 tests)
   - `apps/api/src/modules/__tests__/channels-shortage-retry.test.ts` (3 tests)

---

## 2. Code Reuse Summary

| Capability | Existing Implementation Reused | New Code Added | Redundant Code Removed |
|---|---|---|---|
| Inventory ledger & cost valuation | `executeStockMutationInTx`, `computeVariantAvailableToSellInTx`, `lockOrCreateBalanceInTx` | None (reused directly for GRN QC, Cycle Count adjustments, Damaged stock, POS `STOCK_ISSUE`) | None |
| OMS & Virtual Kits | `expandVariantComponentsInTx`, `getVirtualKitSnapshotInTx`, `Order`, `OrderItem`, `Invoice`, `InvoiceSequence` | `Order.posSessionId` column | None |
| GST & Money Math | `computeGstLine`, `getIndianFinancialYear`, `serializeBigInts`, `computeOmsPayloadHash` | None | None |
| Auth, RBAC & Warehouse Scope | `AuthGuard`, `RbacGuard`, `@RequirePermissions`, `assertAuthorizedLocation`, `resolveAuthorizedLocationScope` | 4 permissions (`purchasing:read/write/approve`, `pos:manage`) | None |
| UI Components & Theme | `AppShell`, `Button`, `Card`, `StatusIndicator`, `DataTableWrapper`, `EmptyState`, `ErrorState`, `LoadingSkeleton` | `/wms`, `/purchasing`, `/pos` pages | Duplicate `randomUUID` import in `channels.service.ts` |

---

## 3. Verification Results

| Check | Command | Result |
|---|---|---|
| Unit & Regression Tests | `pnpm test` | **PASS** (58/58 tests across 7 packages: `@sidomni/api` 31, `@sidomni/shared` 14, `@sidomni/channel-adapters` 6, `@sidomni/database` 4, `@sidomni/worker` 2, `@sidomni/web` 1) |
| Typecheck | `pnpm typecheck` | **PASS** (9/9 tasks) |
| Lint | `pnpm lint` | **PASS** (9/9 tasks, 0 errors) |
| Production Build | `pnpm build` | **PASS** (6/6 tasks, including Next.js `/wms`, `/purchasing`, `/pos` routes) |
| DB Migration & RLS | `pnpm db:migrate` + `pnpm db:rls:verify` | **PASS** (`0013_phase06_wms_purchasing_pos` applied; `sidomni_app` `NOBYPASSRLS` + `FORCE ROW LEVEL SECURITY` verified) |
| Phase 06 DB & RLS Integration | `node scripts/verify-phase06.mjs` | **PASS** (5/5 checks: duplicate GRN block, single OPEN session constraint, cross-tenant RLS isolation across 5 Phase 06 tables) |
| Dependency Audit | `pnpm security:audit` | **PASS** (0 High/Critical vulnerabilities; 1 low, 4 moderate) |

---

## 4. Honest Limitations & Scope Notes

1. **Live Browser / E2E Playwright Run:** Next.js production build and unit/DB tests passed; live browser E2E against a running Supabase-authenticated session was not executed in this step.
2. **Camera Barcode Scanning:** The WMS and POS barcode/ISBN inputs support keyboard-emulated hardware scanners (Enter-submit + `F2` shortcut); live webcam `ZXing` video stream decoding is not wired in the browser UI.
3. **CI-Only Scanners:** `gitleaks`, `semgrep`, `trivy`, and `osv-scanner` run in `.github/workflows/ci.yml` on Linux CI.
