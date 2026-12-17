# SidOmni — User Acceptance Checklist (v1.0.0-rc)

**Baseline Commit:** `bf38887b6c7142d6b54626d44984f5ca3904bc10`  
**CI Verification:** [GitHub Actions Run #50037119326](https://github.com/sakirhossn/SidOmni/actions/runs/50037119326) (8/8 jobs passed)  

---

## 1. Automated Engineering & Security Sign-Off (Completed)

- [x] `pnpm ci:validate` — 8 CI jobs validated
- [x] `pnpm lint` — 0 errors (2 benign `no-console` warnings documented)
- [x] `pnpm typecheck` — 7/7 packages passed
- [x] `pnpm test` — All unit tests passed
- [x] `pnpm build` — 6/6 packages built cleanly
- [x] `pnpm security:audit` — 0 high/critical vulnerabilities
- [x] `pnpm db:rls:verify` — `FORCE ROW LEVEL SECURITY` fail-closed verified (`sidomni_app`)
- [x] `pnpm test:e2e` — 38/38 Playwright + axe-core WCAG 2.2 AA tests passed (desktop, laptop, tablet, mobile; light & dark)
- [x] `node scripts/verify-phase04-channels.mjs` — SSRF, encryption, rotation, webhook replay, crash recovery passed
- [x] `node scripts/verify-phase05-marketplaces.mjs` — Amazon, Flipkart, Meesho, Shopify, worker SIGKILL recovery passed
- [x] `node scripts/verify-phase06.mjs` & `verify-phase06_1.mjs` — WMS, Purchasing, POS (20/20 scenarios) passed
- [x] `node scripts/verify-phase07.mjs` & `verify-phase07_1.mjs` — Returns, credit notes, settlements, GST, COGS passed
- [x] `node scripts/verify-phase08-pregate.mjs` — 13/13 financial & persistent rate-limit checks passed
- [x] `node scripts/verify-backup-restore-drill.mjs` — `DRILL_PASSED` (10 tables, 9 RLS tables)
- [x] `node scripts/seed-uat.mjs` — Local UAT dataset & lifecycle checks passed (`bharatcraft-uat-rc3`)
- [x] Gitleaks secret scan — Verified `YOUR_HEALTH_CHECK_TOKEN` was a synthetic placeholder; CI Gitleaks passed

---

## 2. Project Owner Functional UAT Sign-Off (Manual Walkthrough)

- [ ] **Login & TOTP MFA:** Operator login, TOTP enrollment/step-up, and session timeout behave as expected
- [ ] **Catalogue & Barcodes:** Product creation, variant SKUs, HSN/GST rates, and barcode label printing verified
- [ ] **Inventory & Transfers:** Stock balances, inter-warehouse transfers, and negative-stock blocking verified
- [ ] **Orders & GST Invoices:** Intra-state (CGST/SGST) and inter-state (IGST) order creation, reservation, dispatch, and PDF invoice verified
- [ ] **POS (Local Shop):** Register shift open, barcode/SKU scan, Cash/UPI checkout, and shift close verified
- [ ] **Meesho File Import:** CSV/XLSX preview, duplicate rejection, invalid file rejection, and settlement reconciliation verified
- [ ] **Returns & Finance:** Partial return inspection (good restock vs damaged), credit note, and GST report export verified
- [ ] **Responsive UI & Themes:** Light/Dark theme toggle and mobile/tablet/desktop usability verified

---

## 3. Production Cutover Approval Gate (Do Not Execute Without Owner Sign-Off)

- [ ] Owner approves hosting provisioning (DigitalOcean `BLR1` Droplet + Managed PostgreSQL 16 + Spaces)
- [ ] Owner approves Supabase production Auth configuration (`Confirm email = ON`, public signup disabled)
- [ ] Owner approves live Amazon SP-API / Flipkart Seller API credential entry
- [ ] Owner approves tagging `v1.0.0` and production deployment
