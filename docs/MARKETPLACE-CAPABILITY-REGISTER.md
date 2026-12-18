# SidOmni — Marketplace Capability & External Dependency Register

**Date:** 2026-12-18

---

| Platform | Integration Mode | Implemented & Verified Internally | Blocked on External Credentials / Approvals |
|---|---|---|---|
| **Amazon India (SP-API)** | `API` (LWA + SP-API) | AES-256-GCM credential storage, SSRF domain allowlist, LWA token refresh, SKU/ASIN mapping, order pull, inventory push, tracking push, settlement CSV/XLSX reconciliation, `API_ACCESS_PENDING` pre-queue guard | Live seller LWA `client_id`, `client_secret`, `refresh_token`, and Selling Partner API approval |
| **Flipkart Seller API** | `API` (OAuth2) | AES-256-GCM credential storage, SSRF domain allowlist, OAuth token exchange, SKU mapping, order pull, inventory push, dispatch/tracking, settlement CSV/XLSX reconciliation, `API_ACCESS_PENDING` pre-queue guard | Live Flipkart Seller API `appId` / `appSecret` and seller authorization |
| **Meesho Supplier Panel** | `FILE_BASED` (CSV / XLSX) | File-based account mode, CSV/XLSX order/return/catalogue/settlement imports, formula neutralization, duplicate detection, SKU mapping, API key controls hidden | Genuine redacted Meesho supplier export files for optional live-format UAT |
| **Shopify / WooCommerce / Custom Web** | `API` / Webhook | HMAC-verified webhooks, credential encryption, SSRF validation, order & inventory sync | Optional store domain & API access token |
