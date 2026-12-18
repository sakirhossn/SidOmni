# SidOmni — Requirements Traceability Matrix (Phase 10.2)

| Req ID | Requirement | Implementation | Verification | Status |
|---|---|---|---|---|
| REQ-01 | Brand & Graphite/Neo Mint preservation | `tokens.css`, `SidOmniLogo` | Visual & E2E inspection | Passed |
| REQ-02 | Editable Organization Settings (`org:settings:update`) | `0020_phase10_2_org_settings`, `SettingsModule`, `/settings` | `settings.test.ts` (2/2), `pnpm build` | Corrected & Verified |
| REQ-03 | Executive Command Centre (`/overview`) | `apps/web/src/app/(dashboard)/overview/page.tsx` | `pnpm build`, after-screenshots | Corrected & Verified |
| REQ-04 | POS runtime stability & two-panel retail checkout | `pos-contracts.ts`, `/pos` | `pos-contracts.test.ts` (6/6) | Corrected & Verified |
| REQ-05 | Reservation expiry & unreserved dispatch guard | `oms-core.ts`, `worker/main.ts`, `orders.service.ts` | `oms-core.test.ts` (4/4), UAT DB reconciled | Corrected & Verified |
| REQ-06 | WMS picking queue & movement delta accuracy | `wms.service.ts`, `/wms`, `/inventory/movements` | `pnpm lint`, `pnpm typecheck`, `pnpm build` | Corrected & Verified |
| REQ-07 | Settlement CSV/XLSX upload & mandatory preview | `finance.controller.ts`, `finance.service.ts`, `/finance` | `phase07-returns-finance-gst.test.ts` | Corrected & Verified |
| REQ-08 | Amazon SP-API & Flipkart Seller API workflows | `channels.service.ts`, `channels-sync.ts`, `/channels` | Unit tests + UI; live sync blocked on external credentials | Externally Blocked (Credentials) |
| REQ-09 | Meesho `FILE_BASED` CSV/XLSX workflow without API key actions | `channels/page.tsx`, `channels-sync.ts` | `pnpm build`, UAT DB `FILE_BASED` | Corrected & Verified |
| REQ-10 | Same-origin BFF & import/export downloads | `/api/v1/[...path]`, `/imports` | `auth-security.spec.ts`, `pnpm build` | Corrected & Verified |
| REQ-11 | Auth error classification & dev/prod CSP isolation | `/login`, `csp.ts`, `middleware.ts` | `auth-security.test.ts` (9/9) | Corrected & Verified |
| REQ-12 | PostgreSQL RLS, RBAC, MFA & security gates | `0001`–`0020`, `verify-rls.ts`, CI scanners | `pnpm db:rls:verify`, `pnpm security:audit`, CI | Passed |
