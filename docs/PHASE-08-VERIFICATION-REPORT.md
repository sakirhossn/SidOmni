# SidOmni Phase 08 & 08.1 — Final Verification Report

**Date:** 2026-12-16  
**Phase:** Phase 08.1 RC2 Final Release Closure — Security, Financial Accuracy, Idempotency & Production Readiness  
**Status:** Complete (All local gates passed; CI scanners & PITR upgrade pending external infrastructure; awaiting explicit user approval for production deployment)

---

## 1. Code Reuse Audit & Duplicate Functionality Consolidated

1. **Consolidated `PgBoss` Queue Initialization (`apps/api/src/common/queue.service.ts`):** Replaced 3 separate `new PgBoss(...)` connection pools in `OrdersService`, `ChannelsService`, and `ImportsService` with a single managed `QueueService` singleton per API process (with promise-serialized startup and graceful `SIGTERM` shutdown).
2. **Consolidated `parseInrToPaise` (`packages/shared/src/inventory-math.ts`):** Removed duplicate currency parsers in `orders-helpers.ts`, `imports.service.ts`, `inventory-core.ts`, and `finance.service.ts` (`parsePaiseField`), routing all through `parseInrToPaise(raw, { allowNegative })` in `@sidomni/shared`.
3. **Consolidated & Fixed Canonical Payload Hashing (`packages/shared/src/security.ts`):** Added `canonicalizeForHash` / `serializeCanonicalPayload` (handling `Date`, `bigint`, nested arrays, and sorted object keys) and reused it across `orders-helpers.ts`, `inventory.service.ts`, and `inventory-core.ts` (fixing the `JSON.stringify(obj, Object.keys(obj).sort())` bug that dropped nested object keys).

---

## 2. Files & Dependencies Removed (Evidence-Based)

| Item | Location | Verification & Reason |
|---|---|---|
| `bwip-js` | `apps/web/package.json` | 0 imports in `apps/web/src` (barcodes rendered server-side in `apps/api`) |
| `zod` | `apps/web/package.json` | 0 imports in `apps/web/src` |
| `exceljs` | `apps/worker/package.json` | 0 imports in `apps/worker/src` |
| `@sidomni/channel-adapters` | `apps/worker/package.json` | 0 direct imports in `apps/worker/src` (used transitively via `@sidomni/database`) |

*(No source files, migrations, tests, branding assets, or required documentation were deleted.)*

---

## 3. Financial Corrections (Phase 08 & 08.1)

1. **Line-Item Mixed-Rate GST Refunds (`FinanceService.getAnalytics`):** Separated completed `REFUNDED` returns from pending returns (`REQUESTED`/`APPROVED`/`RECEIVED`) and computed tax-exclusive refund deductions from actual returned `orderReturn.items` -> `orderItem.taxablePaise / lineTotalPaise` (`10500` paise @ 5% GST deducts **`10000`** taxable paise, not `9417`).
2. **Credit Notes (`OrdersService.issueCreditNote`):** Added line-level `items` support, isolated per-line GST rate math, tracked cumulative remaining balances (`quantity`, `taxablePaise`, `discountPaise`, `cgstPaise`, `sgstPaise`, `igstPaise`, `shippingPaise`, `totalPaise`), and eliminated 1-paise rounding residue when crediting remaining line balances.
3. **Historical COGS (`OrdersService.approveAndReceiveReturn` & `FinanceService.getAnalytics`):** Return `STOCK_RECEIPT` now reverses at the original dispatched `STOCK_ISSUE` unit cost (`referenceType IN ('order', 'order_shipment', 'pos_sale')`) regardless of later `avg_cost_paise` changes; `restockedCogsPaise` reverses only `restockQty` while `damagedQty` remains in `historicalCogsPaise`.
4. **Marketplace Receivables (`FinanceService.getFinancialOverview` & `getAnalytics`):** Unified calculation separating `confirmedSettlementReceivablesPaise` (unreconciled payouts `net - actualPaid`) from `estimatedUnsettledOrderReceivablesPaise` (unsettled marketplace order obligations).
5. **Duplicate Settlement Prevention (`FinanceService`):** Canonicalized & sorted `SettlementRowInput` fields in `computeSettlementFileHash`, added cross-settlement `transactionId` uniqueness scoped by `(organizationId, platform, channelAccountId)`, and added `pg_advisory_xact_lock` inside `importSettlement` to prevent concurrent duplicate races.
6. **Non-Zero Variance Acceptance:** Enforced `acceptVariance: true` + discrepancy note in API (`reconcileSettlement`) and UI ([finance/page.tsx](file:///c:/1002/Agent/SidOmni/apps/web/src/app/(dashboard)/finance/page.tsx)).

---

## 4. Security, Rate Limiting, Logging & Overview UI

- **Session Expiry Persistence (`auth.guard.ts`, `auth.controller.ts`):** Moved `EXPIRED` and `IDLE_TIMEOUT` status persistence to commit before throwing `UnauthorizedException` (previously rolled back by Prisma transaction rollback).
- **Rate Limiting (`auth.controller.ts`, `finance.controller.ts`, `main.ts`):** Enabled `trust proxy` in production; enforced `@Throttle` on `/auth/session` (20/15m), `/auth/step-up` (5/10m), `/auth/onboarding` (3/1h), `/finance/gst/export` (5/10m), and financial settlement mutations (10/1m).
- **Centralized Security Logging (`safe-exception.filter.ts`):** Structured allowlisted JSON logging for `AUTH_FAILURE` (401), `ACCESS_DENIED` (403), `RATE_LIMITED` (429), and `INTERNAL_ERROR` (500) using `request.path` (never query strings, headers, tokens, or fabricated org IDs).
- **Overview Dashboard (`apps/web/src/app/(dashboard)/overview/page.tsx`):** Replaced Phase 01 placeholder with live authorized KPIs, recent orders, and connected channel health using SidOmni Design System v1.0.

---

## 5. Verification & Test Evidence (Phase 08.1)

| Check | Result |
|---|---|
| `pnpm lint` | **Passed** (0 errors across 7 packages; 2 pre-existing `no-console` warnings) |
| `pnpm typecheck` | **Passed** (0 errors across 7 packages) |
| `pnpm test` | **Passed** (**66/66** across 7 packages) |
| `pnpm build` | **Passed** (6/6 packages, 32 Next.js routes) |
| `pnpm db:rls:verify` | **Passed** (`sidomni_app`, `rolsuper=false`, `rolbypassrls=false`, fail-closed, `auth_rate_limits=locked`) |
| `node scripts/verify-phase08-pregate.mjs` | **Passed** (13/13 checks: receivables, auth, dedup, mixed GST CN, same-SKU COGS, concurrent pre-auth login rate-limit + restart persistence) |
| `node scripts/verify-phase07_1.mjs`, `verify-phase07.mjs`, `verify-phase05-marketplaces.mjs` | **Passed** |
| `node scripts/verify-backup-restore-drill.mjs` | **Passed** (10 tables, SHA-256 verified, `24.64 ms` export / `68.83 ms` restore) |
| `node scripts/perf-benchmark.mjs` | **Passed** (`getAnalytics` `61.21 ms`, heap delta `2.52 MB` vs baseline `97.70 ms` / `11.62 MB`) |
| `pnpm test:e2e` | **Passed** (**38/38** across desktop/tablet/mobile, light & dark, WCAG 2.2 AA) |
| `pnpm security:audit` | **Passed** (0 Critical, 0 High; 4 Moderate, 1 Low) |
| **Gitleaks / Semgrep / Trivy / OSV-Scanner** | **Not Executed Locally** (Configured in `.github/workflows/ci.yml` for `ubuntu-latest`; not installed on Windows) |

---

## 6. Outstanding Production Blockers

1. Run CI security scanners (`gitleaks`, `semgrep`, `trivy`, `osv-scanner`) on `ubuntu-latest` in GitHub Actions.
2. Upgrade Supabase from Free tier (24h daily snapshots) to Pro + PITR add-on to meet RPO ≤ 15 minutes.
3. Configure production KMS/vault secrets (`CREDENTIALS_ENCRYPTION_KEY_*`, `CSRF_SECRET`, `HEALTH_CHECK_TOKEN`), `Confirm email = ON`, and disable public signup in Supabase Auth Dashboard.
4. Obtain explicit user approval before provisioning production infrastructure or deploying.
