# SidOmni — Phase 10.2.1 Independent Verification Report

**Date:** 2026-12-18  
**Baseline Commit:** `65b385fe3675359e75acaa2dd1f87ecded1d1a9f`  
**Environment:** Isolated Local UAT (`sidomni_dev`, Organization `BharatCraft Retail Pvt Ltd`)

---

## 1. Baseline CI Run `50283314024` Verification

Inspected GitHub Actions run `50283314024` (`65b385f`) via GitHub API:
- **7/8 jobs passed:** `Lint, Typecheck, Unit Tests & Audit`, `Secret Scan (Gitleaks)`, `SAST Scan (Semgrep)`, `Filesystem Vulnerability & Misconfig Scan (Trivy)`, `PostgreSQL Migrations & FORCE RLS Verification`, `OSV Vulnerability Scan / osv-scan`, `Production Container Build & Smoke Test`.
- **1/8 job failed:** `Playwright E2E & Accessibility (WCAG 2.2 AA)` — **Root Cause:** `tests/e2e/phase07-authenticated.spec.ts:180` targeted the old `<textarea placeholder="external_order_id...">` which had been replaced in Phase 10.2 by `#settlement-file-input` CSV/XLSX upload. **Fixed** in `tests/e2e/phase07-authenticated.spec.ts` to upload a CSV via `setInputFiles`.

---

## 2. Settings End-to-End Wiring Verification

Verified and closed gaps where `organization_settings` fields were stored but not yet consumed:
1. **`invoicePrefix`, `legalName`, `gstin`, `pan`, `address`, `receiptFooter`:** Now read inside `OrdersService.generateInvoice` and `PosService.checkout` and passed to `allocateNextInvoiceNumberInTx` + `sellerSnapshotJson`.
2. **`reservationExpiryHours`:** Now read in `OrdersService.allocateOrder` and passed to `reserveOrderItemInTx` (`oms-core.ts`) for `OrderReservation.expiresAt`.
3. **`lowStockThresholdDefault` & `notifyLowStock`:** Now computed in `FinanceService.getAnalytics` (`lowStockCount`) and respected by `AppShell` Notification Centre.
4. **`defaultLocationId`, `posAutoPrintReceipt`, `receiptFooter`:** Now loaded in `/pos` (`pos/page.tsx`) to pre-select default location and render receipt footer / auto-print hint.

---

## 3. Server-Side Settlement Preview Enforcement

- Added HMAC-SHA256 `previewToken` generation in `FinanceService.previewSettlement`, bound to `(organizationId, platform, channelAccountId, locationId, settlementRef, settlementDate, actualPaidPaise, fileHash)`.
- Enforced `previewToken` presence in `FinanceController.importSettlement` (`POST /api/v1/finance/settlements/import`) and cryptographic verification in `FinanceService.importSettlement` (`timingSafeEqual`).
- Verified via `apps/api/src/modules/__tests__/settlement-preview.test.ts` that altered amounts, altered files, or missing preview tokens are rejected with `400 Bad Request`.

---

## 4. Organization Administration Completion (`/settings/roles`)

- Added `GET /api/v1/admin/users` (`@RequirePermissions('user:read')`) in `AdminController` returning organization memberships, MFA enrollment status, and `user_location_access` scopes.
- Upgraded `/settings/roles` from a static read-only matrix to a 3-tab administration center: **Organization Members & Role Assignment**, **Role & MFA Matrix**, and **Audit History** (`GET /api/v1/admin/audit-logs`).
