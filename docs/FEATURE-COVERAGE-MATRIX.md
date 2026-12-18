# SidOmni — Feature Coverage Matrix (Phase 10.3)

**Status Legend:** `Passed` | `Corrected and Verified` | `Blocked` | `Untested`

| Module | Route | Status | Verification Evidence |
|---|---|---|---|
| 01. Overview | `/overview` | Passed | `pnpm build`, `shell-and-a11y.spec.ts` |
| 02. Orders | `/orders`, `/orders/new`, `/orders/[id]` | Corrected and Verified | BUG-002, BUG-006 fixed; `oms-core.test.ts`, `phase03-oms.spec.ts` |
| 03. Returns & RTO | `/orders/returns` | Passed | `phase07-authenticated.spec.ts`, `phase07-returns-finance-gst.test.ts` |
| 04. Point of Sale | `/pos` | Corrected and Verified | BUG-001 fixed; `pos-contracts.test.ts`, `phase06-authenticated.spec.ts` |
| 05. Customers | `/orders/customers` | Passed | `pnpm build`, `orders.service.ts` |
| 06. Products | `/catalogue`, `/catalogue/new`, `/catalogue/[id]` | Passed | `phase02-authenticated.spec.ts` |
| 07. Categories | `/catalogue/categories` | Passed | `phase02-authenticated.spec.ts` |
| 08. Brands | `/catalogue/brands` | Passed | `phase02-authenticated.spec.ts` |
| 09. Barcode Labels | `/catalogue/barcodes` | Passed | `phase02-authenticated.spec.ts` |
| 10. Inventory | `/inventory` | Passed | `phase02-authenticated.spec.ts`, UAT DB `122` units / `₹69,450.00` |
| 11. Stock Movements | `/inventory/movements` | Corrected and Verified | BUG-010 fixed (`RESERVE`, `RELEASE`, `DAMAGE_RECOVER` filters) |
| 12. Stock Adjustments | `/inventory/adjustments` | Passed | `phase02-authenticated.spec.ts` |
| 13. Stock Transfers | `/inventory/transfers` | Passed | `phase02-authenticated.spec.ts` |
| 14. Locations | `/locations` | Passed | `phase02-authenticated.spec.ts` |
| 15. Warehouse (WMS) | `/wms` | Corrected and Verified | BUG-003, BUG-005 fixed; `phase06-authenticated.spec.ts` |
| 16. Purchasing | `/purchasing` | Passed | `phase06-authenticated.spec.ts` |
| 17. Sales Channels | `/channels` | Corrected and Verified | BUG-007 fixed; `phase04-channels.spec.ts` (live API sync requires owner credentials) |
| 18. Import & Export | `/imports` | Corrected and Verified | BUG-004 fixed (same-origin `/api/v1/imports/...` links) |
| 19. Finance & GST | `/finance` | Corrected and Verified | Indian INR formatting (`en-IN`), HSN math reconciled |
| 20. Analytics | `/analytics` | Corrected and Verified | Clarified Confirmed Pending Settlements vs Est. Unsettled Receivables |
| 21. Settings | `/settings` | Passed | `pnpm build`, `shell-and-a11y.spec.ts` |
| 22. Security & MFA | `/settings/security` | Passed | `auth-security.spec.ts`, `auth-security.test.ts` |
| 23. Roles & Access | `/settings/roles` | Passed | `phase02-rbac-security.test.ts` |
| Auth Screens | `/login`, `/forgot-password`, `/reset-password`, `/onboarding` | Corrected and Verified | BUG-008, BUG-009 fixed; `auth-security.spec.ts`, `auth-security.test.ts` |
