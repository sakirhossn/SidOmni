# SidOmni — Marketplace & Channel Integration Strategy

**Core Principle:** Independent channel adapters (`packages/channel-adapters`) declaring explicit capability flags. Never simulate a successful marketplace connection, never scrape seller dashboards, and never assume every marketplace uses HMAC webhooks.

---

## 1. Marketplace Integration Feasibility & Verification Matrix

| Channel | Official Integration Path | Auth & Event Verification | Feasibility & Constraints | Fallback / Notes |
|---|---|---|---|---|
| **Amazon** | Selling Partner API (SP-API) | LWA OAuth 2.0 + IAM/STS; pull polling + AWS SQS/EventBridge notifications (verified via AWS signature/IAM, **not** generic HMAC webhooks) | **High** (Official). Requires approved Developer Profile & RDT for buyer PII. Strict rate limits (`x-amzn-RateLimit-Limit`). | Sandbox SP-API for testing. Mask/purge buyer PII per Amazon Data Protection Policy. |
| **Flipkart** | Flipkart Marketplace Seller API (v2/v3) | OAuth 2.0 Client Credentials / Seller App Token; pull polling + official callback auth per Seller API spec | **Medium-High** (Official). Requires Seller/Partner app approval; API scope varies by Seller tier. | Capability-based UI disables unsupported ops; CSV/Excel order/settlement import as backup. |
| **Meesho** | Partner API *(conditional on approved access)* / Structured File Workflow | Partner OAuth (if authorized) or User-Uploaded Reports | **Conditional**. Open self-serve seller API is unconfirmed. | **Default path:** Structured Excel/CSV import/export for orders, catalogue, and settlements—zero scraping. |
| **Shopify** | Shopify Admin GraphQL/REST API + Webhooks | Custom App / OAuth 2.0 + `X-Shopify-Hmac-Sha256` raw-body verification | **High** (Official). Mature webhooks + Dev Store sandbox. | Mandatory customer redaction webhooks if distributed as public app. |
| **WooCommerce** | WooCommerce REST API v3 + Webhooks | Consumer Key/Secret over HTTPS + `X-WC-Webhook-Signature` (HMAC-SHA256) | **High** (Official). Self-hosted stores vary; requires HTTPS + SSRF guards. | SSRF, DNS-rebinding & unsafe-redirect protection enforced on all outbound calls. |
| **Custom Website** | SidOmni Signed Webhook + REST Adapter | `X-SidOmni-Signature` (HMAC-SHA256) + `X-SidOmni-Timestamp` (`±5 min` replay window) + API Key | **High** (Controlled). Contract defined in `packages/shared`. | SSRF/redirect guards on any outbound callback URLs. |
| **Physical POS** | Native SidOmni POS Module | Authenticated Session + Location Scope | **Native**. Online-first ACID transactions. | Offline mode deferred. |
| **Wholesale / Direct** | Native SidOmni Manual/Bulk Order Entry | Authenticated Session | **Native**. | CSV/Excel bulk import with validation preview. |

---

## 2. Adapter Capability Contract

Every adapter implements `ChannelAdapter` and declares `getCapabilities()`:
`verifyConnection`, `fetchOrders`, `fetchOrderDetails`, `fetchListings`, `publishListing`, `updateListing`, `updateInventory`, `updatePrice`, `fetchReturns`, `fetchSettlements`, `createShipment`, `fetchShippingLabel`, `updateTracking`.

---

## 3. Integration Security, Reliability & Reconciliation

1. **Token Lifecycle:** Encrypted at rest with AES-256-GCM (`key_version`, unique IV, AAD). Proactive refresh before expiry; revocation support; `AUTH_EXPIRED` health state surfaced in UI on refresh failure.
2. **Event Deduplication & Replay Protection:**
   - Verify provider-specific signature/auth on raw body before parsing.
   - Reject stale timestamps (`> 5 min` where supported).
   - Deduplicate via `webhook_events (organization_id, channel_id, event_id)` unique constraint.
3. **SSRF & DNS Rebinding Protection (WooCommerce / Custom URLs):**
   - Require `https://` in production; reject IP literals and private/loopback/link-local/CGNAT ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `127.0.0.0/8`, `169.254.0.0/16`, `::1`, `fc00::/7`).
   - Perform DNS resolution check at connect time via custom lookup agent (preventing DNS rebinding) and **disable automatic HTTP redirects** (or re-validate redirect targets).
4. **Durable Retries, Rate Limits & DLQ:**
   - `pg-boss` durable queue with exponential backoff + jitter; honor `Retry-After` headers.
   - Jobs exceeding `max_attempts` move to Dead-Letter Queue (`dead_lettered_at`) and surface in `/channels` & Dashboard Action Queue for manual retry/discard.
5. **Reconciliation for Missed Events:**
   - Scheduled periodic incremental pull (`sync_cursor` with overlap window e.g. `-15 min`) reconciles any missed webhooks, paired with daily stock/order/settlement reconciliation jobs.

---

## 4. Phase 08 Marketplace Rollout & Verification Status

| Channel | Current Verification Status | What Is Verified | Live Production Prerequisites |
|---|---|---|---|
| **Amazon (SP-API)** | **Mock-tested & Contract-verified** (`packages/channel-adapters`) | LWA OAuth token flow, order/inventory/settlement normalization, rate-limit backoff (`429`/`Retry-After`), AES-256-GCM credential storage, CSV settlement import & reconciliation | Approved Amazon Developer Profile + Seller LWA OAuth credentials + SQS/EventBridge notifications |
| **Flipkart (Seller API)** | **Mock-tested & File-based** (`packages/channel-adapters` + CSV) | OAuth client-credentials adapter contract, order/listing/inventory normalization, rate-limit backoff, CSV settlement import & reconciliation | Approved Flipkart Seller/Partner App credentials + Seller authorization |
| **Meesho** | **File-based (Official CSV/Import Workflow)** | Structured CSV catalogue/order/settlement import, preview/validation, duplicate detection, and reconciliation (zero unsupported scraping) | Official Meesho Partner API credentials if/when granted by Meesho |
| **Website (Shopify / WooCommerce / Custom Web)** | **Mock-tested & Webhook Signature-verified** | Raw-body HMAC-SHA256 verification (`X-Shopify-Hmac-Sha256`, `X-WC-Webhook-Signature`, `X-SidOmni-Signature`), `±5 min` replay protection, SSRF/DNS-rebinding guards (`safeChannelFetch`), `webhook_events` deduplication | Store-specific live webhook secrets and HTTPS store domain |
| **Local Shop (POS)** | **Live-verified (Native ACID + E2E)** | Register/session open & close, barcode/SKU lookup, cash/card/UPI split payments, `sessionStorage` idempotency recovery, GST tax invoice generation, and atomic stock issue | None (native SidOmni module) |

*No live third-party seller credentials were configured in this workspace; no external marketplace API calls were faked as live-verified.*
