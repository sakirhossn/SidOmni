# SidOmni — Phase 10.3 UAT Bug Register

**Date:** 2026-12-18  
**Environment:** Local Isolated UAT (`sidomni_dev`, Organization `BharatCraft Retail Pvt Ltd` / `bharatcraft-uat-rc3`)

---

## Summary

| ID | Priority | Severity | Route / Component | Status | Regression Test |
|---|---|---|---|---|---|
| BUG-001 | P0 | Critical | `/pos` (`apps/web/src/app/(dashboard)/pos/page.tsx`) | Resolved & Verified | `apps/web/src/__tests__/pos-contracts.test.ts` (6 tests) |
| BUG-002 | P1 | High | `/orders/[id]`, Worker (`apps/worker/src/main.ts`, `oms-core.ts`, `orders.service.ts`) | Resolved & Verified | `packages/database/src/__tests__/oms-core.test.ts` |
| BUG-003 | P1 | High | `/wms` (`apps/api/src/modules/wms/wms.service.ts`) | Resolved & Verified | Shared `buildPickingQueueWhere` predicate |
| BUG-004 | P1 | High | `/imports` (`apps/web/src/app/(dashboard)/imports/page.tsx`) | Resolved & Verified | Same-origin `/api/v1/imports/...` BFF links |
| BUG-005 | P2 | Medium | `/wms` (`apps/web/src/app/(dashboard)/wms/page.tsx`) | Resolved & Verified | Maps `quantityDelta` / `reservedDelta` / `damagedDelta` |
| BUG-006 | P2 | Medium | `/orders` (`apps/api/src/modules/orders/orders.service.ts`) | Resolved & Verified | `listOrders` `statusCounts` uses filtered `where` |
| BUG-007 | P1 | High | `/channels` (`apps/worker/src/channels-sync.ts`, `channel-sync-engine.ts`, `channels.service.ts`) | Resolved & Verified | Non-retryable config guard + FILE_BASED exclusion |
| BUG-008 | P1 | High | `/login` (`apps/web/src/app/(auth)/login/page.tsx`) | Resolved & Verified | HTTP 5xx/429 vs 401 classification |
| BUG-009 | P1 | High | Next.js CSP (`apps/web/src/lib/csp.ts`, `apps/web/src/middleware.ts`) | Resolved & Verified | `apps/web/src/__tests__/auth-security.test.ts` |
| BUG-010 | P2 | Medium | `/inventory/movements` (`apps/web/src/app/(dashboard)/inventory/movements/page.tsx`) | Resolved & Verified | Added `RESERVE`, `RELEASE`, `DAMAGE_RECOVER` options |

---

## Detailed Defect Records

### BUG-001 — POS runtime crash (`Cannot read properties of undefined (reading 'map')`)
- **Affected Route & Component:** `/pos` — `apps/web/src/app/(dashboard)/pos/page.tsx`
- **Severity / Priority:** Critical / P0 (Release Blocker)
- **Reproduction Procedure:** Navigate to `/pos` with an active authenticated session and an open POS register session.
- **Expected Behaviour:** POS loads Walk-in Customer and registered customers cleanly; optional customer list failures degrade gracefully without crashing POS.
- **Actual Behaviour:** `TypeError: Cannot read properties of undefined (reading 'map')` at `customers.map(...)`.
- **Root Cause:** `GET /api/v1/orders/customers` (`OrdersService.listCustomers`) returns a direct array `unknown[]`, whereas `pos/page.tsx` typed it as `{ data: CustomerOption[] }` and called `setCustomers(custs.data)`, setting `customers` to `undefined`.
- **Files Changed:** `apps/web/src/lib/pos-contracts.ts`, `apps/web/src/app/(dashboard)/pos/page.tsx`, `apps/web/src/__tests__/pos-contracts.test.ts`
- **Verification Status:** **Corrected and Verified** (unit tests + typecheck + build).

### BUG-002 — Expired reservation and fulfilment status inconsistency
- **Affected Route & Component:** `/orders/[id]`, `apps/worker/src/main.ts`, `packages/database/src/oms-core.ts`, `apps/api/src/modules/orders/orders.service.ts`
- **Severity / Priority:** High / P1
- **Affected UAT Order:** `ORD-MXRGW24P-66E0` (ordered 2, reserved 0, shipped 0, status `ALLOCATED`).
- **Expected Behaviour:** When reservations expire and release stock, order status recalculates (`ALLOCATED` → `CONFIRMED` when no stock is reserved or shipped), and unreserved stock cannot be dispatched without atomic reallocation.
- **Actual Behaviour:** `releaseExpiredOrderReservations` released stock and set `reservedQty = 0` but left `order.status = 'ALLOCATED'`. `createAndDispatchShipment` and the UI allowed dispatching unreserved stock.
- **Root Cause:** `releaseExpiredOrderReservations` did not recalculate `order.status`, and `createAndDispatchShipment` did not enforce `reqItem.quantity <= currentItemReserved`.
- **Files Changed:** `packages/database/src/oms-core.ts`, `apps/worker/src/main.ts`, `apps/api/src/modules/orders/orders.service.ts`, `apps/web/src/app/(dashboard)/orders/[id]/page.tsx`, `packages/database/src/__tests__/oms-core.test.ts`
- **Verification Status:** **Corrected and Verified** (unit tests + UAT DB order `ORD-MXRGW24P-66E0` reconciled to `CONFIRMED`).

### BUG-003 — Warehouse picking queue inconsistency
- **Affected Route & Component:** `/wms` — `apps/api/src/modules/wms/wms.service.ts`
- **Severity / Priority:** High / P1
- **Expected Behaviour:** Warehouse dashboard Picking Queue KPI and the Picking & Packing queue list use identical eligibility criteria.
- **Actual Behaviour:** Dashboard KPI showed `1` while Picking & Packing queue showed `0`.
- **Root Cause:** `WmsService.getDashboard` counted orders with `status IN ('ALLOCATED', 'PARTIALLY_SHIPPED')` without checking `items: { some: { reservedQty: { gt: 0 } } }`, unlike `getPickingQueue`.
- **Files Changed:** `apps/api/src/modules/wms/wms.service.ts`
- **Verification Status:** **Corrected and Verified**.

### BUG-004 — Hardcoded localhost import/export links
- **Affected Route & Component:** `/imports` — `apps/web/src/app/(dashboard)/imports/page.tsx`
- **Severity / Priority:** High / P1
- **Expected Behaviour:** CSV/XLSX template and export links resolve via same-origin `/api/v1/imports/...` BFF routes on localhost, Cloudflare Tunnel, and staging.
- **Actual Behaviour:** SSR render called `getApiUrl()` while `typeof window === 'undefined'`, emitting `http://localhost:3001/api/v1/imports/...`.
- **Files Changed:** `apps/web/src/app/(dashboard)/imports/page.tsx`
- **Verification Status:** **Corrected and Verified**.

### BUG-005 — Blank warehouse movement quantities
- **Affected Route & Component:** `/wms` (Damaged & Movements tab) — `apps/web/src/app/(dashboard)/wms/page.tsx`
- **Severity / Priority:** Medium / P2
- **Root Cause:** Frontend rendered `m.quantity`, whereas `InventoryMovement` returns `quantityDelta`, `reservedDelta`, `damagedDelta`, and `inTransitDelta`.
- **Files Changed:** `apps/web/src/app/(dashboard)/wms/page.tsx`
- **Verification Status:** **Corrected and Verified**.

### BUG-006 — Order filter summary inconsistency
- **Affected Route & Component:** `/orders` — `apps/api/src/modules/orders/orders.service.ts`
- **Severity / Priority:** Medium / P2
- **Root Cause:** `OrdersService.listOrders` computed `total` using `where` (filtered) while `statusCounts` used `summaryWhere` (unfiltered `baseAnd`).
- **Files Changed:** `apps/api/src/modules/orders/orders.service.ts`
- **Verification Status:** **Corrected and Verified**.

### BUG-007 — Marketplace synchronization configuration failures
- **Affected Route & Component:** `/channels` — `apps/worker/src/channels-sync.ts`, `packages/database/src/channel-sync-engine.ts`, `apps/api/src/modules/channels/channels.service.ts`
- **Severity / Priority:** High / P1
- **Root Cause:** `scheduleChannelReconciliation` enqueued `RECONCILE` jobs for accounts without credentials and for `MEESHO` (`FILE_BASED`), and `executeChannelSyncJob` retried deterministic configuration errors 5 times to `DEAD_LETTER`.
- **Files Changed:** `apps/worker/src/channels-sync.ts`, `packages/database/src/channel-sync-engine.ts`, `apps/api/src/modules/channels/channels.service.ts`
- **Verification Status:** **Corrected and Verified** (UAT DB accounts reconciled: Meesho → `FILE_BASED`, Amazon/Flipkart → `API_ACCESS_PENDING`).

### BUG-008 — Authentication error classification
- **Affected Route & Component:** `/login` — `apps/web/src/app/(auth)/login/page.tsx`
- **Severity / Priority:** High / P1
- **Root Cause:** Login handler fell back to `'Invalid email or password'` on upstream 502/5xx errors and did not check `csrfRes.ok`.
- **Files Changed:** `apps/web/src/app/(auth)/login/page.tsx`
- **Verification Status:** **Corrected and Verified**.

### BUG-009 — React development CSP error
- **Affected Component:** `apps/web/src/lib/csp.ts`, `apps/web/src/middleware.ts`
- **Severity / Priority:** High / P1
- **Root Cause:** Strict CSP blocked Next.js 16 Turbopack dev-mode `eval()`. Isolated `'unsafe-eval'` strictly to `NODE_ENV === 'development'`; production CSP remains strict.
- **Verification Status:** **Corrected and Verified** (`apps/web/src/__tests__/auth-security.test.ts`).

### BUG-010 — Incomplete stock movement filters
- **Affected Route & Component:** `/inventory/movements` — `apps/web/src/app/(dashboard)/inventory/movements/page.tsx`
- **Severity / Priority:** Medium / P2
- **Root Cause:** Movement-type `<select>` omitted `RESERVE`, `RELEASE`, and `DAMAGE_RECOVER`.
- **Files Changed:** `apps/web/src/app/(dashboard)/inventory/movements/page.tsx`
- **Verification Status:** **Corrected and Verified**.
