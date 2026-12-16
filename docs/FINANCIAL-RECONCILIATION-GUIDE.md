# SidOmni — Financial Reconciliation & GST Operations Guide

## 1. Scope & Disclaimer
SidOmni's Phase 07 Finance, GST, and Analytics workspace provides **operational financial tracking and reconciliation** derived directly from your central OMS invoices, credit notes, supplier invoices/payments, POS register payments, and imported marketplace settlement statements. It is **not** a full statutory double-entry accounting system or an automated GSTN/e-Invoice filing client.

---

## 2. Returns, RTO & Credit Note Workflow
1. **Create Return / RTO (`/orders/returns`):** Select an order, choose `CUSTOMER_RETURN`, `MARKETPLACE_RETURN`, `POS_RETURN`, or `RTO`, and specify returned item quantities.
2. **Inspect & Receive:** Record exact quantities per item into `restockQty` (sellable stock), `damagedQty` (marked damaged, never returned to sellable stock), and `rejectedQty`. Virtual kits automatically expand into component SKUs via `expandVariantComponentsInTx`.
3. **Refund / Credit Note / Replacement:**
   - **Refund (`refund:approve` + recent auth):** Records a unique refund transaction reference (`REFUNDED`); duplicate refunds are blocked.
   - **Credit Note (`refund:approve` + recent auth):** Issues a sequential credit note linked to the sales invoice.
   - **Replacement Order (`order:manage`):** Creates a zero-value `CONFIRMED` replacement order (`RPL-...`) linked to `OrderReturn.replacementOrderId`.

---

## 3. Marketplace Settlement Reconciliation (Amazon, Flipkart, Meesho)
1. **Import CSV (`/finance` -> Settlements tab):** Select platform (`AMAZON`, `FLIPKART`, or `MEESHO`), enter unique `settlementRef`, `settlementDate`, `actualPaidInr`, and paste/upload the settlement CSV.
2. **Automatic Matching & Duplicate Protection:**
   - Duplicate `(platform, settlement_ref)` imports are rejected.
   - Each row is matched by `external_order_id` against `orders` in your organization.
3. **Resolve Unmatched Lines:** Mark unmatched entries as `ADJUSTMENT` (promo/penalty/write-off) or link them manually to an existing order.
4. **Reconcile:** Once all lines are resolved and any expected-vs-actual variance is reviewed, click **Reconcile** (`finance:manage` + recent auth) to lock the settlement as `RECONCILED` with an audit trail.

---

## 4. GST Reporting & Exports (`/finance` -> GST tab)
- Filter by **Indian Financial Year** (e.g., `2026-27`) and optional **Month** (`1`–`12`).
- Review Invoice vs. Credit Note totals, **HSN-wise** and **GST rate-wise** summaries, and **CGST / SGST / IGST** breakdowns.
- **CSV Export (`export:financial` + recent auth):** Generates a formula-injection-safe CSV (`sanitizeSpreadsheetCell`) for offline CA/GSTR-1 preparation.

---

## 5. Business Analytics (`/analytics`)
- **Historical COGS & Gross Profit:** Computed from immutable `inventory_movements` (`STOCK_ISSUE`) `unit_cost_paise` snapshots at the time of dispatch—never retroactively altered by later `avg_cost_paise` changes.
- **Profit Distinction:** Clearly separates **Gross Profit** (`Net Sales - Historical COGS`), **Contribution Margin** (`Gross Profit - Marketplace Fees & Deductions`), and **Estimated Net Impact** (labeled as operational estimate).
- **Inventory & Operations:** Tracks inventory valuation, stock ageing buckets (`0-30d`, `31-60d`, `61-90d`, `90d+`), fast-moving SKUs, return/RTO rates, and supplier performance.

---

## 6. Phase 07.1 Reconciliation & Accuracy Enhancements
- **Settlement Preview & Seller Account Scoping:** Use **Preview & Validate** (`POST /finance/settlements/preview`) before importing to verify row counts, duplicate-content hashes, and ambiguous order matches across seller accounts (`ChannelAccount`).
- **Audited Correction of Finalized Settlements:** Once a settlement is `RECONCILED`, line edits are locked. Authorized reviewers (`refund:approve` / `purchasing:approve` + recent MFA) can apply an audited correction (`POST /finance/settlements/:id/correct`) with a mandatory reason logged to `audit_logs`.
- **Partial Credit Notes & Refund/Replacement Exclusivity:** Partial credit notes proportionally scale header and item-level taxable/GST amounts so GST summaries reconcile exactly. Returns cannot receive both a monetary refund and a replacement order.
- **IST Date Boundaries & FIFO Stock Ageing:** All date filters use `Asia/Kolkata` (`+05:30`), analytics profitability uses tax-exclusive net sales minus restock-adjusted historical COGS, and stock ageing is computed from inbound `inventory_movements` (`MOVEMENT_INBOUND_FIFO`).
