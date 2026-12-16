# SidOmni — Phase 03.1 Security Report

**Date:** 2026-12-15  
**Baseline:** OWASP ASVS Level 2  
**Scope:** Phase 03.1 OMS Integrity, Security and Reliability Hardening

---

## 1. Security Controls Implemented & Verified

1. **Warehouse Authorization & IDOR Prevention:**
   - Fixed the `listOrders` search `OR`-filter overwrite vulnerability by composing `locFilter` and search `OR` clauses inside explicit `AND` arrays.
   - Enforced current warehouse scope (`assertOrderWarehouseScope` / `assertAuthorizedLocation`) across `getOrder`, `confirmOrder`, `allocateOrder` (both existing and requested warehouses), `createAndDispatchShipment`, `markShipmentDelivered`, `cancelOrder`, `createReturn`, `approveAndReceiveReturn`, `recordRefund`, `issueInvoice`, `voidInvoice`, `issueCreditNote`, `renderInvoiceHtml`, `renderInvoicePdf`, `renderPackingSlipHtml`, `renderPackingSlipPdf`, and idempotency replays.
2. **Transactional Integrity, Locking & Idempotency:**
   - Deterministic `SELECT ... FOR UPDATE` lock ordering (`orders` -> `order_items` -> `order_reservations` -> `order_returns`/`invoices` -> `inventory_balances` -> `invoice_sequences`).
   - Canonical SHA-256 payload-hash idempotency via `oms_idempotency_keys` (RLS-enforced) with `409 CONFLICT` on conflicting key reuse and warehouse scope revalidation on replay.
   - Direct `inventory_movements` `RELEASE` operations are blocked from releasing `order_reservations`-owned stock unless authorized through internal OMS flags (`allowOrderReservationRelease` + OMS reference type).
3. **Returns, Refunds & MFA Step-Up Assurance:**
   - Pending (`REQUESTED`, `APPROVED`) and received (`RECEIVED`, `REFUNDED`) returns are accounted for transactionally under lock; cumulative refunds cannot exceed `order.totalPaise`.
   - Unique non-null `refund_reference` index (`order_returns_org_refund_ref_unique_idx`) and regex validation prevent duplicate/invalid refund records; responses and audit logs explicitly mark `refundMode: 'MANUAL_RECORD'`.
   - Preserved `@RequirePermissions('refund:approve')` and `@RequireRecentAuth()` (`aal2` + `stepUpVerifiedAt <= 10 min`) on return receipt and refund recording.
4. **Immutable Invoices, Credit Notes & SSRF-Safe PDF Rendering:**
   - PostgreSQL trigger `trg_prevent_issued_invoice_mutation` prevents mutation of `ISSUED` invoice amounts and immutable snapshots (`seller_snapshot_json`, `customer_snapshot_json`, `address_snapshot_json`, `items_snapshot_json`), and blocks all updates to `VOID` invoices.
   - Playwright PDF rendering (`renderSanitizedHtmlToPdf`) enforces `offline: true`, `javaScriptEnabled: false`, `page.route('**/*', route => route.abort())`, HTML entity escaping, and strict CSP (`default-src 'none'; style-src 'unsafe-inline';`).
5. **Background Worker Lease Fencing & Streaming Exports:**
   - `processQueuedImportJob` binds strictly to persisted `import_jobs.created_by_user_id`, fences every row transaction with `lease_token`, locks `import_job_rows` `FOR UPDATE`, and revalidates active org membership, role, and permissions before every row.
   - `recoverAbandonedOutboxJobs` transitions jobs with `outbox_attempts >= 5` to a visible recoverable `FAILED` state with an `audit_logs` entry.
   - `downloadExportJob` streams files from disk via `fs.createReadStream` piped to Express `Response` (bounded memory).

---

## 2. Scanner & Provider Status

- `pnpm audit --audit-level=high`: **0 High / 0 Critical** (`1 low | 4 moderate`).
- `node scripts/check-secrets.mjs`: **0 secrets** in tracked source/docs files (only local gitignored `.env.local` matched dev test tokens).
- **Unexecuted Local Scanners:** `gitleaks`, `semgrep`, `trivy`, and `osv-scanner` are configured in `.github/workflows/ci.yml` and not installed in this Windows environment.
- **Synthetic E2E Auth Separation:** Playwright E2E tests used an isolated ephemeral `HS256` test secret (`SUPABASE_USE_LEGACY_HS256=true` in test-only process env), separate from production Supabase JWT signing keys.
