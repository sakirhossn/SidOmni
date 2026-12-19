# SidOmni — Phase 11 Staging & Production Release Readiness Report

**Date:** 2026-12-19  
**Baseline Commit:** `b3223a5e502f24c9499498ae90c56bde3e57eb28`  
**GitHub Actions Run:** https://github.com/sakirhossn/SidOmni/actions/runs/50479736521 (**8/8** jobs `success`)  
**Release Status:** **CODE FROZEN — READY FOR STAGING PROVISIONING** *(v1.0.0 not tagged; production deployment blocked pending owner approval)*

---

## 1. Comprehensive Existing-Module Audit

| Module | Classification | Verified Evidence | Remaining Gap / Gate |
|---|---|---|---|
| Overview & Executive Command Centre | `VERIFIED_EXISTING` | `overview/page.tsx`, clickable charts, URL-filter contract, no fabricated trends | None |
| Catalogue & Product Variants | `VERIFIED_EXISTING` | `catalogue.service.ts`, variants, barcodes, bundles, private media | None |
| Orders & Order Fulfillment | `VERIFIED_EXISTING` | `orders.service.ts`, allocation, reservation, shipments, invoices | None |
| Customers | `VERIFIED_EXISTING` | `orders.controller.ts`, `orders/customers/page.tsx`, walk-in POS | Future CRM (`F13-02`) |
| Retail POS | `VERIFIED_EXISTING` | `pos-payment.ts`, `pos.service.ts`, GST, split payments, mandatory UPI/Card ref, idempotency | Gateway PG (`F13-06`) optional |
| Inventory & Stock Movements | `VERIFIED_EXISTING` | Append-only `inventory_movements`, weighted avg, `FOR UPDATE` locking | None |
| Warehouses, Locations & WMS | `VERIFIED_EXISTING` | `locations.service.ts`, `wms.service.ts`, pick lists, cycle counts | Advanced WMS (`F14-03`) future |
| Purchasing & Suppliers | `VERIFIED_EXISTING` | `purchasing.service.ts`, PO, GRN, QC, supplier invoices/payments | RFQ/3-way match (`F13-03`) future |
| Returns & RTO | `VERIFIED_EXISTING` | Restock vs damaged split, mixed-rate GST credit notes | Reverse pickup (`F12-03`) future |
| Marketplace Integrations (Amazon/Flipkart/Shopify/Woo) | `EXTERNALLY_GATED` | Encrypted credentials, SSRF allowlists, preflight, DLQ blocking | Live seller credentials |
| Meesho File-Based Workflows | `VERIFIED_EXISTING` | CSV/XLSX preview, validation, duplicate block, templates, imports | Real Supplier Panel files for UAT |
| Import & Export | `VERIFIED_EXISTING` | Magic-byte XLSX bounds, CSV formula neutralization | None |
| Finance, GST & Analytics | `VERIFIED_EXISTING` | Historical COGS, platform settlement CSV/XLSX templates, HMAC `previewToken` | Tally/Zoho (`F16-02`) future |
| Organization Settings & Admin | `VERIFIED_EXISTING` | `settings.service.ts`, `admin.controller.ts`, last-owner protection | None |
| Auth, MFA, RBAC & Audit Logs | `VERIFIED_EXISTING` | Supabase ES256/JWKS, TOTP MFA (`aal2`), step-up, `FORCE RLS` | None |
| Background Worker | `VERIFIED_EXISTING` | `pg-boss` worker, lease recovery, heartbeats | Staging uptime verification |
| Backup & Disaster Recovery | `EXTERNALLY_GATED` | Local logical drill passed (`verify-backup-restore-drill.mjs`) | Staging physical PITR & storage restore |

---

## 2. Environment Separation & Production Readiness

- **4 Isolated Environments:** Local Dev, Automated Testing (CI), Staging, Production — separate DBs, secrets, `PRIVATE_STORAGE_DIR`, Supabase projects, and marketplace credentials.
- **No Local Dependencies in Production:** Production runs containerized `web`, `api`, and `worker` behind a TLS reverse proxy — never a temporary Cloudflare tunnel or local workstation.
- **HS256 Isolation:** `SUPABASE_USE_LEGACY_HS256=true` is restricted strictly to automated unit/E2E test harnesses; staging and production enforce `SUPABASE_USE_LEGACY_HS256=false` (ES256/RS256 JWKS).
