# SidOmni — Version 1.0 Release Candidate Notes

**Release Candidate:** `v1.0.0-rc` (Package version remains `0.1.0` until final release acceptance and explicit approval)  
**Verified Commit:** `1cd90cb` (GitHub Actions CI Run #7 — all 6 quality & security jobs passed)  
**Date:** 2026-12-16  
**Feature Freeze:** Active (no new feature development)

---

## 1. Platform Capabilities Included in v1.0 RC

- **Multi-Tenant Security & Identity:** Supabase Auth (`ES256`/`RS256` JWKS), mandatory TOTP MFA (`aal2`) for privileged roles, 10-minute step-up re-authentication, CSRF double-submit + strict `Origin` checks, DB-backed login rate limiting (`auth_rate_limits`), and PostgreSQL `FORCE ROW LEVEL SECURITY` (`sidomni_app` with `NOBYPASSRLS`).
- **Master Catalogue (PIM) & Barcodes:** Simple, Variable, and Bundle products; tenant-scoped SKUs; HSN/GST slabs; Code 128/EAN-13/UPC-A validation; `bwip-js` SVG label rendering; magic-byte-validated private media.
- **Locations & Append-Only Inventory Ledger:** Warehouses, retail stores, bins, `user_location_access` scoping, `SELECT ... FOR UPDATE` stock locking, weighted-average `BigInt` paise + `DECIMAL(18,6)` valuation, and immutable `inventory_movements`.
- **Unified OMS, WMS, Purchasing & POS:** Multi-channel order ingestion, stock reservation, pick-list workflows, PO/GRN/supplier payments, GST tax invoicing, partial mixed-rate GST credit notes, and in-store POS checkout with `sessionStorage` checkout-key recovery.
- **Marketplace & Website Integrations:**
  - **Amazon SP-API** ([AMAZON-INTEGRATION-GUIDE.md](./AMAZON-INTEGRATION-GUIDE.md)): LWA OAuth + MFN/AFN order & inventory sync.
  - **Flipkart Seller API** ([FLIPKART-INTEGRATION-GUIDE.md](./FLIPKART-INTEGRATION-GUIDE.md)): OAuth2 client-credentials + shipment/order sync.
  - **Meesho** ([MEESHO-INTEGRATION-GUIDE.md](./MEESHO-INTEGRATION-GUIDE.md)): Hardened CSV/XLSX import & reconciliation workflows.
  - **Website (`SHOPIFY`, `WOOCOMMERCE`, `CUSTOM_WEB`)** ([CHANNEL-INTEGRATION-GUIDE.md](./CHANNEL-INTEGRATION-GUIDE.md)): HMAC-verified webhooks, SSRF/DNS-rebinding-guarded `safeChannelFetch`, and `ACTIVE_CREDENTIALS_KEY_VERSION` AES-256-GCM credential envelopes (`authTagLength: 16`).
  - **Local Shop (POS):** Store-scoped inventory deduction, location access enforcement, and idempotent checkout recovery.
- **Returns, Finance & Analytics:** Split restock/damaged inspection, historical COGS invariance, settlement reconciliation with canonical duplicate detection, and GST exports.

---

## 2. Security, Dependency & CI/CD Hardening

- **AES-256-GCM Enforcement:** Explicitly enforced `authTagLength: 16` on both `createCipheriv` and `createDecipheriv` in `packages/channel-adapters/src/security.ts`, preserving backward compatibility with existing 16-byte GCM envelopes.
- **Supply-Chain Policy (`pnpm-workspace.yaml`):** Enabled `blockExoticSubdeps: true`, `minimumReleaseAge: 10080` (7 days), and `trustPolicy: no-downgrade` (with a single pinned `trustPolicyExclude: [prisma@7.10.1]`), plus mature (>7-day) package pins and zero-vulnerability `pnpm audit`.
- **Dependency Remediations:** Resolved OSV/audit findings in `uuid` (`8.3.2` → `11.1.1`), `glob` (`7.2.3` → `14.0.9`), `minimatch` (`10.2.6` → `11.0.13`), and `esbuild` (`0.27.7` → `0.28.2`).
- **Independent Pinned CI Scanners (`.github/workflows/ci.yml`):** Separated `gitleaks`, `semgrep` (`1.189.0@sha256:...`), `trivy`, and `osv-scanner` into independent jobs with least-privilege permissions, enforced locally via `pnpm ci:validate` and Vitest regression tests.

---

## 3. Release Readiness Status

- **Completed & Verified:**
  - GitHub Actions CI Run #7 (`1cd90cb`): `quality-and-security`, `gitleaks`, `semgrep`, `trivy`, `osv-scanner`, and `postgres-rls-verification` all passed.
  - Local verification: `pnpm install --frozen-lockfile`, `pnpm ci:validate`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm audit` (`No known vulnerabilities found`), and `pnpm db:rls:verify` (PostgreSQL `sidomni_app`).
- **Pending / Externally Blocked (Required Before Production Cutover):**
  1. Provision commercial-tier Managed PostgreSQL 16+ with continuous PITR (Supabase Pro + PITR add-on or equivalent) and execute a physical PITR restore drill.
  2. Configure production Supabase Auth Dashboard (**Confirm email = ON**, **Disable public self-signup**, **TOTP MFA**, production redirect URLs).
  3. Provision production KMS/Vault secrets (`CREDENTIALS_ENCRYPTION_KEY_V1`, `CSRF_SECRET`, `HEALTH_CHECK_TOKEN`, `OWNER_ONBOARDING_TOKEN`) and private S3/GCS object storage.
  4. Authorize live seller credentials for Amazon, Flipkart, Shopify/WooCommerce/Custom Web via `/channels` (MFA step-up required).
  5. Configure GitHub `main` branch protection rules per [DEPLOYMENT.md](./DEPLOYMENT.md#7-github-branch-protection--repository-security-settings).
  6. **Explicit User Approval:** Required before production deployment and tagging `v1.0.0`.
