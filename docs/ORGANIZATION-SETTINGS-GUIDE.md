# SidOmni — Organization Settings Guide (Phase 10.2)

**Route:** `/settings`  
**API Endpoints:** `GET /api/v1/settings` (`org:read`), `PATCH /api/v1/settings` (`org:settings:update`)  
**Migration:** `0020_phase10_2_org_settings`

---

## 1. Categorized Settings

1. **Organization & Tax Profile:** Display name, registered legal name, 15-digit Indian GSTIN, 10-character PAN, business address, state code, pincode, contact email/phone.
2. **Invoicing & POS:** Business timezone (`Asia/Kolkata` / `UTC`), GST invoice prefix, POS receipt footer, auto-print prompt, and line-level discount toggle.
3. **Inventory & Invariants:** Default fulfilment warehouse, default low-stock threshold (`0`–`10,000`), reservation expiry window (`1`–`168` hours), plus read-only protected accounting/stock invariants (`INR`, `WEIGHTED_AVERAGE`, `ROUND_HALF_UP`, `allowNegativeInventory = false`).
4. **Notifications & Access:** Alert toggles for low stock, reservation expiry, and channel sync failures, plus navigation to Security & MFA (`/settings/security`) and Roles & Access (`/settings/roles`).

---

## 2. Validation, Security & Audit Trail

- All edits require `org:settings:update` (`ORG_OWNER` or `ADMIN`), CSRF protection, and `runInTenant` RLS isolation.
- Every saved change appends an immutable `ORG_SETTINGS_UPDATED` entry to `audit_logs`.
- Unsaved-changes protection prevents accidental tab/window navigation loss while editing.
