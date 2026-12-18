# SidOmni — Owner User Acceptance Checklist (Phase 10.3)

**Organization:** `BharatCraft Retail Pvt Ltd` (`bharatcraft-uat-rc3`)  
**Status:** Ready for Manual Owner UAT *(Do NOT mark approved until owner completes all checks)*

---

## 1. Authentication & Security
- [ ] Sign in at `/login` (valid credentials + TOTP MFA): confirm URL never contains `email`, `password`, or `totpCode`.
- [ ] Confirm invalid password shows `Invalid email or password` and unreachable backend shows service-unavailable message.
- [ ] Confirm `/settings/security` displays MFA enrollment status and session management.

## 2. Point of Sale (`/pos`)
- [ ] Open `/pos` with an active register session: confirm zero runtime errors.
- [ ] Verify Walk-in Customer and registered customer selection (`Ananya Rao`, `Veda Lifestyle Store`).
- [ ] Complete a Cash or UPI checkout and verify Indian Rupee formatting (`₹1,258.95`) and GST invoice generation.

## 3. Orders & Warehouse (`/orders`, `/wms`)
- [ ] Verify `ORD-MXRGW24P-66E0` is in `Confirmed` status (not `Allocated` with `0` reserved) and `Dispatch Shipment` is disabled until stock is reserved.
- [ ] Verify `/wms` Picking Queue KPI matches the actual Picking & Packing queue count (`0`).
- [ ] Verify `/wms` Damaged & Movements tab displays movement deltas (`quantityDelta`/`reservedDelta`/`damagedDelta`) and `/inventory/movements` filters include `Order Reservation` (`RESERVE`) and `Reservation Release` (`RELEASE`).
- [ ] Verify `/orders` search/filter updates both `Total Orders` and status summary cards consistently.

## 4. Channels, Imports, Finance & Analytics
- [ ] Verify `/channels` shows Meesho as `File-Based` and Amazon/Flipkart as `Credentials Required` (`API_ACCESS_PENDING`) without repeated `SYNC_FAILED` dead-letter loops.
- [ ] Verify `/imports` CSV & XLSX template and export links download via same-origin `/api/v1/imports/...` (on localhost and tunnel).
- [ ] Verify `/finance` and `/analytics` show `₹12,600.00` Indian grouping and clear `Confirmed Pending Settlements` vs `Est. unsettled receivables`.
- [ ] Verify light and dark themes, collapsible sidebar, human-readable breadcrumbs, and mobile drawer (`360px`–`1440px`).
