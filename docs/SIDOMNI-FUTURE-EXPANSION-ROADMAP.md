# SidOmni — Master Future Expansion Roadmap (Phases 12–18)

**Last Updated:** 2026-12-19  
**Baseline:** Phase 10.5.3 / Phase 11 (`b3223a5e502f24c9499498ae90c56bde3e57eb28`)  
**Brand & UI Standard:** Strictly preserve SidOmni name, logo, Graphite & Neo Mint palette ([design.md](./design.md)), Geist typography, WCAG 2.2 AA, and light/dark responsive layouts (`1920px`, `1440px`, `1366px`, `1024px`, `768px`, `390px`).

> **Governance Rule:** Future phases in this roadmap are **proposals only**. No future feature may be implemented without an approved specification (`docs/features/<FEATURE-ID>-<FEATURE-NAME>.md`), dedicated feature branch, tests, and explicit owner approval. Do not delay `v1.0.0` by implementing unapproved future modules.

---

## 1. Prioritization & Sequencing

- **P0:** Release-blocking requirements, security, and data integrity.
- **P1:** High-value business operational improvements.
- **P2:** Scaling, efficiency, and optimization.
- **P3:** Optional or strategic long-term expansion.

| Phase | Scope | Priority | Target Trigger |
|---|---|---|---|
| **Phase 11 (Current)** | Staging, release readiness, DR drills, verified marketplace onboarding | **P0** | Immediate pre-`v1.0.0` gate |
| **Phase 12** | Advanced Shipping, Fulfillment, Returns & Marketplace Ops (`F12-01`..`F12-06`) | **P1 (HIGH)** | Post-`v1.0.0` operational scaling |
| **Phase 13** | Advanced Retail POS, CRM & Purchasing (`F13-01`..`F13-07`) | **P1 (HIGH)** | Store & supplier expansion |
| **Phase 14** | Advanced Inventory, WMS & PIM (`F14-01`..`F14-07`) | **P1–P2** | Multi-warehouse & SKU growth |
| **Phase 15** | Omnichannel, D2C & B2B Expansion (`F15-01`..`F15-06`) | **P1–P2** | D2C / wholesale / franchise growth |
| **Phase 16** | Advanced Finance & GST Automation (`F16-01`..`F16-06`) | **P1–P2** | Accounting & statutory scale |
| **Phase 17** | Automation, AI, Analytics & Mobile (`F17-01`..`F17-06`) | **P2–P3** | Operational leverage |
| **Phase 18** | Enterprise Platform & Future Ecosystem (`F18-01`..`F18-05`) | **P3 (OPTIONAL)** | Strategic multi-org SaaS |

---

## 2. Phase 12 — Advanced Shipping, Fulfillment & Returns (`HIGH`)

| Feature ID | Title | Key Capabilities & Non-Negotiable Invariants |
|---|---|---|
| **F12-01** | Courier & Shipping Integrations | Authorized Shiprocket / direct courier APIs: serviceability, rate comparison, booking, AWB, labels, manifests, pickup, tracking, cancellation, reverse pickup, freight reconciliation. Duplicate booking prevention + signed webhook verification. |
| **F12-02** | Advanced Fulfillment Centre | Bulk allocation, bulk/batch picking, pick lists, packing stations, dispatch queues, barcode verification, partial shipments, order-priority rules, SLA tracking, exceptions. Never dispatch without valid reservation & authorization. |
| **F12-03** | Returns & RTO Management | Extend existing `/orders/returns`: RMA authorization, reverse logistics, return reasons, QC inspection, evidence, restock vs damaged classification, exchanges, replacements, partial refunds, credit notes. Prevent duplicate refunds & stock restoration. |
| **F12-04** | Marketplace Operations Centre | Unified exception workspace: failed syncs, unmapped SKUs, listing errors, stock push failures, missing orders, shipment/cancellation exceptions, settlement discrepancies, credential expiry, reconnect, DLQ resolution (permanent vs transient). |
| **F12-05** | COD & NDR Management | COD tracking, COD remittance reconciliation, Non-Delivery Reports (NDR), failure reasons, reattempt workflows, RTO risk monitoring, customer follow-up queues. |
| **F12-06** | Customer Communication Centre | Approved Email, SMS, WhatsApp Business transactional order/delivery/return updates & support cases. Enforce consent, preferences, rate limits, delivery logs; zero unsolicited messaging. |

---

## 3. Phase 13 — Advanced Retail POS, CRM & Purchasing (`HIGH`)

| Feature ID | Title | Key Capabilities & Non-Negotiable Invariants |
|---|---|---|
| **F13-01** | Professional Retail POS Capabilities | Extend `/pos`: hold/resume bills, multiple pending bills, cash drawer in/out, cashier shifts & handover, discount approvals, sales returns/exchanges, custom receipts, thermal printer & barcode labels, cashier/store reports. Preserve GST, payment totals & stock deduction. |
| **F13-02** | Customer Relationship Management (CRM) | Extend `/orders/customers`: Customer 360, purchase/return/channel history, addresses, groups/segments/tags, support tickets, deduplication, consent management. Protect PII under RLS & RBAC. |
| **F13-03** | Advanced Supplier Management | Extend `/purchasing`: supplier master, supplier-SKU mapping, price lists, MOQs, lead times, payment terms, RFQs, quotation comparison, requisitions, approvals, supplier quality/performance, 3-way PO/GRN/invoice matching. |
| **F13-04** | Pricing & Promotions | Store/marketplace/wholesale/customer-group price lists, scheduled pricing, %/fixed/qty discounts, coupons, bundle promos, margin guardrails, discount approval. Preserve historical invoices & tax calculations. |
| **F13-05** | Loyalty & Store Credit | Reward points, tiers, store credit, gift cards, expiry, redemption, immutable ledger history, double-spend prevention, reversal approvals. |
| **F13-06** | Payment Gateway Integrations | Authorized Razorpay / Cashfree / PhonePe PG: dynamic UPI QR, payment links, verified callbacks, terminal integration, reconciliation, refunds. Never store PAN/PIN/CVV; strictly distinguish manual vs gateway-verified/pending/failed/refunded. |
| **F13-07** | Optional Offline POS | Encrypted local storage, expiring authorization, offline tx IDs, safe sync, conflict resolution, duplicate prevention, inventory consistency boundaries. Never sacrifice stock integrity. |

---

## 4. Phase 14 — Advanced Inventory, WMS & PIM (`HIGH TO MEDIUM`)

| Feature ID | Title | Key Capabilities & Non-Negotiable Invariants |
|---|---|---|
| **F14-01** | Intelligent Replenishment Planning | SKU reorder levels, location min/max & safety stock, lead times, suggested POs & transfers, stockout/overstock alerts, slow-moving reports. Require human approval before commitments. |
| **F14-02** | Stocktake & Cycle Counting | Extend `/wms` cycle counts: scheduled counts, blind counting, barcode counting, location counts, variance reports, recounts, approval-gated adjustments producing auditable `inventory_movements`. |
| **F14-03** | Advanced Warehouse Management | Zones, aisles, racks, shelves, bins, putaway, bin transfers, batch/wave picking, packing stations, inter-warehouse in-transit inventory & receipt verification. |
| **F14-04** | Batch, Serial Number & Expiry Management | Optional per-category batch/lot/serial/IMEI tracking, mfg/expiry dates, warranty, FIFO/FEFO picking, quarantine, recall traceability. Never retroactively alter historical COGS. |
| **F14-05** | Advanced Product Information Management (PIM) | Extend `/catalogue`: category attribute templates, specs, size/color matrices, media galleries, SEO, marketplace attributes, completeness scores, bulk edit, barcode/QR labels, listing readiness. |
| **F14-06** | Bundles, Kits & Light Assembly | Extend existing bundle components: BOM, kit assembly/disassembly work orders, component availability, bundle profitability. Prevent double-counting finished kits & components. |
| **F14-07** | Quality Management | Incoming goods inspection, checklists, defect classification, evidence, supplier claims, CAPA, quarantine management (quarantined stock excluded from sellable inventory). |

---

## 5. Phase 15 — Omnichannel, D2C & B2B Expansion (`HIGH TO MEDIUM`)

| Feature ID | Title | Key Capabilities & Non-Negotiable Invariants |
|---|---|---|
| **F15-01** | Shopify & WooCommerce | Complete authorized product/variant/order/inventory/customer/fulfillment/return/webhook sync, connection health & credential rotation. |
| **F15-02** | Custom Website Integration | Versioned integration API, catalogue/inventory/order/shipment APIs, webhooks, scoped API keys, sandbox, rate limiting. |
| **F15-03** | Additional Marketplace Integrations | Evaluate ONDC (authorized participants), Myntra, AJIO, Snapdeal, JioMart, IndiaMART; classify official API vs file-based vs partner vs unsupported. Never simulate connectivity. |
| **F15-04** | B2B & Wholesale Management | Business portal, dealer/distributor accounts, wholesale price lists, MOQs, bulk orders, quotations, proforma invoices, PO conversion, credit-limit approvals, payment terms, sales rep assignment. |
| **F15-05** | D2C Storefront Expansion | Optional branded storefront / headless integration backed by SidOmni inventory & OMS source of truth. |
| **F15-06** | Franchise & Multi-Brand Operations | Multi-brand, franchise locations, dealer portals, branch stock, central purchasing, inter-branch transfers, location pricing, scoped org admin with strict legal-entity/tenant isolation. |

---

## 6. Phase 16 — Advanced Finance & GST Automation (`HIGH TO MEDIUM`)

| Feature ID | Title | Key Capabilities & Non-Negotiable Invariants |
|---|---|---|
| **F16-01** | Advanced Marketplace Settlement Reconciliation | Extend `/finance`: automated match suggestions, multi-settlement per order, detailed fee/TCS/TDS/ad/refund breakdowns, unmatched queue, payout aging, approval gates. Preserve HMAC previewToken. |
| **F16-02** | Accounting Software Integrations | TallyPrime, Zoho Books, Busy Accounting exports/sync (sales, purchase, payments, receivables, payables, CNs, settlements, stock valuation, GST summaries). Requires finance-owner mapping approval. |
| **F16-03** | Advanced GST Compliance Capabilities | GST rate governance, HSN/SAC, GSTIN validation, GSTR reconciliation, e-Invoicing/IRN, e-Way Bill where legally applicable. Requires tax-professional review; never fabricate statutory compliance. |
| **F16-04** | Bank Reconciliation | Bank statement imports, read-only authorized feeds, transaction mapping, marketplace payout & POS deposit matching, unmatched queue. Never initiate banking transactions without explicit authorization. |
| **F16-05** | Advanced Profitability Analytics | SKU/channel/brand/store/warehouse profitability, contribution margin, fee/shipping/return/ad/discount cost attribution, receivable/payable aging. Distinguish estimated vs confirmed values. |
| **F16-06** | Optional Multi-Currency Finance | Currency minor units, FX rates, multicurrency invoices, conversion history, jurisdiction tax config, legal-entity separation while preserving India-first baseline. |

---

## 7. Phase 17 — Automation, AI, Analytics & Mobile (`MEDIUM TO FUTURE`)

| Feature ID | Title | Key Capabilities & Non-Negotiable Invariants |
|---|---|---|
| **F17-01** | Intelligent Alert & Action Centre | Configurable alerts (low stock, expiring reservations, delayed shipments, sync failures, credential expiry, settlement variances, worker/backup failures) with severity, role, record link, deduplication. |
| **F17-02** | Business Workflow Automation | Rule-based routing, allocation suggestions, reorders, approvals, scheduled reports, escalations with dry-run, versioning, logs, rate limits, kill switch. No unapproved autonomous refunds/financial/inventory/price writes. |
| **F17-03** | Demand Forecasting | Statistical/ML SKU & channel demand forecasts, seasonality, stockout risk, lead-time analysis, backtesting & confidence intervals. Never invent historical data. |
| **F17-04** | Mobile Application & PWA | High-value mobile workflows: warehouse barcode scanning, stocktake, GRN, pick/pack, mobile POS, owner/store executive snapshots. |
| **F17-05** | SidOmni AI Assistant | Read-only natural-language business queries, report summaries, exception explanations, import mapping suggestions. Strictly read-only by default; zero cross-tenant access; write proposals require standard RBAC/MFA approval. |
| **F17-06** | Advanced Business Intelligence | Custom/saved/scheduled reports, role dashboards, comparative India FY analytics, exportable BI, preserving URL filter contract and org-wide vs filtered labels. |

---

## 8. Phase 18 — Enterprise Platform & Future Ecosystem (`OPTIONAL / STRATEGIC`)

| Feature ID | Title | Key Capabilities & Non-Negotiable Invariants |
|---|---|---|
| **F18-01** | SaaS-Ready Modular Platform | Org onboarding, plans, module entitlements, server-enforced feature flags, quotas, trials, subscription billing (disabled until commercial model approved). |
| **F18-02** | Integration Ecosystem | Integration marketplace, partner apps, developer portal, SDK, scoped API access, webhook management, sandbox. |
| **F18-03** | Enterprise Administration & Identity | Enterprise SSO, delegated admins, approval hierarchies, configurable policies, data retention, audit exports, preserving MFA & RLS. |
| **F18-04** | Enterprise Performance & Scalability | Measured bottleneck optimization: distributed caching, search indexing, read replicas, worker/queue isolation, horizontal scaling, observability. |
| **F18-05** | Long-Term Specialized Modules | Optional business-case proposals only: manufacturing, production, advanced BOM, consignment, subscriptions, repair/service, warranty, international commerce. |

---

## 9. Future Navigation Evolution Rule

The sidebar may evolve into the 13 logical groups (`Executive Command Centre`, `Sales and Orders`, `Retail`, `Product Management`, `Inventory`, `Warehouse`, `Purchasing and Suppliers`, `Customers`, `Sales Channels`, `Finance and GST`, `Business Intelligence`, `Automation`, `Administration`) **only as modules are approved, implemented, and authorized for the user's role**. Empty or nonfunctional navigation items are strictly forbidden.
