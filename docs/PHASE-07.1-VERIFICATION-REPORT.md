# SidOmni Phase 07.1 — Financial Accuracy, Reconciliation & Security Remediation Report

**Date:** 2026-12-16  
**Phase:** Phase 07.1 — Financial Accuracy, Reconciliation & Security Remediation  
**Status:** Complete & Verified (awaiting explicit user approval before Phase 08 or production deployment)

---

## 1. Remediations Implemented

### 1.1 Financial Reporting Accuracy (`FinanceService.getFinancialOverview`)
- **Separated Paginated Registers from Authoritative Aggregates:** Database-level `aggregate` queries (`order.aggregate`, `invoice.aggregate`, `posPayment.aggregate`, `supplierInvoice.aggregate`, `orderReturn.aggregate`, `marketplaceSettlement.aggregate`) run over the complete authorized dataset without `take: 200` truncation, while `salesRegister` and `purchaseRegister` return paginated slices (`page`, `limit`).
- **IST Date Boundaries (`Asia/Kolkata`, `+05:30`):** `parseIstDateBoundary` parses `YYYY-MM-DD` filters to `00:00:00.000+05:30`–`23:59:59.999+05:30`, and `getIndianFinancialYearBounds` handles both `FY2026-27` and `2026-27` formats across all sales, credit notes, supplier invoices (`invoiceDate`), and settlements (`settlementDate`).
- **Distinct Receivables & Payables:**
  - `customerReceivablesPaise`: Strictly non-marketplace orders minus direct/POS payments (`nonMktSalesPaise - posReceivedPaise`).
  - `marketplaceSettlementReceivablesPaise`: Pending settlement payouts plus unsettled marketplace order gross (`pendingSettlements + (mktSales - mktExpectedSettled)`). Marketplace commissions, fees, TCS, and TDS are never treated as unpaid customer invoices.
  - `supplierPayablesPaise`: `supplierTotalInvoicedPaise - supplierPaidPaise`.

### 1.2 Marketplace Settlement Integrity (`FinanceService`)
- **Preview & Validation Workflow (`POST /finance/settlements/preview`):** Parses CSV/rows, validates `channelAccountId` against `platform` and `organizationId`, checks duplicate `settlementRef` and `fileHash`, flags ambiguous matches, and previews net settlement and variance before persistence.
- **Content-Based Duplicate Detection:** `computeSettlementFileHash` excludes `settlementRef`, preventing repeated-content imports under a different reference.
- **Line-Level Transaction Uniqueness & Original Payload:** Migration `0016_phase07_1_remediation` adds `transaction_id`, `original_payload_json`, and partial unique index `mkt_sett_lines_org_sett_tx_uidx` on `(organization_id, settlement_id, transaction_id) WHERE transaction_id IS NOT NULL`, allowing legitimate separate adjustments while preventing duplicate transaction lines.
- **Unambiguous Order Matching & Account Scoping:** Matches filter by `channelCode = platform` and optional `channelAccountId`. Multiple matching orders are never silently overwritten—lines are flagged `UNMATCHED` with an ambiguity discrepancy reason for manual resolution.
- **Finalized Settlement Immutability & Audited Correction:** `resolveSettlementLine` and `reconcileSettlement` block modifications to `RECONCILED` settlements; `POST /finance/settlements/:id/correct` (`@RequireRecentAuth()`) increments `correctionCount` and writes an audit log with `before`/`after` values.

### 1.3 Credit Notes, Returns & Refunds (`OrdersService`)
- **Partial Credit Note Pro-Rating (`issueCreditNote`):** Proportionally scales `subtotalPaise`, `discountPaise`, `cgstPaise`, `sgstPaise`, `igstPaise`, `shippingPaise`, and `itemsSnapshotJson` line totals with exact BigInt remainder reconciliation so header and line totals agree (`subtotal - discount + cgst + sgst + igst + shipping === totalPaise`), while blocking cumulative credits exceeding `parent.totalPaise`.
- **Return Inspection & Idempotency:** `approveAndReceiveReturn` includes `inspectionNotes` and all item quantities in `computeOmsPayloadHash` and verifies every `order_return_items` row appears exactly once.
- **Refund vs. Replacement Exclusivity & Kit Snapshots:** `recordRefund` rejects returns with `replacementOrderId`; `createReplacementOrder` rejects `REFUNDED` returns and preserves `componentSnapshotsJson` on replacement `OrderItem`s. DB partial unique index `order_returns_org_refund_ref_uidx` enforces unique non-null refund references per organization.

### 1.4 GST Reporting & Analytics (`FinanceService`)
- **Consistent IST FY/Month Filtering:** `getGstReport` applies `getIndianFinancialYearBounds` and warehouse scope (`locationId`) consistently across `invoices`, `supplierInvoice`, and `marketplaceSettlement`. Clearly labels `recordedPurchaseTaxPaise` with an ITC GSTR-2B verification disclaimer.
- **Tax-Exclusive Profitability & Restocked COGS (`getAnalytics`):** Computes `grossProfitPaise = netSalesExTaxPaise - historicalCogsPaise`, where `historicalCogsPaise = issuedCogsPaise - restockedCogsPaise` from immutable `inventory_movements` (`STOCK_ISSUE` and `STOCK_RECEIPT` with `referenceType: 'order_return'`).
- **FIFO Movement-Based Stock Ageing:** Computes stock ageing buckets (`days0to30`, `days31to60`, `days61to90`, `days90Plus`) from inbound `inventory_movements` (`stockAgeingMethod: 'MOVEMENT_INBOUND_FIFO'`).
- **Consistent Return/RTO Denominator:** `returnRatePct` and `rtoRatePct` divide returns in scope by `orders.length` in the exact same filtered population.

---

## 2. Financial Reconciliation Examples

1. **Partial Credit Note Reconciliation (`scripts/verify-phase07_1.mjs`):**
   - Original Order & Tax Invoice: 2 units @ ₹100.00 (`10000` paise each) = `20000` paise taxable + 12% intra-state GST (`1200` CGST + `1200` SGST) = `22400` paise (`₹224.00`).
   - Partial Credit Note for `5000` paise (`₹50.00`): Pro-rated `cnCgst = 267`, `cnSgst = 267`, `cnSubtotal = 4466`, `cnDiscount = 0`, `cnShipping = 0` -> `4466 - 0 + 267 + 267 + 0 + 0 = 5000` paise. Line item snapshots sum identically to header `4466` taxable, `267` CGST, `267` SGST.
2. **Historical COGS & Restock Reconciliation (`scripts/verify-phase07_1.mjs`):**
   - Opening stock: 100 units @ `5000` paise (`₹50.00`).
   - Order dispatched: 2 units -> `STOCK_ISSUE` `totalCostPaise = -10000` (`issuedCogsPaise = 10000`).
   - Return restocked: 1 unit -> `STOCK_RECEIPT` (`referenceType = 'order_return'`) `totalCostPaise = 5000` (`restockedCogsPaise = 5000`).
   - Net `historicalCogsPaise = 10000 - 5000 = 5000` paise (`₹50.00`). Updating `product_variants.avg_cost_paise` to `88888` leaves `historicalCogsPaise` unchanged at `5000` paise.
3. **205-Order & 55-Settlement Aggregate Reconciliation (`scripts/verify-phase07_1.mjs`):**
   - 205 orders @ `11200` paise = `2296000` paise (`₹22,960.00`); paginated `salesRegister` returns 50 rows while `summary.grossSalesPaise` equals `2296000`.
   - 55 settlements @ `1000` paise commission = `55000` paise (`₹550.00`); `summary.marketplaceFeesPaise` equals `55000`.

---

## 3. Verification Results

| Check | Result |
|---|---|
| `pnpm test` | **66/66 passed** across all 7 packages (`@sidomni/shared` 14, `@sidomni/channel-adapters` 6, `@sidomni/database` 4, `@sidomni/worker` 2, `@sidomni/web` 1, `@sidomni/api` 39) |
| `pnpm typecheck` | **0 errors** across all 7 packages |
| `pnpm lint` | **0 errors** across all 7 packages (2 pre-existing `no-console` warnings) |
| `pnpm build` | **Passed** (`tsc` + `next build` for 32 routes) |
| `pnpm db:rls:verify` | **Passed** (`role=sidomni_app`, `rolsuper=false`, `rolbypassrls=false`, `fail-closed=true`) |
| `node scripts/verify-phase07.mjs` | **Passed** (RLS isolation, partial return + damaged, duplicate refund prevention, credit note, replacement order, virtual-kit RTO, settlement import/reconcile, GST CSV formula neutralization, `historicalCogsPaise` invariance) |
| `node scripts/verify-phase07_1.mjs` | **Passed** (>200 orders/invoices, >50 settlements, conflicting channel accounts, duplicate content w/ different ref, audited correction, restricted warehouse access, partial credit notes, restocked COGS, refund-vs-replacement exclusivity, monthly/annual GST) |
| `pnpm test:e2e tests/e2e/phase07-authenticated.spec.ts` | **4/4 passed** (desktop, tablet, mobile WCAG 2.2 AA in light & dark + full interactive settlement preview, import, inspect, line resolution & reconciliation workflow) |
| `pnpm security:audit` | **Passed** (`pnpm audit --audit-level=high`: 0 high/critical; 1 low, 4 moderate) |

---

## 4. Honest Limitations

1. **Excel (.xlsx) Import:** CSV settlement import is implemented via existing `parseCsvRecords`; native `.xlsx` binary parsing is deferred to avoid adding unapproved spreadsheet parser dependencies.
2. **Operational Scope:** Finance & GST reporting remains an operational workspace reconciled to SidOmni transactions, not a statutory double-entry ledger or GSTR-2B/GSTN automated filing client.
3. **Webcam Barcode Scanning:** Remains deferred per Phase 06.1 approval.
