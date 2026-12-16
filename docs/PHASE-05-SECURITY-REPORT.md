# SidOmni — Phase 05 Security Report

**Date:** 2026-12-15  
**Scope:** Phase 05 — Channel Integrity Prerequisites & Marketplace Integrations (Amazon SP-API, Flipkart Seller API, Meesho File-Based Integration)  
**Status:** **VERIFIED (Local Security Controls, RLS & Scanners)**

---

## 1. Security Controls Implemented & Verified

| Area | Control | Verification |
|---|---|---|
| **Credential Encryption & Revision Fencing** | `credential_revision` increments on every credential update or revocation; `channel_sync_jobs.expected_credential_revision` fences stale workers from executing with outdated credentials or overwriting account status (`REVOKED`, `DISCONNECTED`, `PAUSED`, `FILE_BASED`, `API_ACCESS_PENDING`). | `verify-phase05-marketplaces.mjs` Check 5 |
| **LWA & Seller OAuth Token Lifecycle** | Amazon LWA and Flipkart OAuth tokens are exchanged server-side, cached in process memory with expiry buffer, never logged/serialized, and cleared immediately on `401`/`403` or credential rotation/revocation. | `verify-phase05-marketplaces.mjs` Checks 2 & 3 |
| **Actor Membership & Warehouse Scope Revalidation** | `executeChannelSyncJob` revalidates `OrgMembership.isActive`, RBAC permissions (`order:manage` / `channel:credentials` / `warehouse:operate`), and `resolveAuthorizedLocationScope` before sync execution. | `packages/database/src/channel-sync-engine.ts` |
| **SSRF & DNS-Rebinding Protection** | All Amazon SP-API, Flipkart Seller API, and Shopify outbound calls route through `safeChannelFetch` (connection-time IP validation, 3xx redirect rejection, 5 MB cap, timeouts). | `packages/channel-adapters` unit tests + `verify-phase04_1-hardening.mjs` |
| **Amazon FBA (`AFN`) vs `MFN` Isolation & PII Minimization** | `AFN` orders never deduct seller warehouse inventory; restricted buyer PII is masked/minimized on ingestion. | `verify-phase05-marketplaces.mjs` Check 2 |
| **Meesho Compliance & Spreadsheet Safety** | Zero portal scraping or unauthorized API bypass; `FILE_BASED` / `API_ACCESS_PENDING` enforcement; SHA-256 duplicate file detection; formula injection neutralization (`sanitizeSpreadsheetCell`); `channel_file_imports` protected by `FORCE ROW LEVEL SECURITY`. | `verify-phase05-marketplaces.mjs` Check 4 + `pnpm db:rls:verify` |
| **Cross-Tenant & RLS Isolation** | `sidomni_app` (`NOBYPASSRLS`) verified fail-closed on missing tenant context; cross-tenant `channel_accounts`, `orders`, and `channel_file_imports` isolation verified. | `pnpm db:rls:verify` + `verify-phase05-marketplaces.mjs` Check 5 |

---

## 2. Security Scan Summary

- **`pnpm security:audit` (`pnpm audit --audit-level=high`):** Exited `0` (0 High/Critical; 1 Low, 4 Moderate).
- **`node scripts/check-secrets.mjs`:** 0 secrets in tracked source files (only gitignored `.env.local` matched local dev tokens).
- **`pnpm db:rls:verify`:** Passed (`sidomni_app`, `rolsuper=false`, `rolbypassrls=false`, `fail-closed=true`).
