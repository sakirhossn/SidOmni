# SidOmni — Project Status & Acceptance Criteria

**Last Updated:** 2026-12-19  
**Current Phase:** Phase 10.5 Premium Enterprise UI/UX Transformation, Final Functional Corrections & Release Acceptance **VERIFIED LOCALLY** *(Awaiting Explicit User Approval to Tag `v1.0.0` & Deploy to Production)*  
**Security Controls Status:** `SEC-01` through `SEC-09` `VERIFIED` (20 SQL migrations; `pnpm lint` 9/9 0 errors; `pnpm typecheck` 9/9 0 errors; `pnpm test` 9/9 packages passed; `pnpm build` 6/6 packages / 33/33 Next.js routes; `pnpm ci:validate` 8/8 jobs; `pnpm test:e2e` 44/44 Playwright E2E + axe-core WCAG 2.2 AA passed; `pnpm db:rls:verify` passed; 120 before + 120 after Phase 10.5 screenshots captured).

---

## 1. Phase 10.3 Resolution Summary

- [x] **URL-Driven Drill-Down & Filtering:** Shared URL filter contract (`apps/web/src/lib/url-filters.ts`, `ActiveFilterBar`) wired across Overview, Orders, Finance, Analytics, Inventory, Purchasing, and WMS; `OrdersController`/`OrdersService` extended with `from`, `to`, and `locationId` filters; verified Amazon drill-down returns matching Amazon order(s).
- [x] **Financial Label & Return-Rate Clarity:** `FinanceService.getOverview` returns `taxableSalesPaise` and `gstTaxPaise`; Overview, Finance, and Analytics distinguish Incl. GST vs Excl. GST, estimated vs confirmed settlements, org-wide non-channel-filtered metrics, and return-rate formula.
- [x] **MFA Status & Complete Organization Administration:** `AuthController` syncs `userProfile.mfaEnrolled = true` on `aal2`; `AdminController` exposes `mfaEnrolled`, `sessionAssuranceLevel`, `stepUpFresh`, `invitationStatus`, `POST /admin/users/invite`, `PATCH /admin/users/:id/locations`, `PATCH /admin/users/:id/status`, and `POST /admin/users/:id/revoke-sessions` with last-owner `FOR UPDATE` protection and audit logging; `settings/roles/page.tsx` provides complete UI workflows.
- [x] **Settings Inline & Server Validation:** Immediate inline validation in `settings/page.tsx` and matching server-side `contactPhone` and GST `stateCode` validation in `SettingsController`.
- [x] **Marketplace Connection Centre & Dead-Letter Preflight:** Shared `evaluateSyncPreflight` in `ChannelsService` blocks unsupported `FILE_BASED` (Meesho) and unconfigured API sync/retry jobs (`409 Conflict`, `PERMANENT_CONFIG`), `PATCH /channels/accounts/:accountId` enables in-place account editing, and `channels/page.tsx` provides dedicated Connection Centre & Dead-Letter resolution UI.
- [x] **Settlement Protection & Enterprise UI Refinement:** Persistent labels, platform-specific file guidance, and preview line table in `finance/page.tsx` preserving HMAC `previewToken`; collapsible grouped sidebar navigation in `AppShell`, `<Drawer />` primitive, and POS stock badges/filters.
- [x] **Deliverables:** `docs/PHASE-10.3-INDEPENDENT-UAT-REPORT.md`, `docs/PHASE-10.3-DEFECT-RESOLUTION.md`, `docs/REQUIREMENTS-TRACEABILITY-MATRIX.md`, `docs/MARKETPLACE-CAPABILITY-REGISTER.md`, `docs/VISUAL-ACCEPTANCE-REPORT.md`, `docs/USER-ACCEPTANCE-CHECKLIST.md`, and 48 screenshots in `docs/screenshots/phase10.3/`.

---

## 2. Remaining External Dependencies

1. **Amazon SP-API & Flipkart Seller API:** Live sync requires real Seller Central LWA / Flipkart OAuth credentials.
2. **Supabase Email Invitations:** Inviting brand-new external email addresses requires `SUPABASE_SERVICE_ROLE_KEY` on `apps/api`.
3. **Production Deployment:** Managed KMS, private S3/GCS storage, and `v1.0.0` release tag await explicit owner approval.
