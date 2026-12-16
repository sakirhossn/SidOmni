# SidOmni — Phase-Wise Implementation Roadmap

Each phase delivers a **verified, tested, documented, and committed vertical slice**. Do not proceed to the next phase if critical tests fail. All security controls must pass [SECURITY-CONTROL-MATRIX.md](./SECURITY-CONTROL-MATRIX.md) gates.

---

### Phase 00: Architecture, Specification & Design Foundation *(Current — Under Review)*
- **Deliverables:** All Phase 00 planning, architecture, DB, API, integration, security, UI/UX, and environment docs.
- **Acceptance Criteria:** Portable relative links verified, security/consistency review complete, explicit user approval obtained before Phase 01.

### Phase 01: Monorepo, Design System Shell, Auth & RBAC Foundation
- Initialize `pnpm` + Turborepo (`apps/web`, `apps/api`, `apps/worker`, `packages/database`, `packages/shared`, `packages/config`).
- Implement [design.md](./design.md) tokens, self-hosted Geist fonts, `assets/branding/` SVGs, CSP-compatible zero-flash Light/Dark/System theme, collapsible sidebar, mobile drawer, command palette (`Ctrl/Cmd+K`).
- Implement Supabase Auth + mandatory TOTP MFA (`aal2`) + CSRF protection + recent-auth gate + secure org switching + NestJS RBAC guards + `sidomni_app` (`NOBYPASSRLS`) + `FORCE ROW LEVEL SECURITY` + `audit_logs` + health endpoints + CI pipeline (lint, typecheck, Vitest, Gitleaks).
- **Acceptance Criteria:** `SEC-01`, `SEC-02`, `SEC-03` (auth/admin), `SEC-04` (RLS/IDOR), and WCAG 2.2 AA shell audit pass.

### Phase 02: Master Catalogue (PIM), Locations & Inventory Ledger
- Master products, variants, SKUs, barcodes (`bwip-js`), HSN/GST, bundles, locations/bins.
- `inventory_balances` (negative stock blocked by default, safety stock) + append-only `inventory_movements` ledger + weighted average cost tracking.
- Bulk CSV/Excel import/export (magic-byte validated, formula-sanitized).
- **Acceptance Criteria:** `SEC-07` (uploads/CSV), `SEC-08` (concurrent `SELECT ... FOR UPDATE` stock tests, negative-stock block), and desktop/tablet/mobile PIM views pass.

### Phase 03: Core OMS, Manual/Wholesale Orders & Fulfilment
- Unified orders, manual/wholesale creation, duplicate prevention, atomic stock reservation + expiration release job, partial shipments, cancellations, GST invoice numbering (`invoice_sequences` lock) & Playwright SSRF-safe PDFs, packing slips.
- **Acceptance Criteria:** Duplicate order, partial shipment, cancellation restock, invoice numbering concurrency, and PDF SSRF tests pass.

### Phase 04: Channel Adapter Framework & Own-Website Integrations
- `packages/channel-adapters` capability contract + AES-256-GCM credential encryption + `pg-boss` durable queue + DLQ recovery UI + scheduled reconciliation.
- Implement **Shopify**, **WooCommerce**, and **Custom Website** adapters + `/channels` UI with last-sync timestamps and DLQ retry/discard.
- **Acceptance Criteria:** `SEC-05` (encryption/redaction), `SEC-06` (HMAC/replay/SSRF/DNS-rebinding), rate-limit backoff, and DLQ recovery tests pass.

### Phase 05: Marketplace Integrations (Amazon, Flipkart, Meesho)
- **Amazon SP-API** adapter (LWA OAuth + SQS/EventBridge/pull, sandbox-verified, buyer PII masking/retention).
- **Flipkart Seller API** adapter (authorized endpoints) + capability-gated UI.
- **Meesho** structured Excel/CSV import/export workflow (API adapter added only if official partner API access is approved).
- **Acceptance Criteria:** Adapter contract tests, expired-token `AUTH_EXPIRED` handling, PII masking, and unmapped-SKU exception queue tests pass.

### Phase 06: WMS, Purchasing & Point of Sale (POS)
- WMS barcode picking/packing (`ZXing`), GRN, QC, cycle counting.
- Suppliers, POs, supplier invoices/payments, reorder suggestions.
- Online-first POS register sessions, barcode billing, cash/UPI/card-ref records (no PAN/CVV), GST receipts, daily close.
- **Acceptance Criteria:** POS register balance integrity, WMS scan verification, and mobile/tablet layout tests pass.

### Phase 07: Returns, Finance, GST Reconciliation & Analytics
- Returns/RTO inspection, restock/damage ledger entries, replacement orders, MFA+recent-auth gated refunds.
- Marketplace settlement reconciliation, GST summary (April–March FY), channel/SKU contribution margin, scheduled exports.
- **Acceptance Criteria:** Integer-paise & `ROUND_HALF_UP` financial tests, settlement mismatch detection, and full E2E suite pass.

### Phase 08: Hardening, Load/DR Testing & Production Readiness
- Full DevSecOps scan (Semgrep, Trivy, OSV-Scanner, Gitleaks), backup/restore drill (`RPO ≤ 15m`, `RTO ≤ 2h`), realistic-volume load tests, documentation finalization (`USER-GUIDE.md`, `CHANGELOG.md`).
- **Acceptance Criteria:** All `SEC-01` through `SEC-09` gates green; zero unresolved Critical/High vulnerabilities; explicit user approval for production deployment.
