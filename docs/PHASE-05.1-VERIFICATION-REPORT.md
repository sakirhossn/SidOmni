# SidOmni — Phase 05.1 Verification Report

**Date:** 2026-12-15  
**Scope:** Phase 05.1 — Code Reuse, Architecture Optimization & Technical Debt Prevention  
**Status:** **PASSED (All Local Verification, Concurrency, Security & E2E Gates)**

---

## 1. Automated Gate Results

| Check | Command | Result |
|---|---|---|
| Lint | `pnpm lint` | **PASSED** (0 errors across 7 workspace packages) |
| Type Check | `pnpm typecheck` | **PASSED** (0 errors across 7 workspace packages) |
| Build | `pnpm build` | **PASSED** (7 packages compiled) |
| Unit Tests | `pnpm test` | **PASSED** (49/49 tests across 7 packages) |
| RLS Verification | `pnpm db:rls:verify` | **PASSED** (`sidomni_app`, `rolsuper=false`, `rolbypassrls=false`, `fail-closed=true`) |
| Phase 05 Marketplace & Concurrent Shortage Retry | `node scripts/verify-phase05-marketplaces.mjs` | **PASSED** (7/7 checks, including concurrent `STOCK_SHORTAGE` retry HTTP 409, multi-line same-SKU partial/full retry, changed channel warehouse 409, unauthorized warehouse 403, and virtual-kit reservation/cancellation) |
| Phase 04.1 Hardening Regression | `node scripts/verify-phase04_1-hardening.mjs` | **PASSED** (9/9 checks) |
| Phase 04 Channels Regression | `node scripts/verify-phase04-channels.mjs` | **PASSED** (6/6 checks) |
| Phase 03.1 OMS Hardening Regression | `node scripts/verify-phase03_1-hardening.mjs` | **PASSED** (13/13 checks) |
| Authenticated E2E & WCAG 2.2 AA | `pnpm test:e2e -- --workers=1` | **PASSED** (31/31 tests across `360px`, `768px`, `1024px`, `1440px`, light & dark mode) |
| Dependency Audit | `pnpm security:audit` (`pnpm audit --audit-level=high`) | **PASSED** (0 High/Critical; 1 Low, 4 Moderate) |
| Secret Scan | `node scripts/check-secrets.mjs` | **PASSED on source** (0 secrets in tracked source; only gitignored `.env.local` matched) |

---

## 2. Concurrent `STOCK_SHORTAGE` Retry, Warehouse Scope & Multi-Line SKU Verification

- `ChannelsService.resolveException` (`STOCK_SHORTAGE`) locks `channel_order_exceptions` (`FOR UPDATE`), revalidates `status === 'OPEN'`, locks `orders`, `order_items`, and active `order_reservations`, enforces `assertOrderWarehouseScopeInTx` across all existing order/item/reservation locations and `defaultLocationId`, enforces `assertOrderAllocationCompatibilityInTx` against cross-warehouse split allocations, and reserves all matching under-reserved SKU lines via `reserveOrderItemInTx` with deterministic `deriveSubKey('ex-res', exc.id, item.id, comp.variantId)`.
- Verified in `verify-phase05-marketplaces.mjs` Checks 6 & 7:
  - Concurrent retries via `Promise.allSettled`: 1 succeeds, 1 fails with HTTP `409 Conflict`, and `inventory_balances.reserved_qty` increments once.
  - Multi-line same-SKU order: partial stock reserves line 1 and keeps exception `OPEN` (`resolved: false`); replenishing reserves line 2 without double-reserving line 1 and marks `RESOLVED`.
  - Changed channel default warehouse: fails with HTTP `409 Conflict`.
  - Unauthorized warehouse user (`ASSIGNED_LOCATIONS` for WH2 only): fails with HTTP `403 Forbidden`.
  - Virtual-kit shortage retry + `cancelOrder`: reserves and releases exact component quantities (`2` units).

---

## 3. Known Limitations

- Live external marketplace APIs (Amazon SP-API, Flipkart Seller API, Shopify) were verified against isolated local mock servers because live merchant credentials are not present in this environment.
- CI-only scanners (`gitleaks`, `semgrep`, `trivy`, `osv-scanner`) are configured in `.github/workflows/ci.yml` and not installed locally on Windows.
