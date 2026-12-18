# SidOmni — Phase 10.2 Owner UAT Checklist

**Organization:** `BharatCraft Retail Pvt Ltd` (`bharatcraft-uat-rc3`)  
**Status:** Ready for Independent Owner UAT *(Do NOT mark approved until owner completes verification)*

---

## 1. Organization Settings (`/settings`)
- [ ] Click **Edit Settings**, update Legal Name, GSTIN, PAN, Invoice Prefix, and Reservation Expiry Hours, then click **Save Changes**.
- [ ] Refresh the page and sign out/in: confirm changes persist and appear in `audit_logs` (`ORG_SETTINGS_UPDATED`).
- [ ] Confirm protected accounting/inventory invariants (`INR`, `WEIGHTED_AVERAGE`, `ROUND_HALF_UP`, `Negative Inventory: Blocked`) remain read-only.

## 2. Executive Command Centre (`/overview`)
- [ ] Verify KPI figures match UAT baseline (`₹7,273.56` Gross Sales, `₹4,994.00` Gross Profit, `₹69,450.00` Inventory Valuation, `₹6,014.61` Est. Receivables, `₹12,600.00` Supplier Payables).
- [ ] Test Date, Sales Channel, and Warehouse filters and verify KPI/chart links navigate to filtered operational pages.

## 3. Finance & Settlement Upload (`/finance`)
- [ ] Open **Marketplace Settlements** tab: confirm CSV/XLSX file upload replaces raw textarea and **Import Settlement** stays disabled until **Preview & Validate** passes.
- [ ] Download sample CSV template, upload a test settlement, preview matched/unmatched/fees/variance, and verify import.

## 4. Sales Channels (`/channels`)
- [ ] Verify **BharatCraft Meesho** (`File-Based`) does not display `Rotate Key` or `Revoke` buttons.
- [ ] Verify **Amazon** & **Flipkart** show `Credentials Required` (`API_ACCESS_PENDING`) with clear setup instructions.

## 5. POS, Orders, WMS & Movements
- [ ] Open `/pos` and confirm Walk-in & registered customer selection work with zero console errors.
- [ ] Verify `/inventory/movements` displays `Physical Delta` and `Reserved Delta` separately, with `Order Reservation` & `Reservation Release` filters.
- [ ] Verify light & dark themes and responsive layouts at `1920px`, `1440px`, `1024px`, and `390px`.
