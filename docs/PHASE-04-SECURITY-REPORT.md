# SidOmni — Phase 04 Security Report

**Date:** 2026-12-15  
**Baseline:** OWASP ASVS Level 2  
**Scope:** Phase 04 Channel Adapter Framework, Own-Website Integrations & Step 1 OMS Corrections

---

## 1. Security Controls Implemented & Verified

1. **AES-256-GCM Credential Encryption (`SEC-05` — `VERIFIED`):**
   - `encryptChannelCredentials` generates a fresh 12-byte random IV per encryption and binds AAD to `${organizationId}:${accountId}:${keyVersion}` so ciphertext cannot be transplanted across tenants or accounts.
   - Supports zero-downtime key rotation via `ACTIVE_CREDENTIALS_KEY_VERSION` and `CREDENTIALS_ENCRYPTION_KEY_<VERSION>` (separate from `DATABASE_URL`).
   - `redactCredentials` recursively masks all secret fields (`accessToken`, `consumerKey`, `consumerSecret`, `webhookSecret`, `apiKey`, etc.) from `audit_logs`, logs, and API responses.
   - Credential creation, update, rotation, and revocation require `channel:credentials` + `@RequireRecentAuth()` (`aal2` + `stepUpVerifiedAt <= 10 min`).
2. **Webhook Verification, Replay Protection & SSRF (`SEC-06` — `VERIFIED`):**
   - `apps/api/src/main.ts` enables `rawBody: true` so `ChannelsWebhooksController` verifies HMAC-SHA256 signatures against the **original raw request body** (`X-Shopify-Hmac-Sha256`, `X-WC-Webhook-Signature`, `X-SidOmni-Signature` + `X-SidOmni-Timestamp` `±5 min` replay window).
   - `channel_webhook_events` deduplicates by `(organization_id, channel_account_id, external_event_id)`.
   - `validateSafeChannelUrl` & `safeChannelFetch` block non-HTTPS URLs, private/loopback/link-local/CGNAT IPs (`127.0.0.0/8`, `10.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `::1`, `fc00::/7`, `fe80::/10`), DNS-rebinding targets via connect-time `dns.lookup`, and HTTP 3xx redirects (`redirect: 'manual'`).
3. **Tenant Isolation (`FORCE ROW LEVEL SECURITY`):**
   - All 5 Phase 04 tables (`channel_accounts`, `channel_sku_mappings`, `channel_webhook_events`, `channel_sync_jobs`, `channel_order_exceptions`) enforce `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` for `sidomni_app`.
   - Public webhook routing uses minimal `SECURITY DEFINER` function `lookup_channel_account_org(uuid)` returning only `(organization_id, platform)`.
4. **OMS Step 1 Financial & Virtual-Kit Controls:**
   - `voidInvoice` and `issueCreditNote` require `refund:approve` + `@RequireRecentAuth()` and enforce cumulative credit limits against `parent.totalPaise`.
   - `inventory-core.ts` protects virtual-kit component stock from unauthorized direct `RELEASE` via `component_snapshots_json`.

---

## 2. Scanner & Provider Status

- `pnpm audit --audit-level=high`: **0 High / 0 Critical** (`1 low | 4 moderate`).
- **Unexecuted Local Scanners:** `gitleaks`, `semgrep`, `trivy`, and `osv-scanner` are configured in `.github/workflows/ci.yml` and not installed in this Windows environment.
- **Provider Sandbox Note:** Shopify, WooCommerce, and Custom Website flows were verified against isolated local mock HTTP servers; live store verification requires actual provider credentials.
