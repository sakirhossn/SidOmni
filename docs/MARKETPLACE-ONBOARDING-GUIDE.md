# SidOmni — Marketplace Onboarding & Production Readiness Guide

**Last Updated:** 2026-12-19  
**Reference:** [MARKETPLACE-CAPABILITY-REGISTER.md](./MARKETPLACE-CAPABILITY-REGISTER.md)

---

## 1. Amazon SP-API (India)
1. **Prerequisites:** Approved Amazon Selling Partner API developer/app registration with LWA `Client ID`, `Client Secret`, and seller `Refresh Token` (`A21TJRUUN4KGV` for India).
2. **Onboarding in SidOmni:** Navigate to **Sales Channels → Connect Account → Amazon (SP-API)** (requires `ORG_OWNER` / `ADMIN` + fresh TOTP step-up `<= 10 min`). Credentials are encrypted with AES-256-GCM + AAD (`org:channel:key_version`).
3. **Verification:** Click **Test Connection** (`POST /api/v1/channels/accounts/:id/verify`). Sync actions remain blocked (`409 Conflict`) until live verification transitions the account to `CONNECTED`.
4. **SKU Mapping & Operations:** Map ASIN/Seller SKU to SidOmni `masterSku`, then enable Order Pull, Catalogue Pull, Inventory Push, and Settlement CSV/XLSX reconciliation (`GET /finance/settlements/template?platform=AMAZON`).

## 2. Flipkart Seller API
1. **Prerequisites:** Registered Flipkart Seller API `App ID` and `App Secret` + authorized seller OAuth consent.
2. **Onboarding & Verification:** Connect via **Sales Channels → Flipkart (Seller API)**, run **Test Connection**, map Flipkart SKU/FSN to SidOmni `masterSku`, and reconcile settlements using the Flipkart template (`OD...` order IDs).

## 3. Meesho (Official File-Based Integration)
1. **Mode:** `FILE_BASED` (no portal scraping; API sync/retry is permanently blocked with `PERMANENT_CONFIG`).
2. **Workflow:** Download official CSV/XLSX sheets from Meesho Supplier Panel (Orders, Catalogue, Inventory, Shipments, Cancellations, Returns) or SidOmni's templates in **Sales Channels → Meesho Hub**. Always run **Preview & Validate** before applying.
3. **Settlements:** Click **Settlement Reconciliation →** to open `/finance?tab=settlements&channelCode=MEESHO` and use the Meesho-specific template (`MSH-SUB-9001001`).
4. **Pending External UAT:** Real redacted Meesho Supplier Panel files must be tested with the owner before claiming raw-export header compatibility.
