# SidOmni — Marketplace Capability & External Dependency Register

**Date:** 2026-12-19  
**Phase:** 10.3

---

| Platform | Integration Mode | Implemented & Verified Internally | Dead-Letter & Preflight Enforcement | Blocked on External Credentials / Approvals |
|---|---|---|---|---|
| **Amazon India (SP-API)** | `API` (LWA + SP-API) | AES-256-GCM credential storage, SSRF domain allowlist (`AMAZON_SP_API_HOSTS`, `AMAZON_LWA_HOSTS`), LWA token refresh, SKU/ASIN mapping, order pull, inventory push, tracking push, `PATCH /channels/accounts/:accountId` account edit, `PUT /credentials`, `POST /verify` Connection Centre UI, settlement CSV/XLSX reconciliation | `evaluateSyncPreflight` blocks enqueue & dead-letter retry (`409 Conflict`, `Retry Blocked`) if `lwaClientId`, `lwaClientSecret`, or `lwaRefreshToken` are missing or status is not `CONNECTED`/`PARTIALLY_SYNCED` | Live seller LWA `client_id`, `client_secret`, `refresh_token`, and Selling Partner API role approval |
| **Flipkart Seller API** | `API` (OAuth2) | AES-256-GCM credential storage, SSRF domain allowlist (`FLIPKART_API_HOSTS`), OAuth token exchange, SKU mapping, order pull, inventory push, dispatch/tracking, `PATCH /channels/accounts/:accountId` account edit, `PUT /credentials`, `POST /verify` Connection Centre UI, settlement CSV/XLSX reconciliation | `evaluateSyncPreflight` blocks enqueue & dead-letter retry (`409 Conflict`, `Retry Blocked`) if `flipkartAppId`, `flipkartAppSecret`, or access/refresh token are missing or account is unverified | Live Flipkart Seller API `appId` / `appSecret` and seller OAuth authorization |
| **Meesho Supplier Panel** | `FILE_BASED` (CSV / XLSX) | File-based account mode, CSV/XLSX order/return/catalogue/settlement imports, formula neutralization, duplicate detection, SKU mapping, API key controls hidden, `Edit Account` metadata support | `evaluateSyncPreflight` permanently blocks API sync enqueue and `DEAD_LETTER` retry (`PERMANENT_CONFIG`, `Retry Blocked`) and directs operators to Meesho File Imports | Genuine redacted Meesho supplier export files for optional live-format UAT (or official Meesho partner API approval if ever granted) |
| **Shopify / WooCommerce / Custom Web** | `API` / Webhook | HMAC-verified webhooks, credential encryption, SSRF validation, order & inventory sync, `Edit Account`, `Configure / Reconnect`, `Test Connection` | `evaluateSyncPreflight` verifies required domain/URL & API tokens and `CONNECTED` status before enqueueing or retrying | Optional store domain & API access token |
