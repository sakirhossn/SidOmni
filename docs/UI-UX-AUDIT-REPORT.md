# SidOmni — UI/UX Audit Report (Phase 10.3)

**Date:** 2026-12-18  
**Design Standard:** SidOmni Graphite & Neo Mint ([docs/design.md](./design.md))

---

## Improvements Implemented

1. **Brand Preservation:** Retained `SidOmniLogo` and all official Graphite & Neo Mint light/dark tokens (`#047857`, `#34D399`, `#151918`, `#F6F8F7`, `#0D100F`).
2. **Application Shell (`app-shell.tsx`):**
   - Sticky, independently scrollable desktop sidebar with collapsed tooltips and active emerald left-border indicator.
   - Sticky top bar with human-readable breadcrumbs (replacing raw UUIDs with `Details` and mapping route segments like `wms` → `Warehouse (WMS)`).
   - Notification Centre dialog backed by genuine operational alerts from `/finance/analytics`.
3. **Shared Table & Formatting System:**
   - Sticky `TableHeadCell` headers and row hover states in `DataTableWrapper`.
   - Shared `formatInrFromPaise` (`en-IN` grouping, e.g. `₹12,600.00`), `formatStatusLabel` (replacing raw enums like `LOCAL_SHOP`, `PARTIALLY_SHIPPED`, `RESERVE`, `RELEASE`), and `getStatusTone` in `apps/web/src/lib/presentation.ts`.
4. **Module-Specific UX Fixes:**
   - `/pos`: Non-blocking customer directory states (loading, empty, failed, malformed) keeping Walk-in billing always available, plus Indian INR formatting.
   - `/orders/[id]`: Disabled `Dispatch Shipment` when `reservedQty === 0` with clear guidance to reserve stock first.
   - `/wms`: Fixed blank movement quantities (`quantityDelta` / `reservedDelta` / `damagedDelta`).
   - `/analytics` & `/finance`: Clarified `Confirmed Pending Settlements` vs `Est. unsettled receivables`, and applied Indian INR grouping.
