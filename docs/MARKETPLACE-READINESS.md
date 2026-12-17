# SidOmni — Marketplace & Channel Readiness Assessment

**Last Updated:** 2026-12-17  
**Baseline Commit:** `bf38887b6c7142d6b54626d44984f5ca3904bc10`  

> **Important Disclosure:** Automated channel tests (`verify-phase04-channels.mjs`, `verify-phase05-marketplaces.mjs`) verify adapter logic, SSRF allowlists, encryption, idempotency, and worker recovery against **simulated/mocked** responses. Simulated tests do **not** constitute live marketplace API verification.

---

## Readiness Matrix

| Channel / Integration | Current Status | Verification Evidence | Live Credential Requirements | Website Required? |
|---|---|---|---|---|
| **Amazon SP-API (India)** | **Adapter Ready (Simulated Verified)** | `verify-phase05-marketplaces.mjs` (LWA OAuth, MFN/AFN, unmapped SKU queue, inventory push, `AUTH_EXPIRED`) | LWA `clientId`, `clientSecret`, `refreshToken`, `sellerId`, `marketplaceId` (`A21TJRUUN4KGV` for IN) | No |
| **Flipkart Seller API** | **Adapter Ready (Simulated Verified)** | `verify-phase05-marketplaces.mjs` (OAuth, order pull, SKU mapping, inventory push) | Flipkart App `clientId`, `clientSecret`, `refreshToken` / OAuth grant | No |
| **Meesho (File-Based)** | **Production Ready (Synthetic File Verified)** | `verify-phase05-marketplaces.mjs`, `verify-phase07_1.mjs`, `phase07-authenticated.spec.ts` | None (uses Meesho Order & Settlement CSV/XLSX exports with duplicate, invalid-row, & formula-injection guards; *Limitation:* tested with synthetic representative files as real seller portal exports were unavailable) | No |
| **Local Shop POS** | **Production Ready** | `verify-phase06_1.mjs` (20/20), `seed-uat.mjs` | None (register, shift float, Cash/UPI/Card-Ref checkout, instant stock deduction & GST invoice) | No |
| **Shopify** | **Optional Future Expansion** | `verify-phase05-marketplaces.mjs` (ID normalization, partial fulfilment, virtual-kit cancel) | Shop domain + Admin API access token (only if owner launches a Shopify store later) | Optional |
| **WooCommerce / Custom Web** | **Optional Future Expansion** | `channel-adapters.test.ts` (Zod validation & SSRF allowlists) | Store URL + REST Consumer Key/Secret (only if owner launches a website later) | Optional |

---

## Pre-Live Activation Steps (When Owner Provides Live Credentials)

1. Navigate to **Sales Channels → Connect Channel** in SidOmni.
2. Select **Amazon** or **Flipkart** (endpoints are strictly allowlisted to official Amazon/Flipkart domains).
3. Enter seller credentials (stored encrypted at rest with `CREDENTIALS_ENCRYPTION_KEY_V1` AES-256-GCM).
4. Click **Verify Connection**, map any unmapped marketplace SKUs to internal `masterSku` records, and enable scheduled sync.
5. For **Meesho**, upload Order and Settlement CSV/XLSX files directly under **Imports** and **Finance → Settlements**—no API credentials are required.
