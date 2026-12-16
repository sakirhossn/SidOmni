# SidOmni — Phase 06 Security Report

**Phase:** 06 — Warehouse Management, Purchasing & Point of Sale  
**Date:** 2026-12-15  
**Baseline:** OWASP ASVS Level 2

---

## 1. Security Controls Implemented

1. **Tenant Isolation & Fail-Closed PostgreSQL RLS:**
   - All 15 new Phase 06 tables (`pick_lists`, `pick_list_items`, `cycle_count_sessions`, `cycle_count_lines`, `suppliers`, `supplier_products`, `purchase_orders`, `purchase_order_items`, `goods_receipt_notes`, `goods_receipt_items`, `supplier_invoices`, `supplier_payments`, `pos_registers`, `pos_sessions`, `pos_payments`) enforce `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and `tenant_isolation` policy (`organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid`).
   - Least-privilege `SELECT, INSERT, UPDATE, DELETE` granted to `sidomni_app` (`NOBYPASSRLS`).
   - Verified cross-tenant isolation via `pnpm db:rls:verify` and `scripts/verify-phase06.mjs`.

2. **RBAC & Warehouse Access Restrictions:**
   - Every WMS, Purchasing, and POS endpoint is protected by `@RequirePermissions(...)` and `assertAuthorizedLocation(...)` / `resolveAuthorizedLocationScope(...)`.
   - Cycle count stock reconciliation (`POST /wms/cycle-counts/:id/approve`) and damaged stock mutation (`POST /wms/damaged-stock/mutate`) require `inventory:adjust`.
   - PO approval (`POST /purchasing/purchase-orders/:id/approve`) and supplier payment recording (`POST /purchasing/payments`) require `purchasing:approve`.
   - POS register creation (`POST /pos/registers`), closing another cashier's session, and discounts > 20% require `pos:manage`.

3. **Payment & Financial Integrity (No Card Data Storage):**
   - `PosService.checkout` rejects 13–19 digit PAN-like sequences in `referenceNumber` and never accepts card numbers, CVV, or UPI PINs.
   - All monetary calculations use `BigInt` paise and `computeGstLine` (`ROUND_HALF_UP`).
   - Split payments must sum strictly to `grandTotal`.
   - Single `OPEN` session per POS register is enforced at the database level via partial unique index `pos_sessions_open_register_uidx`.

4. **Idempotency & Concurrency Protection:**
   - `goods_receipt_notes`, `purchase_orders`, and `supplier_payments` enforce unique `(organization_id, idempotency_key)`.
   - `WmsService.scanPickListItem` and `PosService.checkout` use `oms_idempotency_keys` + `FOR UPDATE` row locking to prevent duplicate scans and duplicate checkouts.
   - `InvoiceSequence` uses `SELECT ... FOR UPDATE` inside the POS checkout transaction.

5. **Audit Logging:**
   - All state-changing WMS, Purchasing, and POS operations write immutable `audit_logs` records with `correlationId` and structured metadata.

---

## 2. Security Scan Summary

- `pnpm security:audit` (`--audit-level=high`): **0 High/Critical vulnerabilities** (1 low, 4 moderate).
- `apps/api/src/modules/__tests__/phase06-wms-purchasing-pos.test.ts`: Verified PAN rejection, >20% discount block for `CASHIER`, GRN QC quantity sum validation, and `inventory:adjust` gate on cycle count approval.
