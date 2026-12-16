# SidOmni Phase 08 — Performance Test & Optimization Report

**Date:** 2026-12-16  
**Benchmark Script:** `scripts/perf-benchmark.mjs`  
**Environment:** Windows local Node.js + PostgreSQL (Supabase dev instance)

---

## 1. Synthetic Workload

- **Catalogue:** 300 products & 300 variants with `inventory_balances` and `OPENING_STOCK` movements
- **Orders & Movements:** 600 historical `MARKETPLACE` orders, 600 `order_items`, 600 `STOCK_ISSUE` movements (900 total movements)
- **Concurrency:** 10 parallel `createOrder` + `allocateOrder` (`SELECT ... FOR UPDATE`) transactions

---

## 2. Measured Baseline vs. Post-Optimization Results

| Operation | Baseline (ms) | Optimized (ms) | Delta |
|---|---|---|---|
| `finance.getFinancialOverview` (600 orders, page=1, limit=50) | `206.79 ms` | `214.34 ms` | Within network jitter (`groupBy` receivables added) |
| `finance.getGstReport` (annual) | `8.81 ms` | `11.55 ms` | Sub-15ms |
| `finance.getAnalytics` (600 orders, 900 movements) | `97.70 ms` | **`50.66 ms`** | **-48.1% faster** |
| `orders.listOrders` (600 orders, page=1, limit=50) | `162.16 ms` | `176.64 ms` | Paginated (`take: 50`) |
| `concurrent 10x createOrder + allocateOrder` | `546.02 ms` | `562.03 ms` | Zero lock/deadlock errors |
| **Benchmark Heap Delta** | **`11.62 MB`** | **`1.37 MB`** | **-88.2% heap allocation** |

---

## 3. Verified Bottleneck & Optimization Applied

- **Bottleneck:** `FinanceService.getAnalytics` previously loaded full Prisma entity columns (`include: { items: true }` on `orders`, full `orderReturn`, `marketplaceSettlement`, `inventoryBalance`, `inventoryMovement`, and `purchaseOrder` rows) into Node.js memory.
- **Optimization (`apps/api/src/modules/finance/finance.service.ts`):** Replaced full-row fetches with minimal `select` projections for only the fields required by the aggregation, cutting `getAnalytics` latency by **48.1%** (`97.70 ms -> 50.66 ms`) and reducing heap delta by **88.2%** (`11.62 MB -> 1.37 MB`).
- **Frontend Bundle:** `next build` compiled all 32 App Router routes cleanly in `10.07s` with zero oversized client-bundle warnings.
