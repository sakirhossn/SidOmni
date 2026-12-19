# SidOmni — Requirements Traceability Matrix (Phase 10.3)

**Last Updated:** 2026-12-19  
**Baseline Commit:** `ab3bd0e81aa70fe322832a84e1374721e146409d`

| Req ID | Requirement | Implementation | Verification | Status |
|---|---|---|---|---|
| REQ-01 | Brand & Graphite/Neo Mint preservation, collapsible grouped sidebar, `<Drawer />` | `tokens.css`, `SidOmniLogo`, `AppShell`, `drawer.tsx` | Visual & E2E inspection (48 Phase 10.3 screenshots) | Passed |
| REQ-02 | Editable Organization Settings (`org:settings:update`), inline & server validation | `0020_phase10_2_org_settings`, `SettingsController`, `SettingsService`, `/settings` | `settings.test.ts` (2/2), `pnpm lint`, `pnpm typecheck`, `pnpm build` | Corrected & Verified |
| REQ-03 | Executive Command Centre (`/overview`) with URL-driven drill-down & financial label clarity | `url-filters.ts`, `ActiveFilterBar`, `overview/page.tsx`, `orders/page.tsx`, `finance.service.ts` | `url-filters.test.ts` (4/4), live Playwright `DRILLDOWN_AMAZON_ROWS: 1` | Corrected & Verified |
| REQ-04 | POS runtime stability, stock status badges, oversell block & two-panel retail checkout | `pos-contracts.ts`, `pos/page.tsx` | `pos-contracts.test.ts` (6/6), `phase06-authenticated.spec.ts` | Corrected & Verified |
| REQ-05 | Reservation expiry & unreserved dispatch guard | `oms-core.ts`, `worker/main.ts`, `orders.service.ts` | `oms-core.test.ts` (4/4), `phase03-oms.spec.ts` | Passed |
| REQ-06 | WMS picking queue, URL-scoped location/tab state & movement delta accuracy | `wms.service.ts`, `wms/page.tsx`, `/inventory/movements` | `phase06-authenticated.spec.ts`, `pnpm build` | Corrected & Verified |
| REQ-07 | Settlement CSV/XLSX upload, HMAC `previewToken`, persistent labels & preview table | `finance.controller.ts`, `finance.service.ts`, `finance/page.tsx` | `settlement-preview.test.ts`, `phase07-authenticated.spec.ts` (4/4) | Corrected & Verified |
| REQ-08 | Amazon SP-API & Flipkart Seller API Connection Centre, `PATCH /accounts/:id`, preflight & dead-letter blocking | `channels.controller.ts`, `channels.service.ts`, `channels/page.tsx` | `phase10-3-defects.test.ts` (2/2), `CHANNELS_RETRY_BLOCKED: true`; live sync externally blocked on credentials | Corrected & Verified (Live Sync Externally Blocked) |
| REQ-09 | Meesho `FILE_BASED` CSV/XLSX workflow & blocking unsupported API sync/retry | `channels/page.tsx`, `channels.service.ts` (`evaluateSyncPreflight`) | `phase10-3-defects.test.ts`, live Playwright `CHANNELS_RETRY_BLOCKED: true` | Corrected & Verified |
| REQ-10 | Same-origin BFF, reverse-proxy/tunnel headers, & import/export downloads | `/api/v1/[...path]`, `/api/auth/login`, `/imports` | `auth-security.spec.ts` (6/6), `pnpm build` | Passed |
| REQ-11 | Auth error classification, dev/prod CSP isolation, & accurate MFA enrollment / AAL2 / step-up status | `/login`, `csp.ts`, `AuthController`, `AdminController`, `settings/roles/page.tsx` | `auth-security.test.ts` (9/9), `phase10-3-defects.test.ts` (`ROLES_MFA_ENROLLED: true`) | Corrected & Verified |
| REQ-12 | Organization administration (invitations, location assignment, suspend/activate, last-owner protection, audit history) | `AdminController`, `settings/roles/page.tsx` | `session-lifecycle.test.ts` (11/11), `phase10-3-defects.test.ts`, `ROLES_INVITE_BTN: true` | Corrected & Verified |
| REQ-13 | PostgreSQL RLS, RBAC, MFA & security gates across all 33 routes | `0001`–`0020`, `verify-rls.ts`, CI scanners | `pnpm ci:validate` (8/8), 31 page routes + 2 BFF routes `NON_OK: []`, `PAGE_ERRORS: 0` | Passed |
