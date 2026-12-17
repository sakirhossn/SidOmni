# SidOmni — Final Remediation Report

**Date:** 2026-12-17  
**Baseline Commit:** `7044ed501a2b94ae543470d1fc08e2dd0c5c921d`  
**Scope:** Remediation of all confirmed defects from [FULL-CODE-AUDIT.md](./FULL-CODE-AUDIT.md) and independent source-code review, without introducing new business features or creating the `v1.0.0` release tag.

---

## 1. Findings Closure Summary

All **44 findings** in `FULL-CODE-AUDIT.md` (with corrected severity counts: **5 Critical**, **20 High**, **13 Medium**, **6 Low**) have been individually addressed:

- **Critical (5/5 Fixed):**
  1. Return inspection negative/fractional quantity exploit (`orders.controller.ts`, `orders.service.ts`) — **Fixed** (`receiveReturnSchema` + domain integer/non-negative checks).
  2. Amazon/Flipkart SSRF & credential exfiltration via unvalidated endpoint overrides (`security.ts`, `amazon.adapter.ts`, `flipkart.adapter.ts`, `channels.service.ts`) — **Fixed** (`AMAZON_SP_API_HOSTS`, `AMAZON_LWA_HOSTS`, `FLIPKART_API_HOSTS` allowlists).
  3. `pg-boss` retries bypassed in worker handlers (`apps/worker/src/main.ts`, `job-runner.ts`, `channel-sync-engine.ts`) — **Fixed** (removed ignored `new PgBoss` retry options, configured `createQueue` per queue with authoritative `channel_sync_jobs` durable retries + `singletonKey`).
  4. Production Docker `web` missing `NEXT_PUBLIC_*` build args (`infrastructure/docker-compose.prod.yml`) — **Fixed**.
  5. Nested `<table>` inside `<DataTableWrapper>` (`overview/page.tsx`, `finance/page.tsx`) — **Fixed**.

- **High (20/20 Fixed):**
  - Finance settlement mutation endpoints now require `@RequirePermissions('finance:read', 'refund:approve')` while preserving `finance.service.ts` `assertCanReconcile`.
  - Stock transfer dispatch/receive keyed by `item.id`; `reverseMovement` writes `actualCostDelta = newTotalValue - locked.total_value_paise` to `inventory_movements`; non-PO GRNs reject `poItemId`; `PosService.openSession` locks `pos_registers` with `FOR UPDATE`.
  - Path-traversal prefix checks enforce `path.sep` (`catalogue.service.ts`, `imports.service.ts`).
  - `orders-pdf.ts` uses declared runtime dependency `playwright-core` (`1.65.2`) with `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` support.
  - Shared `apps/api/src/common/validation.ts` (`parseBody`, `parseOptionalUuid`, `parseOptionalEnum`) applied across 9 controllers.
  - Forward migration `0019_final_remediation` adds append-only `BEFORE UPDATE OR DELETE` triggers (`audit_logs`, `inventory_movements`, `order_events`), `REVOKE ALL FROM PUBLIC` on `0012`/`0013`/`0015` tables, `uq_channel_sync_jobs_active_reconcile`, and `uq_pos_sessions_open_register`.
  - Worker outbox recovery/reconcile uses `FOR UPDATE SKIP LOCKED` + `singletonKey`; `channel-sync-engine.ts` persists cursors per-page, renews leases around adapter calls (5-minute stale threshold), and isolates `SAVEPOINT sp_ch_res`.
  - `ShopifyAdapter` sets `supportsOAuthTokenRefresh: false` and removes `externalVariantId` GID fallback; `WooCommerceAdapter` and `CustomWebAdapter` enforce `normalizedOrderSchema`; `MeeshoAdapter` handles malformed rows without uncaught throws.
  - Tailwind v4 `@custom-variant dark` added (`globals.css`); `/onboarding` wired to Supabase sign-in + TOTP `aal2` + `POST /auth/onboarding`; accessible `aria-label`s added across `finance`, `pos`, `purchasing`; mobile org switcher & scrollable sidebar/drawer added (`app-shell.tsx`); worker `sidomni_storage` volume and `web`/`worker` healthchecks added (`docker-compose.prod.yml`).

- **Medium (13/13 Addressed: 11 Fixed, 2 Partial/Accepted Risk):**
  - `NaN` `heightMm` guard, `CatalogueService` FK checks & orphan image cleanup, `MAX_EXPORT_BYTES` XLSX enforcement, `crypto.randomInt` replacement order number, formula-injection `-` checks, `0019` duplicate index removal, worker recovery indexes, `SET search_path` on DB functions, RBAC SQL seed sync, worker `activeJobs` & shutdown guard, adapter 401/403 single-retry, Meesho `unitPricePaise > listedPaise` math, frontend `apiFetch`/`formatInrFromPaise`/copy/tokens/mobile touch targets, and CI `e2e-accessibility` job.
  - `CycleCountLine` Prisma `@@unique` vs SQL `COALESCE` index and Amazon per-SKU `PATCH` / `'PRODUCT'` `productType` documented as **Accepted Risk** for v1.0.

- **Low (6/6 Addressed: 4 Fixed, 2 Accepted Risk):**
  - Probabilistic `auth_rate_limits` pruning & privileged `switchOrg` cookie `maxAge`, `CsrfMiddleware` fail-closed secret check, dead helper removal (`matchesOmsPayloadHash`, `reserveBundleComponentsForLocation`, `executeTenantSafeJob`), `rbac.ts` duplicate removal, `validateSafeChannelUrl` dot-boundary fix, `@supabase/supabase-js` removal, `DashboardLayout` `redirect()` outside `try/catch`, and `analytics` `EmptyState`.
  - Historical phase-gate scripts in `scripts/` and multi-stage `Dockerfile` monorepo copy retained as **Accepted Risk**.

---

## 2. Changed Files

- **Database & Migrations:** `packages/database/prisma/migrations/0019_final_remediation/migration.sql`, `packages/database/src/channel-sync-engine.ts`
- **Shared & Channel Adapters:** `packages/shared/src/env.ts`, `packages/shared/src/rbac.ts`, `packages/channel-adapters/src/security.ts`, `packages/channel-adapters/src/adapters/{amazon,flipkart,shopify,woocommerce,custom-web,meesho}.adapter.ts`
- **API (`apps/api`):** `package.json`, `src/main.ts`, `src/common/validation.ts`, `src/security/csrf.middleware.ts`, `src/modules/auth/auth.controller.ts`, `src/modules/catalogue/{catalogue.controller,catalogue.service}.ts`, `src/modules/channels/channels.{controller,service}.ts`, `src/modules/finance/finance.controller.ts`, `src/modules/imports/{imports.controller,imports.service}.ts`, `src/modules/inventory/{inventory.controller,inventory.service}.ts`, `src/modules/orders/{orders.controller,orders.service,orders-helpers,orders-pdf}.ts`, `src/modules/pos/{pos.controller,pos.service}.ts`, `src/modules/purchasing/{purchasing.controller,purchasing.service}.ts`, `src/modules/wms/wms.controller.ts`, `src/modules/__tests__/remediation-integrity.test.ts`
- **Worker (`apps/worker`):** `src/main.ts`, `src/channels-sync.ts`, `src/job-runner.ts`
- **Web (`apps/web`):** `package.json`, `src/app/globals.css`, `src/styles/tokens.css`, `src/lib/api-client.ts`, `src/components/layout/app-shell.tsx`, `src/components/ui/states.tsx`, `src/app/(auth)/onboarding/page.tsx`, `src/app/(dashboard)/{layout,overview/page,finance/page,analytics/page,pos/page,purchasing/page,settings/page}.tsx`
- **Infrastructure, CI, Tests & Docs:** `.env.example`, `.github/workflows/ci.yml`, `infrastructure/{Dockerfile,docker-compose.prod.yml,Caddyfile}`, `tests/e2e/phase02-authenticated.spec.ts`, `scripts/{verify-phase05-marketplaces,verify-phase06_1}.mjs`, `README.md`, `docs/{BACKUP-RECOVERY,DEPLOYMENT,PROJECT-STATUS}.md`, `FULL-CODE-AUDIT.md`, `FINAL-REMEDIATION-REPORT.md`, `pnpm-lock.yaml`

---

## 3. Verified Test & Build Evidence (2026-12-17)

| Check | Result | Scope / Notes |
|---|---|---|
| `pnpm db:migrate` | **PASSED** | 19 migrations applied (including `0019_final_remediation`) |
| `pnpm db:rls:verify` | **PASSED** | `sidomni_app` (`rolsuper=false`, `rolbypassrls=false`, `fail-closed=true`, `auth_rate_limits=locked`) |
| `pnpm lint` | **PASSED** | 9/9 tasks, 0 errors (2 pre-existing `no-console` warnings) |
| `pnpm typecheck` | **PASSED** | 9/9 tasks, 0 errors |
| `pnpm test` | **PASSED** | **75/75** unit tests across 7 packages (including 6 new tests in `remediation-integrity.test.ts`) |
| `pnpm build` | **PASSED** | 6/6 built packages, 32 Next.js routes |
| `pnpm security:audit` | **PASSED** | 0 vulnerabilities |
| `pnpm ci:validate` | **PASSED** | 7/7 CI jobs validated |
| `renderSanitizedHtmlToPdf` | **PASSED** | Generated 15,248-byte `%PDF-` via `playwright-core` |
| `pnpm test:e2e` | **PASSED** | **38/38** Playwright + axe-core WCAG 2.2 AA tests (`shell-and-a11y` 8/8, `phase02` 6/6, `phase03` 9/9, `phase04` 8/8, `phase06` 3/3, `phase07` 4/4) |
| `verify-phase05-marketplaces.mjs` | **PASSED** | 7/7 mock marketplace scenarios |
| `verify-phase06_1.mjs` | **PASSED** | 20/20 targeted regression scenarios |
| `verify-phase08-pregate.mjs` | **PASSED** | 13/13 financial/auth gate checks |
| `verify-backup-restore-drill.mjs` | **PASSED** | `DRILL_PASSED` (10 tables, 9 RLS tables) |
| `check-secrets.mjs` | **PASSED** | 0 tracked files flagged (only gitignored `.env.local`) |

---

## 4. Remaining External Requirements

1. **Docker Container Build & Startup:** Docker Engine is not installed on the local Windows host; `infrastructure/Dockerfile` and `infrastructure/docker-compose.prod.yml` must be built and started on a Docker-enabled staging/production host.
2. **Live Marketplace Credentials:** Live Amazon SP-API and Flipkart Seller API credentials are not provisioned locally. Shopify and WooCommerce remain optional and disconnected until required.
3. **Production Provisioning & Release Tag:** Hosting purchase, DigitalOcean Bangalore deployment, managed KMS/S3 setup, physical PITR restore drill, and creating the official `v1.0.0` release tag await explicit user approval.
