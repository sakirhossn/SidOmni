# SidOmni — Amazon Selling Partner API (SP-API) Integration Guide

**Platform Code:** `AMAZON`  
**Contract Version:** `2026-12-01`  
**Adapter:** `packages/channel-adapters/src/adapters/amazon.adapter.ts`

---

## 1. Authorized Capabilities

| Capability | Status | Details |
|---|---|---|
| LWA OAuth 2.0 Token Refresh | Supported | Exchanges `lwaRefreshToken` + `lwaClientId` + `lwaClientSecret` at `https://api.amazon.com/auth/o2/token` for short-lived `x-amz-access-token` |
| Connection Verification | Supported | `GET /sellers/v1/marketplaceParticipations` |
| Order & Order-Item Import | Supported | `GET /orders/v0/orders` + `GET /orders/v0/orders/{orderId}/orderItems` |
| Listing / Catalogue Pull | Supported | `GET /listings/2021-08-01/items/{sellerId}` (ASIN + Seller SKU mapping) |
| Inventory Synchronization | Supported | `PATCH /listings/2021-08-01/items/{sellerId}/{sku}` (`fulfillment_availability`) |
| Shipment & Tracking Push | Supported | `POST /orders/v0/orders/{orderId}/shipmentConfirmation` (MFN orders only) |
| Direct HTTP Webhooks | Not Supported | Uses authorized polling / scheduled reconciliation |

---

## 2. Regional Endpoints

- **India (`IN`) / Europe (`EU`):** `https://sellingpartnerapi-eu.amazon.com` (India Marketplace ID: `A21TJRUUN4KGV`)
- **North America (`NA`):** `https://sellingpartnerapi-na.amazon.com`
- **Far East (`FE`):** `https://sellingpartnerapi-fe.amazon.com`

---

## 3. FBA (`AFN`) vs Seller-Fulfilled (`MFN`) Inventory Rules

- **`MFN` (Merchant Fulfilled Network):** Orders reserve and deduct stock from the channel account's `defaultLocationId` warehouse using `executeStockMutationInTx` and `OrderReservation`.
- **`AFN` (Fulfillment by Amazon):** Orders are imported for OMS visibility and financial reporting (`allocatedLocationId: null`, `fulfilmentChannel: 'AFN'`) and **never** deduct seller warehouse stock.

---

## 4. Security & Data Protection

- Credentials (`lwaClientId`, `lwaClientSecret`, `lwaRefreshToken`) are encrypted at rest with **AES-256-GCM** using per-record 96-bit nonces and AAD (`organization_id:channel_id:key_version`), and redacted from all logs and API responses.
- LWA access tokens are cached only in process memory with expiry buffer and invalidated immediately on `401`/`403` or credential rotation/revocation.
- Buyer PII is minimized/masked on ingestion; all outbound requests pass through `safeChannelFetch` (SSRF + DNS-rebinding protection).
