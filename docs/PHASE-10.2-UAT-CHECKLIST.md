# SidOmni — Expanded Phase 10.2.1 Comprehensive Owner UAT Checklist

**Organization:** `BharatCraft Retail Pvt Ltd` (`bharatcraft-uat-rc3`)  
**Status:** Ready for Independent Owner Acceptance *(Do NOT mark approved until owner completes all sections)*

---

## 1. Organization Settings & End-to-End Persistence (`/settings`)
- [ ] **Positive:** Click **Edit Settings**, set Legal Name, GSTIN, PAN, Invoice Prefix (e.g. `BCR`), Reservation Expiry Hours (`12`), Low-Stock Threshold (`5`), and POS Receipt Footer, then **Save Changes**.
- [ ] **Persistence:** Refresh the browser and sign out/in; confirm all settings remain persisted.
- [ ] **Downstream Impact:** Generate a new GST invoice from `/orders/[id]` or `/pos` and confirm it uses the updated `invoicePrefix` (`BCR/FY2026-27/...`) and seller GSTIN/receipt footer.
- [ ] **Negative / Validation:** Enter an invalid GSTIN (`123`) or PAN (`ABC`) and confirm inline/server validation rejects it.
- [ ] **RBAC:** Sign in as `WAREHOUSE_STAFF` or `CASHIER` and confirm `Edit Settings` is hidden and `PATCH /api/v1/settings` returns `403`.
- [ ] **Invariants:** Confirm `Currency (INR)`, `Inventory Valuation (WEIGHTED_AVERAGE)`, `Tax Rounding (ROUND_HALF_UP)`, and `Negative Inventory (Blocked)` remain immutable.

## 2. Organization Administration (`/settings/roles`, `/settings/security`)
- [ ] View **Organization Members**, inspect MFA status and location scopes, and verify `Role & MFA Matrix` and `Audit History` (`ORG_SETTINGS_UPDATED` present).
- [ ] Attempt to demote the sole `ORG_OWNER` and confirm last-owner protection blocks it (`409`).

## 3. Executive Command Centre (`/overview`)
- [ ] Verify KPIs reconcile to UAT baseline (`₹7,273.56` Gross Sales, `₹4,994.00` Gross Profit, `₹69,450.00` Inventory Valuation, `₹6,014.61` Est. Receivables, `₹12,600.00` Supplier Payables).
- [ ] Apply Date, Sales Channel, and Warehouse filters and verify KPI cards and channel bars link to filtered pages.

## 4. Settlement CSV/XLSX Upload & Preview Enforcement (`/finance`)
- [ ] Open **Marketplace Settlements**: confirm `Import Settlement` is disabled until a CSV or XLSX file is uploaded and **Preview & Validate** succeeds.
- [ ] Modify `Actual Paid ₹` after previewing and confirm `Import Settlement` resets/requires re-preview; verify server rejects missing or tampered `previewToken` (`400`).
- [ ] Verify `Confirmed Pending Settlements` vs `Estimated Unsettled Receivables` and Indian INR grouping (`₹12,600.00`).

## 5. Marketplace Integration Centre (`/channels`)
- [ ] Confirm **Meesho** (`File-Based`) does not display `Rotate Key` or `Revoke` buttons and cannot enqueue API sync jobs.
- [ ] Confirm **Amazon** & **Flipkart** show `Credentials Required` (`API_ACCESS_PENDING`) with clear remediation guidance and zero dead-letter retry loops.

## 6. POS, Orders, WMS, Inventory & Imports Regression Checks
- [ ] `/pos`: Walk-in & registered customer selection work with zero console errors; complete Cash/UPI checkout.
- [ ] `/orders`: Search/filter updates both `Total Orders` and status summary cards; expired reservations (`ORD-MXRGW24P-66E0`) show `Confirmed` and block unreserved dispatch.
- [ ] `/wms`: Picking Queue KPI (`0`) matches Picking & Packing queue (`0`); Damaged & Movements tab displays movement deltas.
- [ ] `/inventory/movements`: `Physical Delta` and `Reserved Delta` columns display separately; `Order Reservation` & `Reservation Release` filters work.
- [ ] `/imports`: CSV & XLSX templates/exports download via same-origin `/api/v1/imports/...`.
- [ ] Responsive & Theme: Verify Light & Dark modes at `1920px`, `1440px`, `1024px`, and `390px` with zero horizontal overflow.
