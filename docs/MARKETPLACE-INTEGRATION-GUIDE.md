# SidOmni — Marketplace Integration Guide (Phase 10.2)

**Date:** 2026-12-18

---

## 1. Supported Integration Modes

| Platform | Mode | Capabilities | Status in UAT |
|---|---|---|---|
| **Amazon India (SP-API)** | `API` (LWA OAuth + SP-API) | Orders pull, listings, inventory push, shipment/tracking, settlements | `API_ACCESS_PENDING` (awaiting owner LWA credentials) |
| **Flipkart Seller** | `API` (OAuth Client Credentials) | Orders pull, listings, inventory push, dispatch/tracking, settlements | `API_ACCESS_PENDING` (awaiting owner Seller API credentials) |
| **Meesho Supplier Panel** | `FILE_BASED` (CSV / XLSX) | Order, return/RTO, catalogue, and settlement CSV/XLSX imports | `FILE_BASED` (active) |
| **Shopify / WooCommerce / Custom Web** | `API` / Webhook | Order sync, inventory push, HMAC-verified webhooks | Optional / configurable |

---

## 2. Safeguards & Error Handling

- **Pre-Queue Validation:** `scheduleChannelReconciliation` skips `FILE_BASED` accounts, `MEESHO`, and any account without `encrypted_credentials_json`. Manual `POST /api/v1/channels/accounts/:id/sync` rejects credential-less or `FILE_BASED` accounts with `409 Conflict`.
- **Deterministic vs Transient Errors:** Missing credentials, unsupported platforms, and `FILE_BASED`/`API_ACCESS_PENDING` states are marked non-retryable immediately (no 5x retry dead-letter loops).
- **File-Based UI:** `FILE_BASED` accounts hide irrelevant `Rotate Key` and `Revoke` API actions in `/channels`.
