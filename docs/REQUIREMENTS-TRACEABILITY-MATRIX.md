# SidOmni — Requirements Traceability Matrix (Phase 10.5.3)

**Last Updated:** 2026-12-19  
**Classification Legend:** `Verified and passed` | `Externally gated` | `Not verified` | `Failed and requiring correction` | `Optional future enhancement`

| Req ID | Module / Requirement | Implementation | Verification Evidence | Classification |
|---|---|---|---|---|
| REQ-01 | Executive Command Centre (`/overview`), URL drill-downs, clickable charts, no fabricated trends | `overview/page.tsx`, `charts.tsx`, `kpi-card.tsx`, `url-filters.ts` | `url-filters.test.ts`, `pnpm build`, live Playwright | **Verified and passed** |
| REQ-02 | OMS (Orders, allocation, shipments, invoices, idempotency) | `orders.service.ts`, `orders.controller.ts`, `orders/*` | `phase03-oms.spec.ts`, `oms-core.test.ts` | **Verified and passed** |
| REQ-03 | Returns & RTO management, GST credit notes | `orders.service.ts`, `orders/returns/page.tsx` | `phase07-returns-finance-gst.test.ts`, `phase07-authenticated.spec.ts` | **Verified and passed** |
| REQ-04 | Customers directory & walk-in handling | `orders.controller.ts`, `orders/customers/page.tsx`, `pos-contracts.ts` | `pos-contracts.test.ts`, `phase03-oms.spec.ts` | **Verified and passed** |
| REQ-05 | Retail POS (billing, GST, split payments, mandatory UPI/Card ref, idempotency, receipts) | `pos-payment.ts`, `pos.controller.ts`, `pos.service.ts`, `pos/page.tsx` | `shared.test.ts` (17/17), `phase06-wms-purchasing-pos.test.ts` (8/8), `phase06-authenticated.spec.ts` | **Verified and passed** |
| REQ-06 | Catalogue & Product Variants (brands, categories, barcodes, bundles, private images) | `catalogue.service.ts`, `catalogue/*`, `product-card.tsx` | `phase02-authenticated.spec.ts` | **Verified and passed** |
| REQ-07 | Inventory & Stock Movements (append-only ledger, transfers, adjustments, weighted avg) | `inventory.service.ts`, `inventory/*` | `remediation-integrity.test.ts`, `phase02-authenticated.spec.ts` | **Verified and passed** |
| REQ-08 | Warehouses & WMS (pick lists, packing, damaged stock, cycle counts) | `wms.service.ts`, `wms/page.tsx`, `locations/page.tsx` | `phase06-wms-purchasing-pos.test.ts`, `phase06-authenticated.spec.ts` | **Verified and passed** |
| REQ-09 | Purchasing & Suppliers (POs, GRNs, QC, supplier invoices & payments) | `purchasing.service.ts`, `purchasing/page.tsx` | `phase06-wms-purchasing-pos.test.ts`, `phase06-authenticated.spec.ts` | **Verified and passed** |
| REQ-10 | Marketplace Integrations (Amazon SP-API & Flipkart Seller API lifecycle & preflight) | `channels.service.ts`, `channels.controller.ts`, `channels/page.tsx` | `phase10-3-defects.test.ts`, `channels-shortage-retry.test.ts`, `phase04-channels.spec.ts`; live sync gated on seller credentials | **Externally gated** *(Internal lifecycle Verified and passed)* |
| REQ-11 | Meesho File-Based Workflows (CSV/XLSX templates, preview, validation, duplicate block, imports) | `channels.service.ts`, `channels/page.tsx` | `phase10-5-meesho-xlsx.test.ts`, `phase10-3-defects.test.ts`; live Supplier Panel files unverified | **Verified and passed** *(Real portal export format Externally gated)* |
| REQ-12 | Import & Export (CSV/XLSX bounds, formula neutralization) | `imports.service.ts`, `imports/page.tsx` | `phase02-authenticated.spec.ts`, `security.test.ts` | **Verified and passed** |
| REQ-13 | Finance, GST & Platform-Specific Settlement Templates (Amazon/Flipkart/Meesho CSV & XLSX, HMAC previewToken) | `finance.service.ts`, `finance.controller.ts`, `finance/page.tsx` | `settlement-preview.test.ts` (2/2), `phase07-authenticated.spec.ts` | **Verified and passed** |
| REQ-14 | Analytics (net sales, gross profit, historical COGS, return/RTO rates) | `finance.service.ts`, `analytics/page.tsx` | `phase07-returns-finance-gst.test.ts`, `phase07-authenticated.spec.ts` | **Verified and passed** |
| REQ-15 | Organization Settings (inline & server validation, read-only invariants) | `settings.controller.ts`, `settings.service.ts`, `settings/page.tsx` | `settings.test.ts` (2/2) | **Verified and passed** |
| REQ-16 | User Administration, RBAC, MFA, Session Lifecycle & Audit Logs | `auth.controller.ts`, `admin.controller.ts`, `jwt-verifier.service.ts`, `auth.guard.ts`, `rbac.guard.ts` | `session-lifecycle.test.ts` (13/13), `jwt-verifier.test.ts` (3/3), `auth-security.spec.ts` (7/7), `pnpm db:rls:verify` | **Verified and passed** |
| REQ-17 | Staging DB PITR & Private Storage Physical Restore Drills | `docs/STAGING-DEPLOYMENT-GUIDE.md`, `docs/BACKUP-RECOVERY.md` | Local logical drill passed (`verify-backup-restore-drill.mjs`); staging infra not provisioned | **Externally gated** |
