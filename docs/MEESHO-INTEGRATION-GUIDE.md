# SidOmni — Meesho File-Based Integration Guide

**Platform Code:** `MEESHO`  
**Integration Mode:** `FILE_BASED` (or `API_ACCESS_PENDING` if partner API enablement is requested)  
**Adapter:** `packages/channel-adapters/src/adapters/meesho.adapter.ts`

---

## 1. Official API Availability & Policy

Meesho does **not** provide a public, self-serve Seller API developer portal for individual sellers. Official API bridges are restricted to approved enterprise/ERP partners via Meesho supplier support.

In accordance with SidOmni security and compliance rules:
- SidOmni **never** scrapes the Meesho Supplier Panel (`supplier.meesho.com`), automates logins, or bypasses access controls.
- Meesho accounts default to **`FILE_BASED`** status (or **`API_ACCESS_PENDING`** if partner approval is in progress) and are **never** falsely displayed as `CONNECTED` to a live API.

---

## 2. Supported File-Based Workflows

1. **Orders & Shipments/Cancellations/Returns CSV Import:**
   - Preview endpoint: `POST /api/v1/channels/accounts/:accountId/meesho/preview`
   - Apply endpoint: `POST /api/v1/channels/accounts/:accountId/meesho/imports/:importId/apply`
   - Supports standard Meesho Supplier Panel columns (`Sub Order No`, `SKU`, `Product Name`, `Quantity`, `Supplier Listed Price (Incl. GST)`, `Supplier Discounted Price (Incl. GST)`, `Reason for Credit Entry`, `Order Date`, `Customer State`, `AWB Number`, `Courier Partner`).
   - Enforces SHA-256 file-hash duplicate detection (`DUPLICATE_FILE`), per-row order deduplication, SKU mapping lookup, and atomic OMS ingestion (`ingestNormalizedChannelOrderInTx`).
2. **Catalogue / SKU Mapping CSV Import:**
   - Maps Meesho `SKU` to SidOmni `Master SKU`; unmapped SKUs are routed to `UNMAPPED_CATALOGUE_SKU` in the exception queue for explicit operator review.
3. **Formula-Sanitized CSV Exports:**
   - Export endpoint: `GET /api/v1/channels/accounts/:accountId/meesho/export?type=inventory|catalogue`
   - Neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`) via `sanitizeSpreadsheetCell`.
4. **Import History & Audit Trail:**
   - Stored in `channel_file_imports` (protected by `FORCE ROW LEVEL SECURITY`) and logged in `audit_logs`.
