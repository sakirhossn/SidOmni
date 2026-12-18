# SidOmni — Financial & Inventory Reconciliation Report (Phase 10.3)

**Date:** 2026-12-18  
**Organization:** `BharatCraft Retail Pvt Ltd` (`bharatcraft-uat-rc3`)  
**Database:** Isolated Local UAT (`sidomni_dev`)

---

## 1. Baseline Reconciliation Summary

| Metric | Expected Baseline | Observed / Verified Value | Status |
|---|---|---|---|
| Gross Sales | ₹7,273.56 | ₹7,273.56 (`727,356` paise) | Reconciled |
| Taxable Sales | ₹6,794.00 | ₹6,794.00 (`679,400` paise) | Reconciled |
| Output GST | ₹479.56 | ₹479.56 (`47,956` paise) | Reconciled |
| Estimated Marketplace Receivables | ₹6,014.61 | ₹6,014.61 (`601,461` paise) | Reconciled |
| Physical Inventory | 122 units | 122 units (`0` reserved, `0` damaged) | Reconciled |
| Inventory Valuation | ₹69,450.00 | ₹69,450.00 (`6,945,000` paise) | Reconciled |

---

## 2. Invoice-Level GST & HSN Reconciliation (`119.89` CGST vs `119.91` SGST)

The three issued UAT invoices in `bharatcraft-uat-rc3` are:

1. **`INV/FY2026-27/00001`** (Intra-State, `BC-KURTA-INDIGO`, HSN `62052000`, Qty `3`, 5% GST):
   - Taxable: `359,700` paise (₹3,597.00)
   - Total GST (`5%`): `17,985` paise (odd integer)
   - Split (`cgst = floor(17985 / 2)`, `sgst = 17985 - cgst`): **CGST `8,992` paise (₹89.92)**, **SGST `8,993` paise (₹89.93)**
   - Total: `377,685` paise (₹3,776.85)
2. **`INV/FY2026-27/00002`** (Inter-State, `BC-TEA-4CUP`, HSN `69120010`, Qty `2`, 12% GST):
   - Taxable: `199,800` paise (₹1,998.00)
   - **IGST:** `23,976` paise (₹239.76)
   - Total: `223,776` paise (₹2,237.76)
3. **`INV/FY2026-27/00003`** (POS Intra-State, `BC-KURTA-INDIGO`, HSN `62052000`, Qty `1`, 5% GST):
   - Taxable: `119,900` paise (₹1,199.00)
   - Total GST (`5%`): `5,995` paise (odd integer)
   - Split: **CGST `2,997` paise (₹29.97)**, **SGST `2,998` paise (₹29.98)**
   - Total: `125,895` paise (₹1,258.95)

### HSN `62052000` Summary Verification
- **CGST Sum:** `8,992 + 2,997 = 11,989` paise = **₹119.89**
- **SGST Sum:** `8,993 + 2,998 = 11,991` paise = **₹119.91**
- **Combined Tax:** `11,989 + 11,991 = 23,980` paise = **₹239.80** (`5%` of `₹4,796.00` exact).

**Conclusion:** The 2-paise difference between CGST (`₹119.89`) and SGST (`₹119.91`) is mathematically valid remainder assignment on two odd-paise intra-state tax lines (`17,985` and `5,995` paise). No tax calculation logic was altered.

---

## 3. Analytics `Pending Settlements` (`₹0.00`) vs Overview `Marketplace Receivables` (`₹6,014.61`)

- **Confirmed Pending Settlements (`pendingSettlementsPaise`):** Aggregates `marketplace_settlements` rows where `status != 'RECONCILED'`. Because 0 settlement files have been imported in UAT, this is accurately **₹0.00**.
- **Estimated Unsettled Marketplace Receivables (`estimatedUnsettledOrderReceivablesPaise`):** Aggregates dispatched/invoiced marketplace orders (`INV/FY2026-27/00001` ₹3,776.85 + `INV/FY2026-27/00002` ₹2,237.76 = **₹6,014.61**).
- **UI Improvement:** Updated `apps/web/src/app/(dashboard)/analytics/page.tsx` to label `Confirmed Pending Settlements` clearly and display `Est. unsettled receivables` alongside it.

---

## 4. Oversell Scenario (`MSH-UAT-3003` — ₹16,77,201.12)

The cancelled 999-unit Meesho order (`MSH-UAT-3003`) remains preserved in `CANCELLED` status as an intentional oversell-guard audit record and is excluded from active sales, GST, and inventory reservations.
