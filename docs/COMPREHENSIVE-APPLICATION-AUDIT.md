# SidOmni — Comprehensive Application Audit (Phase 10.3)

**Date:** 2026-12-18  
**Baseline Commit:** `4a45331` (`main`) + Phase 10.3 & P0 Auth Security Remediations  
**Scope:** Monorepo (`apps/web`, `apps/api`, `apps/worker`, `packages/database`, `packages/shared`, `packages/channel-adapters`, `packages/config`)

---

## 1. Architecture & Environment Verification

- **Frontend (`apps/web`):** Next.js 16.5.1 (App Router, Turbopack), React 19.3.1, Tailwind CSS v4, Geist Sans & Mono, same-origin BFF proxy `/api/v1/[...path]`.
- **API (`apps/api`):** NestJS Modular Monolith (`/api/v1`), global `AuthGuard` → `MfaAssuranceGuard` → `RolesAndScopeGuard`, `ThrottlerGuard`, `CsrfMiddleware`.
- **Worker (`apps/worker`):** Standalone `pg-boss` worker with lease recovery (`QUEUE_LEASE_SECONDS = 300`), reservation expiry sweep, and channel reconciliation scheduler.
- **Database (`packages/database`):** PostgreSQL (`sidomni_dev` local), 19 SQL migrations (`0001`–`0019`), `FORCE ROW LEVEL SECURITY` verified via `pnpm db:rls:verify` (`sidomni_app`, `rolsuper=false`, `rolbypassrls=false`, `fail-closed=true`).

---

## 2. Key Audit Findings & Remediations

1. **P0 POS Runtime Crash (`BUG-001`):** Fixed API/UI contract mismatch on `/orders/customers` (direct array vs `{ data }` envelope) with runtime validation (`pos-contracts.ts`) and non-blocking customer states.
2. **Reservation Expiry & Fulfilment State Machine (`BUG-002`):** Added `recalculateOrderFulfilmentStatusInTx` to `oms-core.ts`, integrated into `releaseExpiredOrderReservations` in `apps/worker/src/main.ts`, enforced active-reservation check in `OrdersService.createAndDispatchShipment`, and disabled unreserved dispatch in `/orders/[id]`.
3. **WMS Picking Queue Consistency (`BUG-003`):** Unified `WmsService.getDashboard` and `WmsService.getPickingQueue` using shared `buildPickingQueueWhere`.
4. **Same-Origin Import/Export (`BUG-004`):** Replaced SSR-evaluated `getApiUrl()` hrefs in `/imports` with relative `/api/v1/imports/...` BFF routes.
5. **WMS Movements & Movement Filters (`BUG-005`, `BUG-010`):** Mapped `quantityDelta`/`reservedDelta`/`damagedDelta` in `/wms` and added `RESERVE`, `RELEASE`, and `DAMAGE_RECOVER` filters in `/inventory/movements`.
6. **Order Filter Summary (`BUG-006`):** Applied filtered `where` to `statusCounts` in `OrdersService.listOrders`.
7. **Marketplace Sync Hygiene (`BUG-007`):** Excluded `FILE_BASED` and credential-less accounts from `scheduleChannelReconciliation`, blocked credential-less manual syncs, and prevented 5x retries on deterministic config errors.
8. **Auth Error Classification & CSP (`BUG-008`, `BUG-009`):** Distinguished 5xx/429 from 401 on `/login`; isolated `'unsafe-eval'` strictly to `NODE_ENV === 'development'`.
9. **Financial & Inventory Integrity:** Reconciled UAT baseline (`₹7,273.56` gross, `₹6,794.00` taxable, `₹479.56` GST, `₹6,014.61` estimated receivables, `122` units / `₹69,450.00` inventory) and explained HSN `62052000` CGST `₹119.89` / SGST `₹119.91` odd-paise split.
