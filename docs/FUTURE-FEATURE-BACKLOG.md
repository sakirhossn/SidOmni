# SidOmni — Prioritized Future Feature Backlog (43 Capabilities)

**Last Updated:** 2026-12-19  
**Baseline:** `b3223a5e502f24c9499498ae90c56bde3e57eb28`  
**Status Legend:** `PROPOSED` | `DISCOVERY` | `APPROVED` | `VERIFIED_EXISTING` | `PARTIALLY_IMPLEMENTED` | `IN_DEVELOPMENT` | `TESTED_IN_ISOLATION` | `STAGING_PILOT` | `LIVE_VERIFIED` | `EXTERNALLY_GATED` | `DEFERRED` | `REJECTED`

> All 43 future capabilities below are **unapproved proposals** unless explicitly marked `APPROVED` by the owner. Existing v1.0.0 capabilities are noted under *Existing Implementation Evidence* so future phases extend rather than duplicate working code.

---

## Phase 12 — Advanced Shipping, Fulfillment & Returns

| ID | Title | Status | Priority | Existing Implementation Evidence | Functional Gap | Business Justification | Dependencies | Est. Effort | Owner Approval | Target Release | Acceptance Criteria |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **F12-01** | Courier & Shipping Integrations | `PROPOSED` | P1 | Manual shipment & tracking entry in `orders.service.ts` | Live Shiprocket/courier API booking, AWB, labels, pickup, webhooks | Eliminates manual AWB entry & tracks courier SLA | Courier API keys | 3–4 wks | Pending | v1.1 | Idempotent booking, signed webhooks, label PDF |
| **F12-02** | Advanced Fulfillment Centre | `PARTIALLY_IMPLEMENTED` | P1 | Pick lists, scan/pack in `wms.service.ts` (`wms/page.tsx`) | Bulk/batch allocation, wave/batch picking, partial shipments, SLA | Speeds up high-volume warehouse dispatch | F12-01 (optional) | 2–3 wks | Pending | v1.1 | Reservation-enforced dispatch, zero negative stock |
| **F12-03** | Returns & RTO Management | `PARTIALLY_IMPLEMENTED` | P1 | Return creation, restock/damaged split, GST credit notes in `orders.service.ts` | RMA portal, reverse pickup, QC evidence, exchanges, replacements | Reduces return leakage & speeds restock | F12-01 | 2–3 wks | Pending | v1.1 | No duplicate refunds or stock restoration |
| **F12-04** | Marketplace Operations Centre | `PARTIALLY_IMPLEMENTED` | P1 | `channels/page.tsx` exceptions & DLQ preflight | Unified cross-channel ops triage, bulk SKU map, listing/stock errors | Centralizes daily marketplace exception resolution | Existing `channels` | 1–2 wks | Pending | v1.1 | Permanent vs transient classification preserved |
| **F12-05** | COD & NDR Management | `PROPOSED` | P1 | Order payment/channel tracking in `orders` | COD remittance matching, NDR queues, reattempt & RTO risk scoring | Critical for Indian COD e-commerce cashflow | F12-01 | 2 wks | Pending | v1.1 | Accurate COD receivable vs remitted reconciliation |
| **F12-06** | Customer Communication Centre | `PROPOSED` | P1 | `notificationPreferences` in org settings | Email/SMS/WhatsApp transactional templates, consent & delivery logs | Reduces WISMO support tickets | Resend/WABA provider | 2 wks | Pending | v1.2 | Opt-in enforced, rate-limited, full delivery log |

---

## Phase 13 — Advanced Retail POS, CRM & Purchasing

| ID | Title | Status | Priority | Existing Implementation Evidence | Functional Gap | Business Justification | Dependencies | Est. Effort | Owner Approval | Target Release | Acceptance Criteria |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **F13-01** | Professional Retail POS | `PARTIALLY_IMPLEMENTED` | P1 | `pos.service.ts`, `pos/page.tsx` (register sessions, GST, split manual pay, receipts) | Hold/resume bills, cash-in/out, shift handover, POS returns/exchanges, thermal print | Enables busy multi-cashier retail counters | Existing `pos` | 2–3 wks | Pending | v1.2 | Accurate GST, cash variance & stock deduction |
| **F13-02** | Customer Relationship Management | `PARTIALLY_IMPLEMENTED` | P1 | Basic `Customer` CRUD & `/orders/customers` | Customer 360, segments/tags, support tickets, deduplication, consent | Improves repeat purchases & support | F12-06 | 2–3 wks | Pending | v1.2 | PII protected via RBAC/RLS; no unauthorized export |
| **F13-03** | Advanced Supplier Management | `PARTIALLY_IMPLEMENTED` | P1 | `purchasing.service.ts` (suppliers, PO, GRN, QC, supplier invoices/payments) | Supplier SKU price lists, MOQ, RFQ, quotation compare, requisitions, 3-way match | Lowers procurement cost & tracks vendor SLA | Existing `purchasing` | 2–3 wks | Pending | v1.2 | Approval workflow + 3-way match tolerance |
| **F13-04** | Pricing & Promotions | `PROPOSED` | P1 | `sellingPricePaise` + line `discountPaise` | Channel/store/tier price lists, scheduled promos, coupons, margin guardrails | Supports omnichannel campaigns safely | Existing `catalogue` | 2–3 wks | Pending | v1.2 | Historical invoices & tax snapshots immutable |
| **F13-05** | Loyalty & Store Credit | `PROPOSED` | P2 | None | Points, tiers, store credit, gift cards, immutable ledger | Increases retail retention | F13-01, F13-02 | 2 wks | Pending | v1.3 | Double-spend prevented via `FOR UPDATE` ledger |
| **F13-06** | Payment Gateway Integrations | `PROPOSED` | P1 | Manual Cash/UPI/Card Ref validation in `pos-payment.ts` | Razorpay/Cashfree/PhonePe dynamic QR, payment links, verified webhooks | Eliminates manual UTR entry errors at POS | PG merchant KYC | 2–3 wks | Pending | v1.2 | Strict separation of manual vs gateway-verified |
| **F13-07** | Optional Offline POS | `PROPOSED` | P2 | Online-first `sessionStorage` idempotency key | Encrypted offline queue, expiring auth, conflict resolution | Continuity during store internet outages | F13-01 | 3–4 wks | Pending | v1.4 | Zero duplicate checkout or negative stock |

---

## Phase 14 — Advanced Inventory, WMS & PIM

| ID | Title | Status | Priority | Existing Implementation Evidence | Functional Gap | Business Justification | Dependencies | Est. Effort | Owner Approval | Target Release | Acceptance Criteria |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **F14-01** | Intelligent Replenishment Planning | `PARTIALLY_IMPLEMENTED` | P1 | `reorder-suggestions` & `lowStockThresholdDefault` in `purchasing.service.ts` | Location min/max, lead-time math, auto-drafted POs/transfers, slow-mover alerts | Prevents stockouts & dead capital | Existing `inventory` | 2 wks | Pending | v1.3 | Suggestions require approval before commitment |
| **F14-02** | Stocktake & Cycle Counting | `PARTIALLY_IMPLEMENTED` | P1 | `cycle_count_sessions` in `wms.service.ts` | Scheduled blind counts, barcode count UI, recount workflow, variance analytics | Improves inventory accuracy | Existing `wms` | 1–2 wks | Pending | v1.3 | All adjustments write `inventory_movements` |
| **F14-03** | Advanced Warehouse Management | `PARTIALLY_IMPLEMENTED` | P2 | `bins` & inter-warehouse `transfers` in `inventory.service.ts` | Zones/aisles/racks/shelves, putaway, wave picking, in-transit verification | Scales multi-aisle fulfillment | F12-02 | 3 wks | Pending | v1.3 | Location & bin integrity enforced |
| **F14-04** | Batch, Serial & Expiry Management | `PROPOSED` | P2 | None | Lot/serial/IMEI tracking, expiry, FIFO/FEFO picking, recall trace | Required for electronics/FMCG/pharma | Existing `inventory` | 3–4 wks | Pending | v1.4 | Historical COGS unchanged |
| **F14-05** | Advanced PIM | `PARTIALLY_IMPLEMENTED` | P2 | Products, variants, categories, brands, barcodes, images in `catalogue.service.ts` | Category attribute templates, size/color matrix, completeness, bulk edit | Speeds multi-marketplace cataloguing | Existing `catalogue` | 2–3 wks | Pending | v1.3 | Tenant-scoped SKUs & valid media preserved |
| **F14-06** | Bundles, Kits & Light Assembly | `PARTIALLY_IMPLEMENTED` | P2 | Virtual `bundle_components` expansion in `orders` & `pos` | Physical kit assembly/disassembly work orders & BOM costing | Supports pre-packed combo kits | Existing `catalogue` | 2 wks | Pending | v1.4 | No double-counting kits & components |
| **F14-07** | Quality Management | `PARTIALLY_IMPLEMENTED` | P2 | Basic GRN QC pass/fail in `purchasing.service.ts` | Checklists, defect codes, evidence, supplier claims, quarantine | Prevents defective stock from selling | F13-03 | 2 wks | Pending | v1.4 | Quarantined qty excluded from `availableToSell` |

---

## Phase 15 — Omnichannel, D2C & B2B Expansion

| ID | Title | Status | Priority | Existing Implementation Evidence | Functional Gap | Business Justification | Dependencies | Est. Effort | Owner Approval | Target Release | Acceptance Criteria |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **F15-01** | Shopify & WooCommerce | `EXTERNALLY_GATED` | P1 | Adapters & webhook verification in `channel-adapters` & `channels.service.ts` | Live store sync verification, full return sync, catalog push | Enables D2C webstore operations | Live store credentials | 1–2 wks | Pending | v1.2 | Live webhook + order/stock sync verified |
| **F15-02** | Custom Website Integration | `PARTIALLY_IMPLEMENTED` | P2 | `CUSTOM_WEB` channel type & webhook endpoint | Versioned public integration API, scoped API keys, developer docs/sandbox | Connects custom D2C storefronts | API key auth model | 2–3 wks | Pending | v1.4 | Scoped org access, rate limits, HMAC webhooks |
| **F15-03** | Additional Marketplaces | `PROPOSED` | P2 | Capability-declared adapter pattern in `packages/channel-adapters` | ONDC, Myntra, AJIO, Snapdeal, JioMart, IndiaMART adapters | Expands channel reach as business grows | Partner API approvals | 2–4 wks/ea | Pending | v1.4+ | Explicit capability matrix; no fake sync |
| **F15-04** | B2B & Wholesale Management | `PROPOSED` | P2 | `WHOLESALE` channel code on orders | Dealer portal, wholesale price lists, MOQs, proforma, credit limits | Supports distributor/B2B revenue | F13-04 | 3–4 wks | Pending | v1.4 | Credit-limit approval controls enforced |
| **F15-05** | D2C Storefront Expansion | `PROPOSED` | P3 | None (back-office only) | Branded e-commerce storefront / headless API | Direct consumer sales | F15-02, F13-06 | 4–6 wks | Pending | v1.5 | Uses SidOmni OMS/inventory source of truth |
| **F15-06** | Franchise & Multi-Brand Ops | `PROPOSED` | P3 | Multi-org & multi-location RBAC | Multi-brand, franchise portals, central PO -> branch transfer | Supports franchise chains | F14-03 | 3–4 wks | Pending | v1.5 | Strict legal-entity & tenant isolation |

---

## Phase 16 — Advanced Finance & GST Automation

| ID | Title | Status | Priority | Existing Implementation Evidence | Functional Gap | Business Justification | Dependencies | Est. Effort | Owner Approval | Target Release | Acceptance Criteria |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **F16-01** | Advanced Settlement Reconciliation | `PARTIALLY_IMPLEMENTED` | P1 | CSV/XLSX preview, HMAC token, manual line resolve, reconcile in `finance.service.ts` | Auto-match suggestions, multi-settlement per order, payout aging | Cuts finance closing time | Existing `finance` | 2 wks | Pending | v1.2 | HMAC previewToken & duplicate block preserved |
| **F16-02** | Accounting Software Integrations | `PROPOSED` | P1 | CSV exports in `finance.service.ts` | TallyPrime XML/API, Zoho Books, Busy Accounting sync | Eliminates double data entry for CAs | Mapping approval | 3 wks | Pending | v1.3 | Finance-owner mapping approval required |
| **F16-03** | Advanced GST Compliance | `PARTIALLY_IMPLEMENTED` | P1 | Mixed-rate GST invoices, credit notes, HSN, GST CSV export | GSTR-1/3B reconciliation, GSP e-Invoicing/IRN, e-Way Bill | Statutory compliance at scale | GSP/IRP + CA review | 3–4 wks | Pending | v1.3 | Tax-professional review; zero fabricated IRNs |
| **F16-04** | Bank Reconciliation | `PROPOSED` | P2 | None | Statement import, payout/POS deposit matching, unmatched queue | Closes cash-to-bank loop | F16-01 | 2–3 wks | Pending | v1.4 | Read-only; zero autonomous bank transfers |
| **F16-05** | Advanced Profitability Analytics | `PARTIALLY_IMPLEMENTED` | P2 | Org/channel net sales & historical COGS in `finance.service.ts` | SKU/brand/store/warehouse contribution margin, fee/return/ad attribution | Identifies profitable vs loss-making SKUs | F16-01 | 2 wks | Pending | v1.3 | Estimated vs confirmed clearly labeled |
| **F16-06** | Optional Multi-Currency Finance | `PROPOSED` | P3 | INR paise (`BigInt`) baseline | Currency minor units, FX rates, multicurrency invoices | International expansion | Legal entity rules | 3–4 wks | Pending | v1.6 | India-first INR baseline preserved |

---

## Phase 17 — Automation, AI, Analytics & Mobile

| ID | Title | Status | Priority | Existing Implementation Evidence | Functional Gap | Business Justification | Dependencies | Est. Effort | Owner Approval | Target Release | Acceptance Criteria |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **F17-01** | Intelligent Alert & Action Centre | `PARTIALLY_IMPLEMENTED` | P2 | Header bell alerts in `app-shell.tsx` (returns & low stock) | Configurable rules, severity, assignments, worker/backup/sync alerts, dedup | Proactive ops exception handling | Existing `worker` | 1–2 wks | Pending | v1.3 | Deduplicated alerts linked to records |
| **F17-02** | Business Workflow Automation | `PROPOSED` | P2 | Scheduled worker sweeps in `apps/worker` | Rule builder, dry-run mode, versioning, execution logs, kill switch | Automates routine routing & tagging | F17-01 | 3 wks | Pending | v1.4 | No unapproved autonomous refunds/price/stock writes |
| **F17-03** | Demand Forecasting | `PROPOSED` | P2 | Daily sales trend in `finance.service.ts` | Statistical/ML SKU & channel demand forecasts, backtesting | Optimizes working capital | 90+ days real history | 3–4 wks | Pending | v1.5 | Confidence & source data shown; zero invented history |
| **F17-04** | Mobile Application & PWA | `PARTIALLY_IMPLEMENTED` | P2 | Responsive 390px web UI | Dedicated warehouse scan/pick/count & mobile POS PWA/Android flows | Ergonomic floor & store operations | Existing APIs | 3–4 wks | Pending | v1.4 | Barcode scan, offline-safe UX, WCAG 2.2 AA |
| **F17-05** | SidOmni AI Assistant | `PROPOSED` | P3 | None | Read-only NL business queries, exception summaries, mapping hints | Fast executive insights | LLM provider + RBAC | 3 wks | Pending | v1.5 | Strictly read-only, tenant-isolated, zero PII leaks |
| **F17-06** | Advanced Business Intelligence | `PARTIALLY_IMPLEMENTED` | P2 | `/analytics` + URL-filter contract | Custom/saved/scheduled reports, role dashboards, BI exports | Self-serve management reporting | Existing `analytics` | 2–3 wks | Pending | v1.4 | Preserves URL filter contract & org-wide labels |

---

## Phase 18 — Enterprise Platform & Future Ecosystem

| ID | Title | Status | Priority | Existing Implementation Evidence | Functional Gap | Business Justification | Dependencies | Est. Effort | Owner Approval | Target Release | Acceptance Criteria |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **F18-01** | SaaS-Ready Modular Platform | `PROPOSED` | P3 | Multi-tenant `organizations` & `FORCE RLS` | Plans, module entitlements, feature flags, quotas, SaaS billing | Commercial SaaS monetization | Commercial model | 4–6 wks | Pending | v2.0 | Server-enforced entitlements; safe disable |
| **F18-02** | Integration Ecosystem | `PROPOSED` | P3 | `channel-adapters` package | Partner portal, SDK, OAuth apps, developer sandbox | Third-party ecosystem | F15-02, F18-01 | 4–6 wks | Pending | v2.0 | Scoped partner isolation & secret security |
| **F18-03** | Enterprise Admin & Identity | `PARTIALLY_IMPLEMENTED` | P3 | RBAC, TOTP MFA, step-up, audit logs | Enterprise SSO (SAML/OIDC), delegated admins, retention policies | Enterprise IT compliance | Supabase Enterprise | 3 wks | Pending | v2.0 | Preserves MFA & tenant RLS |
| **F18-04** | Enterprise Performance & Scale | `PROPOSED` | P3 | `pg-boss` + PostgreSQL indexes | Redis caching, search index, read replicas, worker sharding | High-throughput scaling | Measured bottlenecks | 3–4 wks | Pending | v2.0 | Driven by measured benchmarks |
| **F18-05** | Specialized Modules | `DEFERRED` | P3 | None | Manufacturing, production, BOM, consignment, subscriptions, repair/warranty | Niche vertical expansion | Separate business case | TBD | Pending | v2.1+ | Requires dedicated discovery & approval |
