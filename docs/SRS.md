# SidOmni — Software Requirements Specification (SRS)

**Version:** 1.0  
**Status:** Proposed (Phase 00)  
**Product:** SidOmni — Unified Omnichannel Commerce Management System  
**Tagline:** One Platform. Every Channel.

---

## 1. Purpose and Scope

SidOmni centralizes omnichannel commerce operations—catalogue, inventory, orders, fulfilment, returns, purchasing, point of sale (POS), GST/finance, analytics, and administration—for online marketplaces, owned websites, physical retail stores, and wholesale/direct orders.

- **Initial Target:** Internal single-business operations with a **multi-tenant-ready architecture** (`organization_id` isolation + PostgreSQL Row-Level Security from day one).
- **Authoritative References:** [MASTER-SPECIFICATION.md](./MASTER-SPECIFICATION.md), [design.md](./design.md).

---

## 2. User Personas & Roles

| Role | Primary Responsibilities | Scope |
|---|---|---|
| **Super Admin / Owner** | Organization setup, GSTINs, billing/security settings, user & role administration, API credentials, backups | Organization-wide (MFA mandatory) |
| **Operations Manager** | Order exceptions, channel sync monitoring, supplier POs, stock transfers, reconciliation | Assigned warehouses & channels |
| **Catalogue & Listing Manager** | Master SKUs, variants, bundles, HSN/GST, channel mappings, bulk imports/exports | Organization catalogue & channels |
| **Warehouse / Fulfilment Staff** | Picking, packing, barcode scanning, shipment dispatch, goods receipt, QC, physical counts | Assigned warehouse(s) only |
| **POS Cashier / Store Associate** | Barcode billing, cash/UPI/card recording, register open/close, store returns | Assigned retail store(s) only |
| **Finance & Accounts** | Sales/purchase invoices, credit notes, marketplace settlement reconciliation, GST/TDS/TCS reports | Organization finance (read/export + reconciliation) |
| **Viewer / Auditor** | Read-only dashboards, reports, audit log inspection | Assigned scope (no mutations) |

---

## 3. Functional Requirements

### FR-01: Dashboard & Action Queue
- Display KPIs: total orders, net sales (INR, tabular numerals), pending dispatch, low-stock alerts, returns/RTO rate, channel performance, contribution profitability, and settlement exceptions.
- Show per-channel last successful synchronization timestamp and health state (`healthy`, `degraded`, `failed`, `disconnected`).
- Provide an actionable exception queue (unmapped SKUs, failed sync jobs, oversell warnings, settlement mismatches).

### FR-02: Order Management System (OMS)
- Ingest unified orders from Amazon, Flipkart, Meesho (API or structured CSV/Excel), Shopify, WooCommerce, custom websites, POS, and wholesale/manual entry.
- Enforce idempotency (`organization_id + channel_id + external_order_id`) to prevent duplicate order ingestion or double inventory deduction.
- Support order validation, master SKU mapping, transactional stock reservation, partial shipments, cancellations, GST invoice generation, packing slips, shipping labels, tracking updates, and exception queues.

### FR-03: Product Information Management (PIM)
- Maintain a master product catalogue with categories, brands, variants, unique master SKUs, barcodes (EAN/UPC/Code128), images, HSN codes, GST slabs, dimensions, weight, purchase/selling prices, and supplier links.
- Maintain separate `channel_listings` records mapping external marketplace SKUs/listing IDs to master SKUs.
- Support product bundles/kits (deducting component SKUs atomically on order reservation/dispatch) and bulk CSV/Excel import/export with formula-injection sanitization.

### FR-04: Inventory Management
- Track stock states per SKU per location: `physical`, `available`, `reserved`, `damaged`, `in_transit`, and `marketplace_fulfilled` (e.g., FBA/FBF).
- Maintain an **append-only `inventory_movements` ledger** for all stock changes (reservation, release, dispatch, return restock, damage, transfer, adjustment, count reconciliation).
- Enforce transactional row-level locking (`SELECT ... FOR UPDATE`) on stock balances; prevent unauthorized negative available stock.
- Support reorder levels, safety stock buffers, channel stock allocation rules, and inventory valuation (weighted average / FIFO).

### FR-05: Warehouse Management (WMS)
- Manage warehouses, zones, and bins.
- Support barcode-driven picking lists, packing verification, shipment dispatch, Goods Receipt Notes (GRN), QC pass/fail, damaged stock quarantine, and cycle counting.

### FR-06: Point of Sale (POS)
- Provide fast keyboard- and barcode-scanner-friendly billing UI for physical retail locations.
- Support cart management, line/bill discounts, split/single payment recording (Cash, UPI reference, Card reference — **never** storing raw card PAN or CVV), GST thermal/A4 receipts, register session open/close, daily Z-report closing, and store returns.
- Offline POS mode is deferred unless explicit conflict-resolution and signed local-queue synchronization are implemented and verified.

### FR-07: Purchase & Supplier Management
- Manage suppliers, Purchase Orders (PO), GRNs, purchase invoices, supplier payments, purchase returns, payable balances, and low-stock reorder suggestions.

### FR-08: Shipping & Fulfilment
- Distinguish marketplace-managed fulfilment (FBA/FBF) from seller-managed fulfilment.
- Support shipping provider adapters, AWB/tracking numbers, label generation/fetching, delivery status tracking, RTO (Return to Origin) workflows, and shipment exceptions.

### FR-09: Returns & Refunds
- Track customer returns and RTOs, return reasons, inspection outcomes (restockable vs. damaged), restock approval into inventory ledger, replacement orders, refund status, and return-related fees.

### FR-10: Finance & GST
- Store all monetary values as **integer minor currency units (`BIGINT` paise)** or exact `DECIMAL(18,4)` — never floating-point.
- Track sales invoices, credit notes, purchase expenses, marketplace commissions, shipping fees, ad spend, payment/settlement reconciliation, GST summary (CGST/SGST/IGST by HSN), TDS/TCS records, receivables, channel profitability, and SKU contribution margin.
- Include explicit disclaimer that tax outputs require professional CA/tax-practitioner validation before statutory filing.

### FR-11: Customers
- Maintain customer directory for direct/POS/wholesale orders, customer groups, and purchase history.
- Enforce marketplace PII restrictions (e.g., Amazon RDT/restricted data retention, masking/purging expired marketplace buyer PII).

### FR-12: Reports & Analytics
- Provide date-range, channel, product, inventory movement, stock ageing, return rate, profitability, purchase, GST, and settlement reports with server-side pagination and background-queued CSV/Excel/PDF exports.

### FR-13: Administration & Audit
- Manage organization settings, multiple GSTINs, warehouses/stores, users, RBAC roles/scopes, marketplace API connections, sync schedules, notification preferences, and immutable audit logs.

---

## 4. Non-Functional Requirements

| Category | Requirement |
|---|---|
| **Security** | OWASP ASVS Level 2 alignment; MFA mandatory for admins; deny-by-default RBAC; PostgreSQL RLS; AES-256-GCM envelope encryption for marketplace tokens; CSP, HSTS, strict CORS, rate limiting, audit logging. |
| **Performance** | Server-side pagination for all tables; indexed queries; zero N+1 queries; background jobs for imports/exports/syncs; p95 API read < 300ms under normal load. |
| **Reliability** | PostgreSQL-backed durable job queue (`pg-boss` or custom transactional outbox/job table); idempotent webhooks & sync cursors; dead-letter queue with manual retry; graceful shutdown. |
| **Accessibility** | WCAG 2.2 AA compliance; full keyboard navigation; visible focus rings (`#059669` / `#34D399`); status never conveyed by colour alone; reduced motion respected. |
| **Responsive UI** | Desktop (`≥1280px`), laptop/tablet (`768px–1279px`), mobile (`<768px`, 44px touch targets, drawer nav, no hidden critical actions). |
| **Data Integrity** | ACID transactions for inventory & finance; append-only inventory & audit ledgers; integer paise / fixed-point decimals. |
