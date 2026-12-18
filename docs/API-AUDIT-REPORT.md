# SidOmni — API Audit Report (Phase 10.3)

**Date:** 2026-12-18  
**Scope:** NestJS REST API (`/api/v1`) and Next.js Same-Origin BFF Proxy (`/api/v1/[...path]`)

---

## Findings & Remediations

1. **POS Customer Contract (`GET /api/v1/orders/customers`):** Confirmed backend returns a direct array `Customer[]`. Added `parsePosCustomersResponse` and `extractCollectionArray` in `apps/web/src/lib/pos-contracts.ts` to validate and normalize array/envelope responses without crashing POS.
2. **Order Summary Filtering (`GET /api/v1/orders`):** Fixed `OrdersService.listOrders` so `statusCounts` (`summary`) uses the same filtered `where` clause as `total` and `data`.
3. **Shipment Dispatch Guard (`POST /api/v1/orders/:id/shipments`):** Enforced `reqItem.quantity <= currentItemReserved` in `OrdersService.createAndDispatchShipment` so unreserved or expired-reservation stock cannot be dispatched without reallocation.
4. **WMS Picking Queue Consistency (`GET /api/v1/wms/dashboard` & `/picking-queue`):** Unified both endpoints using `buildPickingQueueWhere` (`status IN ('ALLOCATED', 'PARTIALLY_SHIPPED')` and `items: { some: { reservedQty: { gt: 0 } } }`).
5. **Channel Manual Sync Guard (`POST /api/v1/channels/accounts/:id/sync`):** Added `!acct.encryptedCredentialsJson` check in `ChannelsService` so credential-less accounts cannot enqueue API sync jobs.
6. **Import/Export Downloads (`/api/v1/imports/...`):** Confirmed relative `/api/v1/imports/...` routes stream through the same-origin BFF proxy with `Content-Type`, `Content-Disposition`, and auth cookies preserved.
