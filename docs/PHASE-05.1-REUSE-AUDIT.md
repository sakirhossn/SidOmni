# SidOmni — Phase 05.1 Code Reuse & Technical Debt Audit

**Date:** 2026-12-15  
**Scope:** Repository-wide audit with focused consolidation across `packages/database`, `apps/api`, `apps/worker`, `packages/channel-adapters`, and `apps/web`.

---

## 1. Duplicate Implementations Identified & Resolved

| # | Duplicate / Overlapping Implementation | Resolution |
|---|---|---|
| 1 | `deriveSubKey()` duplicated in `packages/database/src/oms-core.ts`, `packages/database/src/channel-sync-engine.ts`, and `apps/api/src/modules/orders/orders-helpers.ts` | Consolidated into `packages/database/src/oms-core.ts` and re-exported from `@sidomni/database` and `orders-helpers.ts`, preserving exact SHA-256 key format (`${prefix}:${digest}`). |
| 2 | `expandVariantComponentsInTx()` and `getVirtualKitSnapshotInTx()` duplicated between `packages/database/src/oms-core.ts`, `apps/api/src/modules/orders/orders.service.ts`, and inline in `packages/database/src/channel-sync-engine.ts` | Consolidated into `packages/database/src/oms-core.ts`, preserving historical `componentSnapshotsJson` on order items and reservations. |
| 3 | `lockOrderAndItemsForUpdate()` duplicated between `OrdersService` and inline `FOR UPDATE` queries in `oms-core.ts` and `channel-sync-engine.ts` | Consolidated into `packages/database/src/oms-core.ts` (`lockOrderAndItemsForUpdate`) and reused across `OrdersService`, `cancelOrderInTx`, `ingestNormalizedChannelOrderInTx`, and `ChannelsService.resolveException`. |
| 4 | Stock reservation logic (`RESERVE` stock mutation + `OrderReservation` + `OrderItem.reservedQty`) duplicated across `OrdersService.allocateOrder`, `ingestNormalizedChannelOrderInTx`, and `ChannelsService.resolveException` (`STOCK_SHORTAGE`) | Consolidated into `reserveOrderItemInTx()` in `packages/database/src/oms-core.ts`, preserving workflow-specific differences (`SAVEPOINT` non-throwing exception capture during channel import vs strict throw in OMS allocation). |
| 5 | Concurrent `STOCK_SHORTAGE` retry race & non-deterministic `Date.now()` idempotency key in `ChannelsService.resolveException` | Hardened with `SELECT ... FOR UPDATE` on `channel_order_exceptions`, `lockOrderAndItemsForUpdate` on the referenced order, post-lock state revalidation (`exc.status === 'OPEN'`, `order.status`, remaining unreserved qty), and deterministic `deriveSubKey('ex-res', exc.id, item.id, comp.variantId)`. |

---

## 2. Frontend & Other Audit Observations

- **Frontend UI Components:** Audited `apps/web/src/app/**` — pages consistently reuse `@/components/ui/badge` (`StatusIndicator`), `@/components/ui/button` (`Button`), `@/components/ui/card` (`Card`), `@/components/ui/states` (`EmptyState`, `ErrorState`, `LoadingSkeleton`), and `@/components/ui/table` (`DataTableWrapper`, `TableCell`, `TableHeadCell`), aligned with `docs/design.md`.
- **No Unnecessary Rewrite:** Existing `PgBoss` lazy singletons in `ChannelsService`, `OrdersService`, and `ImportsService` are small and module-scoped; kept intact to avoid unnecessary cross-module coupling.
