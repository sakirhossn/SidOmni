# SidOmni — Owner User Acceptance Checklist (Phase 10.3)

**Organization:** `BharatCraft Retail Pvt Ltd` (`bharatcraft-uat-rc3`)  
**Status:** Ready for Independent Owner Acceptance *(Do NOT mark approved until owner completes all checks)*

---

## 1. Dashboard Drill-Down & Financial Clarity (`/overview`, `/orders`, `/analytics`, `/finance`)
- [ ] On `/overview`, click **Amazon** in **Channel-Wise Taxable Sales (Excl. GST)**: confirm navigation to `/orders?channelCode=AMAZON`, visible `Active filters: Channel: Amazon` chip + `Reset all`, and only matching Amazon order(s) displayed.
- [ ] Refresh `/orders?channelCode=AMAZON` and navigate Back/Forward: confirm filter state persists.
- [ ] Confirm `/overview` distinguishes **Gross Sales (Incl. GST)**, **Taxable Sales (Excl. GST)**, **GST**, **Net Sales (Excl. GST)**, **Est. Unsettled Receivables**, **Confirmed Settlements**, and **Org-wide (not channel-filtered)** metrics (**Inventory Valuation**, **Supplier Payables**).
- [ ] Confirm **Return Rate** shows the denominator (`return requests ÷ active orders, incl. partial`).

## 2. MFA Status & Organization Administration (`/settings/roles`)
- [ ] Confirm owner row shows **MFA Enrolled** and **Session AAL2 · Step-up fresh** (matching the header `MFA Verified` badge).
- [ ] Click **Invite Member**, inspect role & location scope options, and confirm `user:admin` + recent MFA step-up enforcement.
- [ ] Click **Edit locations** on a member and confirm `ALL_LOCATIONS`, `ASSIGNED_LOCATIONS`, and `NO_LOCATIONS` assignment.
- [ ] Confirm last active `ORG_OWNER` cannot be demoted or suspended (`Suspend` disabled).
- [ ] Inspect **Audit History** tab and confirm immutable audit records.

## 3. Organization Settings Validation (`/settings`)
- [ ] Click **Edit Settings** and enter an invalid GSTIN, PAN, state code (`99` vs `00`), pincode, email, or phone: confirm immediate inline validation error and disabled **Save Changes** button.
- [ ] Save valid `invoicePrefix`, `receiptFooter`, and `lowStockThresholdDefault`; refresh page and confirm persistence.
- [ ] Confirm protected system invariants (`INR`, `ROUND_HALF_UP`, weighted-average valuation, negative stock blocked) remain read-only.

## 4. Marketplace Connection Centre & Dead-Letter Queue (`/channels`)
- [ ] Confirm **Marketplace Connection Centre** displays platform filters, integration mode (`API` vs `FILE_BASED`), capabilities, last sync/import, and **Edit Account** / **Configure** / **Test Connection** actions.
- [ ] Confirm Meesho `FILE_BASED` account cannot enqueue API sync jobs and dead-lettered `FILE_BASED` / unconfigured jobs show **Retry Blocked** with recommended resolution.

## 5. Settlement Protection (`/finance?tab=settlements`)
- [ ] Confirm persistent field labels, platform-specific CSV/XLSX guidance, **Preview & Validate** line table, and HMAC `previewToken` enforcement on **Confirm & Import Settlement**.

## 6. Enterprise Navigation & Responsive Themes
- [ ] Confirm collapsible grouped sidebar navigation, `<Ctrl+K>` quick search, light/dark themes, and zero horizontal overflow across desktop, tablet, and mobile.
