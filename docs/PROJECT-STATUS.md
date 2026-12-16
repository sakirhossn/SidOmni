# SidOmni — Project Status & Acceptance Criteria

**Last Updated:** 2026-12-16  
**Current Phase:** Version 1.0 Release Candidate (`v1.0.0-rc`, Commit `1cd90cb`) **READY FOR FINAL APPROVAL** *(Awaiting Explicit User Approval to Tag `v1.0.0` & Deploy to Production)*  
**Security Controls Status:** `SEC-01` through `SEC-09` `VERIFIED` (GitHub Actions CI Run #7 `6/6` jobs passed: `quality-and-security`, `gitleaks`, `semgrep`, `trivy`, `osv-scanner`, `postgres-rls-verification`; `pnpm audit` 0 vulnerabilities; `pnpm ci:validate` passed; `pnpm db:rls:verify` passed).

---

## 1. Phase 01 Closure & Phase 02 Completion Summary

- [x] **Phase 01 Closure:** Fixed stale post-provider timestamp in `AuthController.verifyStepUp` (captures fresh `verifiedAt` after `verifyTotpWithProvider` for expiration, idle timeout, `stepUpVerifiedAt`, and cookie lifetime), added `/reset-password` page for full recovery link + password replacement flow, added timer-based step-up expiration regression tests, and verified connection-pool (`max: 1`) tenant isolation + concurrent last-owner protection (`verify-phase01-db-closure.mjs`).
- [x] **Master Catalogue (PIM):** Categories/subcategories, brands, Simple/Variable/Bundle products, tenant-scoped SKU uniqueness, HSN/GST, dimensions/weight, archival & deletion protection, magic-byte validated private image storage.
- [x] **Barcodes:** Internal Code 128 generation (`isInternal: true`, non-GS1), EAN-13/UPC-A/Code 128 validation, explicit shared external barcode handling (`allowShared`), ambiguity search, `bwip-js` SVG rendering & printable labels.
- [x] **Locations & Access:** Warehouses, retail stores, storage locations, bins, active/inactive states, `user_location_access` enforcement, and deletion protection.
- [x] **Inventory Ledger, Balances, Valuation & Concurrency:** Append-only `inventory_movements` (`REVOKE UPDATE/DELETE`), non-overlapping `inventory_balances` (`physical`, `sellable`, `reserved`, `damaged`, `in_transit`, `safety`, `available_to_sell`), negative-stock block, `SELECT ... FOR UPDATE` deterministic locking, weighted average `BigInt` paise + `DECIMAL(18,6)` arithmetic, transfers, reversals, and ledger reconciliation.
- [x] **Bulk Import/Export:** 5 downloadable CSV/XLSX templates, magic-byte & ZIP-bounds validation, formula neutralization, preview/confirm, idempotency, error CSVs, and cost-redacted exports.
- [x] **UI & Accessibility:** 12 Phase 02 operational pages following `docs/design.md` (Graphite & Neo Mint, Geist Sans & Mono).
- [x] **Phase 06.1 (Final Remediation):** Warehouse pick-list duplicate/packed/reservation/virtual-kit hardening + cancel/reopen (`0014_phase06_1_remediation`); Purchasing PO/GRN/payment authorization-before-replay & conflicting-payload rejection; POS `sessionStorage` checkout-key recovery + `GET /pos/checkout-status`; `allocateNextInvoiceNumberInTx` reused in `OrdersService`; 20/20 app-level regression scenarios + 3/3 Playwright WCAG 2.2 AA desktop/tablet/mobile light+dark browser tests passed.

---

## 2. Remaining Notes / Pre-CI / Cloud Items

1. **CI Security Scanners:** GitHub Actions CI Run #7 (`1cd90cb`) passed all 6 jobs (`quality-and-security`, `gitleaks`, `semgrep`, `trivy`, `osv-scanner`, `postgres-rls-verification`) with `minimumReleaseAge: 10080`, `blockExoticSubdeps: true`, `trustPolicy: no-downgrade`, and `authTagLength: 16` enforced.
2. **Supabase Dev Project:** Restore `Confirm email = ON` and disable public signup in Supabase Dashboard (**Authentication → Providers → Email**); live signup test (`verify-phase01-live.mjs`) hit Supabase free-tier `429 over_email_send_rate_limit`.
3. **Cloud Deployment:** Production deployment, managed KMS, and private S3/GCS object storage remain unconfigured (Phase 08).
4. **Redundant Design Kit:** Verified against `docs/design.md` and `assets/branding/` and deleted `SidOmni-design-kit.zip`.
