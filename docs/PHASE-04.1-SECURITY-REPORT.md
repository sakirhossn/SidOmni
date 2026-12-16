# SidOmni — Phase 04.1 Security Report

**Date:** 2026-12-15  
**Scope:** Channel Integration Security Hardening (`packages/channel-adapters`, `packages/database`, `apps/api`, `apps/worker`, `apps/web`)  
**Status:** **VERIFIED (Local Security Controls & Scanners)**

---

## 1. Security Controls Implemented & Verified

| Area | Hardening Control | Verification |
|---|---|---|
| **SSRF & DNS Rebinding** | `safeChannelFetch` uses custom `node:http`/`node:https` `lookup` to validate resolved IPv4/IPv6 addresses against private/loopback/link-local CIDRs at connection time; rejects 3xx redirects; enforces 5 MB response cap and bounded request timeouts. | `packages/channel-adapters` unit tests + `verify-phase04_1-hardening.mjs` Check 1 |
| **Provider Hostname Restriction & Test Isolation** | `.myshopify.com` hostname enforcement for Shopify domains; `allowInsecureLocalhostForTest` explicitly blocked when `NODE_ENV=production`. | `packages/channel-adapters` unit tests |
| **Strict Encryption Key Versioning** | `decryptChannelCredentials` requires an exact `CREDENTIALS_ENCRYPTION_KEY_<VERSION>` match with zero silent fallback to `v1`; AES-256-GCM with unique 12-byte IV and AAD (`org:channel:key_version`). | `packages/channel-adapters` unit tests + `verify-phase04-channels.mjs` Check 2 |
| **Credential Revocation & Revalidation** | Sync engine revalidates account status (`REVOKED`/`DISCONNECTED`), `credentialKeyVersion`, and membership during queued execution. | `verify-phase04_1-hardening.mjs` Check 8 |
| **Warehouse & Account Authorization** | All channel account, mapping, exception, sync, and DLQ operations enforce `assertAuthorizedLocation` / `resolveAuthorizedLocationScope` (`user_location_access`) and tenant RLS (`sidomni_app`). | `verify-phase04_1-hardening.mjs` Check 2 + `pnpm db:rls:verify` |
| **Service Context & PII Minimization** | Replaced fabricated owner auth contexts with narrowly scoped internal service authorization; webhook inbox strips/minimizes customer PII prior to persistence and audit logs redact all secrets. | `verify-phase04-channels.mjs` Checks 2 & 6 |
| **Queue & Lease Integrity** | Transactional outbox only sets `outboxDispatchedAt` when `pg-boss` returns a non-null job ID; worker mutations are fenced by `lease_token` and recover cleanly after `SIGKILL`. | `verify-phase04_1-hardening.mjs` Check 7 |

---

## 2. Security Scan Summary

- **`pnpm security:audit` (`pnpm audit --audit-level=high`):** Exited `0` (0 High/Critical; 1 Low, 4 Moderate).
- **`node scripts/check-secrets.mjs`:** 0 secrets in tracked source files (only gitignored `.env.local` matched local dev tokens).
- **`pnpm db:rls:verify`:** Passed (`sidomni_app` has `NOBYPASSRLS`, fail-closed on missing tenant context).
