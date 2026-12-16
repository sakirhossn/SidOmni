# SidOmni — Channel Integration Guide (Phase 04.1)

**Version:** 1.1 (Contract `2026-12-01`)  
**Supported Phase 04.1 Platforms:** `SHOPIFY` (GraphQL Admin API `2025-10`), `WOOCOMMERCE` (REST v3 + variable product variations), `CUSTOM_WEB`  
*(Amazon, Flipkart, and Meesho remain scheduled for Phase 05.)*

---

## 1. Architecture Overview

- **`packages/channel-adapters`**: Implements `ChannelAdapter` for `SHOPIFY` (GraphQL Admin API `/admin/api/2025-10/graphql.json`), `WOOCOMMERCE` (REST v3), and `CUSTOM_WEB`, plus strict version-specific AES-256-GCM `encryptChannelCredentials` / `decryptChannelCredentials` (no silent fallback to v1), `redactCredentials`, `validateSafeChannelUrl` (including `.myshopify.com` hostname restriction in production), connection-time DNS-rebinding `safeChannelFetch` (`node:http`/`node:https` custom `lookup`, 3xx redirect rejection, 5 MB response cap, bounded timeout), and `withRateLimitBackoff`.
- **Single Authoritative Sync Engine (`@sidomni/database` `channel-sync-engine.ts`)**: Shared by the API, background `pg-boss` worker, and verification tests. All imported orders and stock mutations pass through the verified OMS and `inventory-core` services (`computeVariantAvailableToSellInTx` across warehouse bins, damaged/reserved/safety stock, and virtual-kit components).
- **Multi-Account & Location Isolation**: Each organization can connect multiple seller accounts per platform, optionally mapped to an `externalLocationId` and restricted by `user_location_access`. External order uniqueness is scoped by `(organization_id, channel_code, channel_account_id, external_order_id)`.
- **Field Ownership & Stale/Inconsistency Protection**:
  - `orders`, `customerAndAddress`: `CHANNEL` (source financial totals/currency/taxes/discounts preserved in immutable `source_snapshot_json`; currency/total mismatches quarantined as `DATA_INCONSISTENCY` exceptions).
  - `inventoryQty`, `orderFulfilmentStatus`, `trackingAndShipment`: `SIDOMNI`
  - `catalogueTitleAndSku`, `sellingPrice`: `CHANNEL_INITIAL_ONLY`
  - Stale events older than `orders.external_updated_at` are ignored (`skippedCount`). Pre-creation cancellation webhooks and historical `FULFILLED` orders are recorded without reserving live stock.

---

## 2. Environment Variables

Configure separate encryption keys outside PostgreSQL (strictly matched by `credential_key_version`):

- `ACTIVE_CREDENTIALS_KEY_VERSION=v1`
- `CREDENTIALS_ENCRYPTION_KEY_V1=<at-least-32-char-secret-or-64-hex-chars>`
- Optional rotation keys: `CREDENTIALS_ENCRYPTION_KEY_V2=...`

Localhost HTTP adapter endpoints require `allowInsecureLocalhostForTest` and are rejected when `NODE_ENV=production`.

---

## 3. Connecting & Verifying a Store

1. Navigate to **Sales Channels** (`/channels`).
2. Ensure you have `channel:credentials` permission, warehouse access (`user_location_access`), and have completed MFA step-up (`<= 10 min`).
3. Enter your store domain/URL, optional `externalLocationId`, and credentials; accounts are saved as `DISCONNECTED`.
4. Click **Verify** (`POST /api/v1/channels/accounts/:accountId/verify`) — the account transitions to `CONNECTED` only when the live provider API responds `200 OK`, or `AUTH_REQUIRED` on `401/403`.

---

## 4. Webhooks, Sync, Checkpoints & Exception Handling

- **Webhook Endpoint:** `POST /api/v1/webhooks/channels/:accountId` (raw-body HMAC verified; PII-minimized inbox payload; deduplicated by `external_event_id`; transactional outbox `pg-boss` `channel.sync` dispatch with acknowledgement tracking).
- **Stream Checkpoints & Pagination:** Separate durable cursors/timestamps (`orders_cursor`, `orders_last_sync_at`, `catalogue_cursor`, `catalogue_last_sync_at`, `inventory_last_sync_at`) advance only after transactional persistence across multi-page pulls.
- **Worker Lease Fencing & Backoff:** Long-running sync jobs renew worker leases (`lease_token`), use durable `next_retry_at` backoff (`Retry-After` aware), and transition exhausted jobs to `DEAD_LETTER`.
- **Actionable Exceptions:** `UNMAPPED_SKU`, `STOCK_SHORTAGE`, and `DATA_INCONSISTENCY` exceptions appear in `/channels` with Resolve/Discard actions, alongside per-job `importedCount`, `updatedCount`, `skippedCount`, and `failedCount`.
