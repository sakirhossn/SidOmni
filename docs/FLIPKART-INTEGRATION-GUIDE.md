# SidOmni — Flipkart Seller API Integration Guide

**Platform Code:** `FLIPKART`  
**Contract Version:** `2026-12-01`  
**Adapter:** `packages/channel-adapters/src/adapters/flipkart.adapter.ts`

---

## 1. Authorized Capabilities

| Capability | Status | Details |
|---|---|---|
| Seller OAuth (`client_credentials`) | Supported | `GET /oauth-service/oauth/token?grant_type=client_credentials&scope=Seller_Api` (or direct `flipkartAccessToken`) |
| Connection Verification | Supported | `POST /v3/shipments/filter` |
| Order Synchronization | Supported | `POST /v3/shipments/filter` with `nextPageUrl` pagination |
| Listing / FSN / SKU Mapping | Supported | `POST /listings/v3/search` (maps Seller SKU, FSN `externalProductId`, and `listing_id` `externalVariantId`) |
| Inventory Updates | Supported | `POST /listings/v3/update/inventory` (per-SKU `product_id` + `locations` inventory) |
| Shipment Dispatch / Tracking | Supported | `POST /v3/shipments/dispatch` |
| Inbound Webhooks | Not Supported | Uses authorized polling / scheduled reconciliation |

---

## 2. FBF vs Seller-Fulfilled Handling

- **`NON_FBF` (Seller-Fulfilled):** Reserves and deducts from `defaultLocationId`.
- **`FBF` (Flipkart Fulfilled):** Imported with `fulfilmentChannel: 'AFN'` without deducting seller warehouse inventory.

---

## 3. Rate Limits, Retries & Security

- HTTP `429` responses trigger `RateLimitedError` backoff (`Retry-After` respected) and durable `pg-boss` retry scheduling.
- HTTP `401`/`403` clears the in-memory OAuth token cache, transitions the account to `AUTH_EXPIRED`, and moves the job to `DEAD_LETTER` until credentials are refreshed.
- Credentials (`flipkartAppId`, `flipkartAppSecret`, `flipkartAccessToken`) are AES-256-GCM encrypted and redacted from audit logs and UI responses.
