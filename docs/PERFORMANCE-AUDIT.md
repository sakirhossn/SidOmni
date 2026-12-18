# SidOmni — Performance Audit (Phase 10.3)

**Date:** 2026-12-18

---

## Verified Performance & Build Observations

1. **Production Build (`pnpm build`):** Next.js 16.5.1 (Turbopack) compiled all 33 routes cleanly in ~26.3s total across all 6 monorepo packages (`@sidomni/shared`, `@sidomni/channel-adapters`, `@sidomni/database`, `@sidomni/worker`, `@sidomni/api`, `@sidomni/web`).
2. **TypeScript & Lint:** `pnpm typecheck` (~14.4s) and `pnpm lint` (~21.9s) pass with 0 errors.
3. **Worker Efficiency (BUG-007):** Eliminating 5x dead-letter retry loops on deterministic missing-credential / `FILE_BASED` channel sync jobs removes unnecessary DB transactions and `pg-boss` queue churn.
4. **API Query Consistency (BUG-003, BUG-006):** `WmsService.getDashboard` and `OrdersService.listOrders` execute `Promise.all` parallelized Prisma queries inside tenant-scoped transactions.
5. **Known External Latency Note:** Remote UAT over Cloudflare Tunnel (`*.trycloudflare.com`) introduces edge/tunnel RTT outside the application; routing browser calls through same-origin `/api/v1/[...path]` eliminates cross-origin preflight round-trips.
