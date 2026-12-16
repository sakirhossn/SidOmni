# SidOmni — Phase 03 Security Report

**Date:** 2026-12-15  
**Baseline:** OWASP ASVS Level 2  
**Scope:** Phase 03 Unified Order Management System (OMS) & Step 1 Hardening Prerequisites

---

## 1. Security Controls Implemented & Verified

1. **Tenant Isolation & Least-Privilege PostgreSQL (`sidomni_app`):**
   - All 13 Phase 03 tables (`customers`, `customer_addresses`, `sales_channel_sources`, `orders`, `order_items`, `order_reservations`, `shipments`, `shipment_items`, `order_returns`, `order_return_items`, `invoice_sequences`, `invoices`, `order_events`) enforce `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` using `SET LOCAL app.current_org_id`.
   - Composite foreign keys `(organization_id, <fk>)` prevent cross-tenant references at the schema level.
   - `order_events` is strictly append-only (`REVOKE UPDATE, DELETE ON order_events FROM sidomni_app`).
2. **Server-Side RBAC & Step-Up MFA:**
   - Order reads require `order:read`; order/customer mutations require `order:manage`; shipment dispatch allows `order:manage` or `warehouse:operate`; return receipt and refund recording require `refund:approve` + `@RequireRecentAuth()` (`aal2` with `stepUpVerifiedAt <= 10 min`).
3. **Warehouse-Level Authorization & IDOR Prevention:**
   - `allocateOrder`, `createAndDispatchShipment`, `markShipmentDelivered`, `cancelOrder`, `createReturn`, `approveAndReceiveReturn`, and `getOrder` validate `assertAuthorizedLocation` against the caller's explicit `LocationAccessScope` (`ALL_LOCATIONS`, `ASSIGNED_LOCATIONS`, `NO_LOCATIONS`).
4. **Concurrency, Overselling & Duplicate Prevention:**
   - All inventory mutations pass exclusively through `executeStockMutationInTx` (`SELECT ... FOR UPDATE` + `CHECK (physical_qty - reserved_qty - damaged_qty >= 0)`).
   - Partial unique indexes prevent duplicate channel external orders (`orders_external_unique_idx`) and duplicate active invoices (`invoices_active_order_unique_idx`).
   - `invoice_sequences` uses `SELECT ... FOR UPDATE` for concurrency-safe sequential invoice numbering.
5. **Financial Precision & Document/XSS/SSRF Safety:**
   - All monetary and GST calculations use exact `BigInt` paise with `ROUND_HALF_UP` (zero floating-point arithmetic).
   - `renderInvoiceHtml` escapes all dynamic values via `escapeHtml` and enforces `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />` to block external/internal resource loading.

---

## 2. Scanner & Provider Status

- `pnpm audit --audit-level=high`: **0 High / 0 Critical** (`1 low | 4 moderate`).
- **Unexecuted Local Scanners:** `gitleaks`, `semgrep`, `trivy`, and `osv-scanner` are not installed in this Windows environment (configured in `.github/workflows/ci.yml`).
- **Synthetic E2E Auth Separation:** Playwright E2E tests used an isolated ephemeral `HS256` test secret (`SUPABASE_USE_LEGACY_HS256=true` in test-only process env), separate from production Supabase JWT signing keys.
