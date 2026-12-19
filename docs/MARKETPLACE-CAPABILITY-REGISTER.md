# SidOmni — Marketplace Capability & External Dependency Register (Phase 10.5.3)

**Date:** 2026-12-19  
**Policy:** No simulated live marketplace connectivity; unverified external capabilities are explicitly marked `Externally gated`.

---

| Platform | Capability | Implementation & Internal Verification | External Dependency / Gate | Classification |
|---|---|---|---|---|
| **Amazon (SP-API)** | Seller Onboarding, AES-256-GCM Credentials, Rotate Key / Revoke (credential-aware), SSRF Allowlist | `channels.service.ts`, `channels/page.tsx` | None for internal credential vault | **Verified and passed** |
| **Amazon (SP-API)** | Live Connection Test, Order Pull, Catalogue Pull, Inventory Push, Tracking Push | Adapter contract + preflight + dead-letter blocking (`phase10-3-defects.test.ts`) | Live Seller Central LWA `client_id`, `client_secret`, `refresh_token` | **Externally gated** |
| **Amazon (SP-API)** | Settlement CSV/XLSX Templates, Preview & Validate, HMAC `previewToken`, Reconciliation | `finance.service.ts` (`GET /finance/settlements/template?platform=AMAZON`), `settlement-preview.test.ts` | Live Seller Central V2 export format confirmation | **Verified and passed** |
| **Flipkart (Seller API)** | Seller Onboarding, AES-256-GCM Credentials, Rotate Key / Revoke (credential-aware), SSRF Allowlist | `channels.service.ts`, `channels/page.tsx` | None for internal credential vault | **Verified and passed** |
| **Flipkart (Seller API)** | Live OAuth2 Connection Test, Order Pull, Catalogue Pull, Inventory Push, Dispatch | Adapter contract + preflight + dead-letter blocking | Live Flipkart Seller API `appId` / `appSecret` & OAuth approval | **Externally gated** |
| **Flipkart (Seller API)** | Settlement CSV/XLSX Templates, Preview & Validate, HMAC `previewToken`, Reconciliation | `finance.service.ts` (`GET /finance/settlements/template?platform=FLIPKART`), `settlement-preview.test.ts` | Live Flipkart Seller Hub export format confirmation | **Verified and passed** |
| **Meesho (File-Based)** | `FILE_BASED` Account Mode & Blocking Unsupported API Sync / Dead-Letter Retry | `evaluateSyncPreflight` (`409 Conflict`, `PERMANENT_CONFIG`), `channels/page.tsx` | Official Meesho Partner API (if ever granted) | **Verified and passed** |
| **Meesho (File-Based)** | CSV/XLSX Templates, Preview, Duplicate-File Prevention, Import History, Catalogue/SKU Mapping, Inventory, Shipments, Cancellations, Returns | `channels.service.ts`, `phase10-5-meesho-xlsx.test.ts`, `channels/page.tsx` | Real redacted Meesho Supplier Panel export files for live-format UAT | **Verified and passed** *(Live portal files Externally gated)* |
| **Meesho (File-Based)** | Meesho-Specific Settlement CSV/XLSX Templates (`MSH-SUB-9001001`) & Reconciliation Navigation | `finance.service.ts` (`GET /finance/settlements/template?platform=MEESHO`), `channels/page.tsx` -> `/finance?tab=settlements&channelCode=MEESHO` | Real redacted Meesho payment sheet for live-format UAT | **Verified and passed** |
| **Shopify / WooCommerce / Custom Web** | Webhook HMAC Verification, Encrypted Credentials, Sync & Preflight | `channels.service.ts`, `channels-webhooks.controller.ts` | Store domain & API access token | **Externally gated** *(Internal Verified and passed)* |
