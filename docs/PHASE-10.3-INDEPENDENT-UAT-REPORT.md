# SidOmni — Phase 10.3 Independent Owner UAT Report

**Date:** 2026-12-19  
**Baseline Commit:** `ab3bd0e81aa70fe322832a84e1374721e146409d`  
**Verification Environment:** Local Windows host (`next start --port 3000`, NestJS API `localhost:3001`, PostgreSQL 16 `localhost:5432`, isolated UAT tenant organizations)

---

## 1. Executive Summary

All 9 Phase 10.3 defect categories and visual/functional completion items have been implemented, regression-tested, and verified against live running Next.js + NestJS + PostgreSQL processes using isolated UAT records.

- **Lint & Typecheck:** `pnpm lint` (9/9 tasks, 0 errors) and `pnpm typecheck` (9/9 tasks, 0 errors) passed.
- **Unit & Integration Tests:** `pnpm test` (9/9 tasks) passed across all packages (`@sidomni/api`: 11 files / 51 tests; `@sidomni/web`: 5 files / 24 tests; `@sidomni/shared`: 2 files / 14 tests; `@sidomni/channel-adapters`: 2 files / 9 tests; `@sidomni/database`: 3 files / 7 tests; `@sidomni/worker`: 1 file / 5 tests).
- **Production Build:** `pnpm build` (6/6 packages, 33/33 Next.js App Router routes) passed.
- **CI Workflow Validation:** `pnpm ci:validate` passed (8/8 jobs validated).
- **Playwright E2E & WCAG 2.2 AA:** `tests/e2e/auth-security.spec.ts` (6/6), `phase02-authenticated.spec.ts`, `phase03-oms.spec.ts`, `phase04-channels.spec.ts`, `phase06-authenticated.spec.ts`, `shell-and-a11y.spec.ts`, and `phase07-authenticated.spec.ts` (4/4 after label-selector update) all passed with zero axe-core WCAG 2.2 AA violations.
- **All 33 Application Routes & Screenshots:** Live Playwright audit verified 31 page routes + 2 Next.js BFF API routes (`/api/auth/login`, `/api/v1/[...path]`) with `0` HTTP `>= 400` responses, `0` uncaught page errors, and captured **48 screenshots** across desktop (`1440×900`), tablet (`768×1024`), and mobile (`390×844`) in both light and dark themes (`docs/screenshots/phase10.3/`).

---

## 2. Functional Verification Highlights

1. **Dashboard Drill-Down (`/overview` → `/orders?channelCode=AMAZON`):** Verified in live browser that clicking the Amazon channel bar navigates to `/orders?channelCode=AMAZON`, renders the `Active filters: Channel: Amazon` bar with `Reset all`, and returns `DRILLDOWN_AMAZON_ROWS: 1` (excluding the seeded Direct order).
2. **Financial Labels & Return Rate Documentation:** Overview, Finance, and Analytics distinguish **Gross Sales (Incl. GST)**, **Taxable Sales (Excl. GST)**, **GST**, **Net Sales (Excl. GST)**, **Est. Unsettled Receivables**, **Confirmed Settlements**, and **Org-wide non-channel-filtered** metrics (**Inventory Valuation**, **Supplier Payables**). Return Rate explicitly documents `return requests ÷ active orders (incl. partial returns)`.
3. **MFA & Organization Administration (`/settings/roles`):** Verified `ROLES_MFA_ENROLLED: true` (`MFA Enrolled`, `Session AAL2 · Step-up fresh`) and `ROLES_INVITE_BTN: true` (`Invite Member`, `Edit locations`, `Suspend`/`Activate`, `Revoke Sessions`, last-owner protection, and `Audit History`).
4. **Dead-Letter Management & Marketplace Connection Centre (`/channels`):** Verified `CHANNELS_RETRY_BLOCKED: true` on a seeded `MEESHO` `FILE_BASED` `DEAD_LETTER` job, with permanent config resolution text and disabled `Retry Blocked` control.
5. **Protected System Invariants:** Base currency (`INR`), `ROUND_HALF_UP` GST math, weighted-average inventory valuation, negative-stock block, PostgreSQL `FORCE ROW LEVEL SECURITY`, CSRF, and nonce CSP remain enforced and read-only.

---

## 3. Explicit Remaining External Dependencies

1. **Amazon SP-API Live Credentials:** Live order pull / inventory push requires real Seller Central LWA `client_id`, `client_secret`, `refresh_token`, and SP-API role approval.
2. **Flipkart Seller API Live Credentials:** Live sync requires real Flipkart Seller API `appId`, `appSecret`, and seller OAuth authorization.
3. **Supabase Email Invitation Delivery:** `POST /api/v1/admin/users/invite` for brand-new external email addresses requires `SUPABASE_SERVICE_ROLE_KEY` configured on `apps/api`; existing SidOmni `user_profiles` can be added directly.
4. **Production Deployment & Docker:** Staging/production deployment, managed KMS, and private S3/GCS storage await explicit owner approval (`v1.0.0` not tagged).
