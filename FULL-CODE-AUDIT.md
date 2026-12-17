# SidOmni — Comprehensive Full-Code Audit Report

**Audit Date:** 2026-12-17  
**Baseline Commit SHA:** `7044ed501a2b94ae543470d1fc08e2dd0c5c921d` (`7044ed5`, plus local deployment/env/worker/test-harness updates in working tree)  
**Scope:** All tracked and relevant untracked source files (`apps/*`, `packages/*`, `tests/*`, `scripts/*`, `infrastructure/*`, `.github/workflows/*`, `docs/*`, hidden root configs).  
**Status:** **Remediated & Verified** (All Critical/High findings fixed; Docker container runtime & live marketplace sync remain externally blocked on host/credentials).

---

## 1. Module & Dependency Inventory

| Workspace / Package | Path | Purpose | Key Dependencies |
|---|---|---|---|
| **Root Monorepo** | `package.json` | Turborepo + pnpm (`12.16.1`), Node `>=22.12.0`, Playwright E2E, Prettier, ESLint, Vitest | `turbo`, `vitest`, `@playwright/test`, `@axe-core/playwright`, `typescript`, `eslint`, `prettier` |
| **`@sidomni/web`** | `apps/web` | Next.js 16.5.1 App Router frontend + PWA (32 routes, Geist Sans/Mono, Tailwind v4) | `next`, `react`, `react-dom`, `@supabase/ssr`, `@supabase/supabase-js` *(unused direct import)*, `geist`, `lucide-react`, `@sidomni/shared` |
| **`@sidomni/api`** | `apps/api` | NestJS 12.6.3 Modular Monolith (`/api/v1`, Auth/MFA/RBAC/CSRF/Throttler, 14 controllers) | `@nestjs/*`, `@prisma/adapter-pg`, `pg`, `pg-boss`, `jose`, `helmet`, `cookie-parser`, `bwip-js`, `exceljs`, `adm-zip`, `zod`, `@sidomni/*` |
| **`@sidomni/worker`** | `apps/worker` | Standalone `pg-boss` background worker (`import.execute`, `channel.sync`, sweeps, heartbeats) | `pg-boss`, `zod` *(unused except dead `job-runner.ts` helper)*, `@sidomni/database`, `@sidomni/shared` |
| **`@sidomni/database`** | `packages/database` | Prisma 7.10.1 schema, 18 SQL migrations, `FORCE RLS` verifier, tenant/OMS/sync engines | `@prisma/client`, `@prisma/adapter-pg`, `pg`, `@sidomni/channel-adapters`, `@sidomni/shared` |
| **`@sidomni/channel-adapters`** | `packages/channel-adapters` | Adapters for Amazon, Flipkart, Meesho, Shopify, WooCommerce, Custom Web + AES-256-GCM + SSRF guard | `zod` |
| **`@sidomni/shared`** | `packages/shared` | Env schema, RBAC permissions, INR paise/decimal math, error codes, canonical hashing | `zod` |
| **`@sidomni/config`** | `packages/config` | Shared ESLint & TypeScript configs | ESLint / TS presets |

---

## 2. Summary of Findings by Severity

| Severity | Count | Key Themes |
|---|---:|---|
| **Critical** | **5** | Unvalidated return inspection negative-qty stock exploit (**Fixed**); SSRF/credential exfiltration via unvalidated Amazon/Flipkart endpoint overrides (**Fixed**); `pg-boss` retries bypassed in worker (**Fixed**); production Docker `web` missing `NEXT_PUBLIC_*` build args (**Fixed**); nested `<table>` inside `<DataTableWrapper>` (**Fixed**) |
| **High** | **20** | Finance mutation `@RequirePermissions('finance:read')` (**Fixed**); transfer duplicate `variantId` crash (**Fixed**); `reverseMovement` valuation divergence (**Fixed**); unvalidated `poItemId` on non-PO GRNs (**Fixed**); path-traversal `startsWith` without `path.sep` (**Fixed**); `orders-pdf.ts` runtime dependency on `@playwright/test` (**Fixed**); `PosService.openSession` race (**Fixed**); unvalidated UUID/enum query params causing 500s (**Fixed**); missing append-only DB triggers (**Fixed**); missing `REVOKE ALL FROM PUBLIC` in `0012`/`0013`/`0015` (**Fixed**); outbox/reconcile duplicate dispatch races (**Fixed**); non-atomic sync cursor & lease expiry (**Fixed**); `SAVEPOINT` abort handling (**Fixed**); `ShopifyAdapter` `InventoryItem` GID & OAuth flag (**Fixed**); WooCommerce/CustomWeb/Meesho schema validation (**Fixed**); Tailwind v4 `@custom-variant dark` missing (**Fixed**); nonfunctional onboarding form (**Fixed**); missing `<label>`/`aria-label` on inputs (**Fixed**); mobile header hides org switcher + non-scrollable nav (**Fixed**); worker missing shared storage volume (**Fixed**) |
| **Medium** | **13** | Barcode `NaN` `heightMm` (**Fixed**); orphaned image uploads & unvalidated category/brand FKs (**Fixed**); XLSX export missing `MAX_EXPORT_BYTES` (**Fixed**); replacement order `Math.random()` (**Fixed**); formula-injection `-` gap (**Fixed**); duplicate partial unique index (**Fixed**) & `CycleCountLine` Prisma `COALESCE` representation (**Accepted Risk**); missing worker recovery indexes (**Fixed**); missing `SET search_path` on DB functions (**Fixed**); unseeded RBAC permissions in SQL (**Fixed**); worker `activeJobs=0` & shutdown guard (**Fixed**); adapter 401/403 retry (**Fixed**) & Amazon N+1/`productType` (**Accepted Risk**); Meesho `unitPricePaise > listedPaise` math (**Fixed**); frontend duplication, copy, hex colors, mobile touch target & CI E2E (**Fixed**) |
| **Low** | **6** | `auth_rate_limits` delete & `switchOrg` cookie `maxAge` (**Fixed**); `CsrfMiddleware` empty-secret fallback (**Fixed**); duplicated helpers & unused `matchesOmsPayloadHash`/`reserveBundleComponentsForLocation` (**Fixed / Accepted Risk**); unused `executeTenantSafeJob`, duplicate `rbac.ts` entries, `validateSafeChannelUrl` suffix dot check (**Fixed**); unused `@supabase/supabase-js` in web, `DashboardLayout` `redirect()` in `try/catch`, `analytics` `EmptyState` (**Fixed**); 17 historical regression scripts retained (**Accepted Risk**) & `Dockerfile` monorepo copy (**Accepted Risk**) |

*(Severity counts above match the exact numbered findings in Sections 3–6: 5 Critical, 20 High, 13 Medium, 6 Low = 44 total findings.)*

---

## 3. Critical Findings

1. **[Fixed] Unvalidated Return Inspection Payload Enables Negative/Fractional Stock & Over-Restocking**
   - **Location:** `apps/api/src/modules/orders/orders.controller.ts:296-318`, `apps/api/src/modules/orders/orders.service.ts:1622-1735`
   - **Evidence:** `approveAndReceiveReturn` casts `body` without Zod validation and only checks `restockQty + damagedQty + rejectedQty !== ri.quantity`. Passing `{ restockQty: 5, damagedQty: 0, rejectedQty: -4 }` for `quantity = 1` passes validation and restocks 5x inventory.
   - **Fix & Evidence:** Added `receiveReturnSchema` (`z.number().int().min(0).max(100_000)`) in `orders.controller.ts` and integer/non-negative domain guards in `orders.service.ts`; verified by `remediation-integrity.test.ts`.

2. **[Fixed] SSRF / Credential Exfiltration via Unvalidated Endpoint Overrides (`AmazonAdapter`, `FlipkartAdapter`)**
   - **Location:** `packages/channel-adapters/src/adapters/amazon.adapter.ts:88-98, 114-131`, `packages/channel-adapters/src/adapters/flipkart.adapter.ts:81-90, 103-111`, `apps/api/src/modules/channels/channels.service.ts:124-145`
   - **Evidence:** `spApiEndpoint`, `lwaTokenUrl`, and `flipkartBaseUrl` accept any public `https://` host without `requiredHostSuffix` / domain allowlist, allowing a user with `channel:credentials` to exfiltrate OAuth secrets/tokens to an attacker-controlled HTTPS server.
   - **Fix & Evidence:** Added `AMAZON_SP_API_HOSTS`, `AMAZON_LWA_HOSTS`, `FLIPKART_API_HOSTS` and `allowedHosts` enforcement in `security.ts`, `ChannelsService`, `AmazonAdapter`, and `FlipkartAdapter`; verified by `remediation-integrity.test.ts`.

3. **[Fixed] `pg-boss` Retries Completely Bypassed in Worker Handlers**
   - **Location:** `apps/worker/src/main.ts:533-537, 550-569`, `apps/worker/src/job-runner.ts:10-15`, `packages/database/src/channel-sync-engine.ts:944-983`
   - **Evidence:** `boss.work` handlers catch errors and return status objects without throwing, so `pg-boss` marks every job `completed` on attempt 1. `DEFAULT_JOB_RETRY_OPTIONS` is also passed to `new PgBoss(...)` instead of `createQueue()` / `send()`.
   - **Fix & Evidence:** Removed `DEFAULT_JOB_RETRY_OPTIONS` from `new PgBoss(...)`; configured `createQueue('import.execute', DEFAULT_JOB_RETRY_OPTIONS)` and `createQueue('channel.sync', { expireInSeconds: 300 })` (with `channel_sync_jobs` authoritative durable retry via `next_retry_at` and `singletonKey`); verified by `verify-phase05-marketplaces.mjs` (7/7).

4. **[Fixed] Production Docker `web` Build Missing `NEXT_PUBLIC_*` Build Arguments**
   - **Location:** `infrastructure/docker-compose.prod.yml:69-77` (compare `api` at `27-35`), `infrastructure/Dockerfile:21-30`
   - **Evidence:** `web` omits `build.args`, so Next.js bakes `Dockerfile` placeholder defaults (`https://app.sidomni.example`, `https://YOUR_PROJECT.supabase.co`) into the client bundle.
   - **Fix & Evidence:** Added `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SUPABASE_URL`, and `NEXT_PUBLIC_SUPABASE_ANON_KEY` to `web.build.args` in `infrastructure/docker-compose.prod.yml` (Docker runtime build externally blocked locally as Docker Engine is not installed on Windows host).

5. **[Fixed] Nested `<table>` Inside `<DataTableWrapper>`**
   - **Location:** `apps/web/src/components/ui/table.tsx:3-19`, `apps/web/src/app/(dashboard)/overview/page.tsx:242-271`, `apps/web/src/app/(dashboard)/finance/page.tsx:343-364, 373-390, 537-577, 589-605, 812`
   - **Evidence:** `DataTableWrapper` already renders `<table>`, so nesting `<table>` inside it produces invalid `<table><table>...</table></table>` HTML and breaks WCAG 1.3.1 table semantics.
   - **Fix & Evidence:** Removed all nested `<table>`/`</table>` tags inside `<DataTableWrapper>` in `overview/page.tsx` and `finance/page.tsx`; verified by `phase07-authenticated.spec.ts` WCAG 2.2 AA tests.

---

## 4. High Findings

1. **[Fixed] Finance Settlement Mutation Endpoints Declare `@RequirePermissions('finance:read')`** — `apps/api/src/modules/finance/finance.controller.ts:164-222` (added `'refund:approve'` to `@RequirePermissions('finance:read', 'refund:approve')` so `RbacGuard` evaluates `requiresMfa()` & `requiresRecentAuth()` against `refund:approve`, while preserving `finance.service.ts` `assertCanReconcile`).
2. **[Fixed] Duplicate `variantId` Items in Stock Transfer Break Dispatch & Receive** — `apps/api/src/modules/inventory/inventory.service.ts` (keyed `movKey` and `payloadHash` by `item.id` instead of `item.variantId` in `executeDispatchInTx` and `executeReceiveInTx`).
3. **[Fixed] `reverseMovement` Valuation Clamp Causes Permanent Ledger Divergence** — `apps/api/src/modules/inventory/inventory.service.ts` (writes `actualCostDelta = newTotalValue - locked.total_value_paise` to `inventory_movements.totalCostPaise`, verified by `remediation-integrity.test.ts`).
4. **[Fixed] Unvalidated `poItemId` on Non-PO GRNs** — `apps/api/src/modules/purchasing/purchasing.service.ts` (rejects `poItemId` when `purchaseOrderId` is absent and forces `poItemId: null` on non-PO GRNs).
5. **[Fixed] Path-Traversal Prefix Check Missing `path.sep`** — `apps/api/src/modules/catalogue/catalogue.service.ts`, `apps/api/src/modules/imports/imports.service.ts` (enforces `path.sep`-terminated root prefix before file reads/unlinks).
6. **[Fixed] PDF Generation Depends on Undeclared Dev Package `@playwright/test`** — `apps/api/src/modules/orders/orders-pdf.ts`, `apps/api/package.json` (added `playwright-core: 1.65.2` to `apps/api/package.json` dependencies, updated `loadPlaywright()` to resolve `playwright-core` with `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` support; verified 15,248-byte `%PDF-` generation locally).
7. **[Fixed] Race Condition in `PosService.openSession`** — `apps/api/src/modules/pos/pos.service.ts` & `0019_final_remediation` (added `SELECT ... FOR UPDATE` lock on `pos_registers` and partial unique index `uq_pos_sessions_open_register`).
8. **[Fixed] Unvalidated UUID/Enum Query & Body Params Trigger 500 DB Errors** — `apps/api/src/common/validation.ts` (`parseBody`, `parseOptionalUuid`, `parseOptionalEnum`) applied across `orders`, `catalogue`, `inventory`, `finance`, `pos`, `purchasing`, `wms`, `channels`, and `imports` controllers.
9. **[Fixed] Append-Only Tables (`audit_logs`, `inventory_movements`, `order_events`) Lack DB Triggers** — `0019_final_remediation/migration.sql` (added `BEFORE UPDATE OR DELETE` trigger `prevent_append_only_mutation()` with `SET search_path = pg_catalog, public`; verified live by DB trigger enforcement during tests).
10. **[Fixed] Missing `REVOKE ALL FROM PUBLIC` & Unguarded `GRANT ... TO sidomni_app` in Migrations `0012`, `0013`, `0015`** — `0019_final_remediation/migration.sql` (revoked `PUBLIC` privileges on all 18 tables from `0012`/`0013`/`0015` without rewriting applied migrations).
11. **[Fixed] Duplicate Job Dispatch & Race in Outbox Recovery / Reconciliation Scheduler** — `apps/worker/src/main.ts`, `apps/worker/src/channels-sync.ts`, `0019_final_remediation/migration.sql` (added `FOR UPDATE SKIP LOCKED` atomic claim, `singletonKey` on `boss.send`, and partial unique index `uq_channel_sync_jobs_active_reconcile`).
12. **[Fixed] Non-Atomic Sync Cursor Persistence & Lease Expiry During Slow Adapter Calls** — `packages/database/src/channel-sync-engine.ts` (persists `ordersCursor`/`catalogueCursor`/`syncCursor` per-page inside the page transaction, renews lease before/after adapter calls, and raises stale threshold to `5 minutes`).
13. **[Fixed] `SAVEPOINT` Exception Handling Can Leave Postgres Tx Aborted (`25P02`)** — `packages/database/src/channel-sync-engine.ts` (isolated `SAVEPOINT sp_ch_res` strictly around `reserveOrderItemInTx`, always `ROLLBACK TO SAVEPOINT` + `RELEASE SAVEPOINT` before `channelOrderException.upsert`, and removed outer `DomainError` swallow).
14. **[Fixed] `ShopifyAdapter` False `supportsOAuthTokenRefresh: true` & `InventoryItem` GID Fallback Bug** — `packages/channel-adapters/src/adapters/shopify.adapter.ts` (set `supportsOAuthTokenRefresh: false`, removed `externalVariantId` fallback in `updateInventory`; verified by `remediation-integrity.test.ts`).
15. **[Fixed] Missing Zod Validation in WooCommerce/CustomWeb & Uncaught Throw in `MeeshoAdapter.normalizeMeeshoOrderRow`** — `woocommerce.adapter.ts`, `custom-web.adapter.ts`, `meesho.adapter.ts` (added `normalizedOrderSchema` validation in WooCommerce/CustomWeb and `try/catch` returning `{ valid: false, error }` in Meesho; verified by `remediation-integrity.test.ts`).
16. **[Fixed] Tailwind v4 `dark:` Variant Broken With Manual Theme Toggle** — `apps/web/src/app/globals.css` (added `@custom-variant dark (&:where(.dark, .dark *));`; verified light & dark Playwright tests 38/38).
17. **[Fixed] Nonfunctional First-Owner Onboarding Form** — `apps/web/src/app/(auth)/onboarding/page.tsx` (implemented multi-step Supabase sign-in + TOTP MFA `aal2` enrollment/verification + `POST /auth/onboarding` + `POST /auth/session`).
18. **[Fixed] Missing Accessible Labels on `<input>` Controls Across Dashboard Pages** — `purchasing/page.tsx`, `finance/page.tsx`, `pos/page.tsx` (added `aria-label` to all standalone inputs/textareas; verified by axe-core WCAG 2.2 AA tests).
19. **[Fixed] Mobile Header Hides Org Switcher (`hidden sm:flex`) & Sidebar/Drawer Not Scrollable** — `apps/web/src/components/layout/app-shell.tsx` (added `overflow-y-auto` to desktop sidebar and mobile drawer, and rendered mobile org switcher + MFA badge inside the mobile drawer).
20. **[Fixed] Production `worker` Missing `sidomni_storage` Volume & `web` Missing Healthcheck** — `infrastructure/docker-compose.prod.yml` (mounted `sidomni_storage` + `PRIVATE_STORAGE_DIR` on `worker`, added healthchecks to `web` & `worker`, and `caddy` `depends_on.web.condition: service_healthy`).

---

## 5. Medium Findings

1. **[Fixed] `NaN` `heightMm` Crash in `renderBarcodeSvg`** — `catalogue.controller.ts`, `catalogue.service.ts` (rejects non-finite `heightMm` with 400 and guards `Number.isFinite` in service).
2. **[Fixed] Orphaned Image Files & Unvalidated `parentId`/`categoryId`/`brandId` in `CatalogueService`** — `catalogue.service.ts` (validates `parentId`/`categoryId`/`brandId` in org via `assertCategoryAndBrandInTx`, unlinks `fullPath` in `try/catch` on DB failure).
3. **[Fixed] `MAX_EXPORT_BYTES` Not Enforced on XLSX Streaming Exports** — `imports.service.ts` (enforces `approxBytes > MAX_EXPORT_BYTES` for `wsWriter` rows).
4. **[Fixed] Non-Cryptographic `Math.random()` in `createReplacementOrder`** — `orders.service.ts` (replaced with `randomInt(100, 1000)` from `node:crypto`).
5. **[Fixed] Formula Injection `-` Missed in `previewImport` & Unchecked in `bulkImportOrders`** — `imports.service.ts`, `orders.service.ts` (rejects `/^[=+\-@\t\r]/` in both).
6. **[Fixed / Accepted Risk] Duplicate Partial Unique Index (`order_returns`) & `CycleCountLine` Schema Drift** — `0019_final_remediation/migration.sql` drops duplicate `order_returns_org_refund_ref_uidx` (**Fixed**); `CycleCountLine` `COALESCE` index in `0013` vs Prisma `@@unique` is **Accepted Risk** (Prisma schema limitation; `wms.service.ts` uses raw/explicit queries).
7. **[Fixed] Missing Worker Recovery / Queue Indexes** — `0019_final_remediation/migration.sql` adds `idx_import_jobs_outbox_recovery`, `idx_channel_sync_jobs_recovery`, and `idx_order_returns_org_order`.
8. **[Fixed] Missing `SET search_path` on `prevent_issued_invoice_mutation` & `lookup_channel_account_org`** — `0019_final_remediation/migration.sql` sets `search_path = pg_catalog, public` on both functions.
9. **[Fixed] Unseeded RBAC Permissions (`pos:manage`, `purchasing:*`) in SQL Migrations** — `0019_final_remediation/migration.sql` idempotently seeds `pos:manage`, `purchasing:read`, `purchasing:write`, `purchasing:approve` and `role_permissions`.
10. **[Fixed] Worker `activeJobs` Hardcoded to `0` & Shutdown Guard** — `apps/worker/src/main.ts` tracks `activeJobs` in `try/finally` and guards timers + `shutdown()` with `shuttingDown`.
11. **[Fixed / Accepted Risk] Adapter 401/403 Single-Retry, Amazon N+1/`productType`, Flipkart `nextPageUrl` Origin Path** — Added 401/403 single-retry with refreshed token in `amazon.adapter.ts` and `flipkart.adapter.ts` (**Fixed**), and `allowedHosts: FLIPKART_API_HOSTS` blocks untrusted `nextPageUrl` origins (**Fixed**); Amazon per-SKU `PATCH` & default `'PRODUCT'` `productType` is **Accepted Risk** for v1.0 (Amazon Listings API requires per-SKU calls).
12. **[Fixed] Meesho `unitPricePaise > listedPaise` Financial Inconsistency** — `meesho.adapter.ts` (`listedPaise = Math.max(rawListedPaise, unitPricePaise)`; verified by `remediation-integrity.test.ts`).
13. **[Fixed] Frontend Duplication, Outdated Copy, Contrast & CI Gap:**
    - Replaced duplicated CSRF/fetch in `app-shell.tsx` with `apiFetch` (**Fixed**).
    - Updated `formatInrFromPaise` in `api-client.ts` and `analytics/page.tsx` to use `en-IN` formatting (**Fixed**).
    - Updated outdated `"Phase 01"` / `"Phases 02–07"` / `"Pending Validation"` copy in `settings/page.tsx` and `app-shell.tsx` (**Fixed**).
    - Replaced hardcoded hex colors in `states.tsx` and `app-shell.tsx` with CSS tokens (`--color-error-bg`, `--color-error-text`, `--color-accent-soft`) (**Fixed**).
    - Updated `analytics/page.tsx` mobile inputs to `min-h-[44px] sm:min-h-[38px]` (**Fixed**).
    - Added `e2e-accessibility` Playwright + axe-core job to `.github/workflows/ci.yml` (**Fixed**).

---

## 6. Low Findings

1. **[Fixed]** `auth_rate_limits` `DELETE` throttled probabilistically (~2% of logins) & `switchOrg` cookie `maxAge` respects `PRIVILEGED_SESSION_MAX_HOURS` (`auth.controller.ts`).
2. **[Fixed]** `CsrfMiddleware` fails closed when `CSRF_SECRET` is unset (`csrf.middleware.ts`).
3. **[Fixed / Accepted Risk]** Removed unused `matchesOmsPayloadHash` (`orders-helpers.ts`) & `reserveBundleComponentsForLocation` (`inventory.service.ts`), and centralized `parseBody`/`parseOptionalUuid`/`parseOptionalEnum` in `apps/api/src/common/validation.ts` (**Fixed**); service-local `mapDomainError`/`lockOrCreateBalance`/`serializeBigInts` helpers retained as **Accepted Risk** to avoid cross-module churn.
4. **[Fixed]** Removed unused `executeTenantSafeJob` (`apps/worker/src/job-runner.ts`), removed duplicate `purchasing:read`/`write` entries (`packages/shared/src/rbac.ts`), and fixed `validateSafeChannelUrl` suffix dot-boundary check (`packages/channel-adapters/src/security.ts`).
5. **[Fixed]** Removed unused direct `@supabase/supabase-js` dependency (`apps/web/package.json`), moved `DashboardLayout` `redirect()` outside `try/catch` (`layout.tsx`), and added `EmptyState` to `analytics/page.tsx` fast-moving SKUs table.
6. **[Accepted Risk]** Retained historical phase-gate verification scripts in `scripts/` for regression coverage; `infrastructure/Dockerfile` monorepo copy retained as **Accepted Risk** (multi-stage `builder` -> `runner` with `NODE_ENV=production`).

---

## 7. Audit Manifest

- **Commit SHA:** `7044ed501a2b94ae543470d1fc08e2dd0c5c921d` (plus uncommitted local hardening/deployment updates)
- **Files Reviewed:**
  - `apps/api/src/**`, `apps/api/package.json`
  - `apps/worker/src/**`, `apps/worker/package.json`
  - `apps/web/src/**`, `apps/web/package.json`
  - `packages/database/prisma/schema.prisma`, `packages/database/prisma/migrations/0001..0018`, `packages/database/src/**`, `packages/database/package.json`
  - `packages/channel-adapters/src/**`, `packages/channel-adapters/package.json`
  - `packages/shared/src/**`, `packages/shared/package.json`, `packages/config/**`
  - `.github/workflows/ci.yml`, `infrastructure/**`, `scripts/**`, `tests/e2e/**`, `docs/**`, root configs
- **Exclusions (Never Packaged / Never Exposed):** `.env`, `.env.local`, `node_modules/`, `.next/`, `dist/`, `.turbo/`, `coverage/`, `.storage/`, `*.log`, `*.tsbuildinfo`, `*.zip`, `.git/`
- **Observed Post-Remediation Test & Verification Results (2026-12-17):**
  - `pnpm ci:validate`: **PASSED** (7 jobs validated, including `e2e-accessibility`)
  - `pnpm lint`: **PASSED** (9/9 tasks, 0 errors, 2 pre-existing `no-console` warnings)
  - `pnpm typecheck`: **PASSED** (9/9 tasks, 0 errors)
  - `pnpm test`: **PASSED** (**75/75** unit tests across 7 packages, including 6 new tests in `remediation-integrity.test.ts`)
  - `pnpm build`: **PASSED** (6/6 built packages, 32 Next.js routes)
  - `pnpm security:audit`: **PASSED** (0 vulnerabilities)
  - `pnpm db:rls:verify`: **PASSED** (`sidomni_app`, `rolbypassrls=false`, `fail-closed=true`, `auth_rate_limits=locked`)
  - `pnpm --filter @sidomni/database db:migrate`: **PASSED** (19 migrations, including `0019_final_remediation`)
  - `renderSanitizedHtmlToPdf` (`playwright-core`): **PASSED** (`PDF_BYTES=15248`)
  - `node scripts/verify-phase05-marketplaces.mjs`: **PASSED** (7/7 scenarios, mock harness)
  - `node scripts/verify-phase06_1.mjs`: **PASSED** (20/20 scenarios)
  - `node scripts/verify-phase08-pregate.mjs`: **PASSED** (13/13 checks)
  - `node scripts/verify-backup-restore-drill.mjs`: **PASSED** (`DRILL_PASSED`, 10 tables, 9 RLS tables)
  - `node scripts/check-secrets.mjs`: **PASSED** on tracked files (flagged only gitignored `.env.local`)
  - `pnpm test:e2e`: **PASSED** (**38/38** Playwright + axe-core WCAG 2.2 AA tests across `shell-and-a11y` and `phase02`–`phase07` authenticated flows)
- **Externally Blocked Items:**
  - Live Amazon SP-API, Flipkart Seller API, and optional Shopify/WooCommerce/Custom Web sync (no live seller credentials; Shopify/WooCommerce remain optional and disconnected)
  - Local Docker container build/startup (Docker Engine not installed on Windows host)
  - DigitalOcean Bangalore staging/production provisioning & physical PITR restore drill (awaiting final user approval)
