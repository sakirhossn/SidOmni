# SidOmni — Functional Gap Analysis (Phase 11)

**Date:** 2026-12-19  
**Future Roadmap Reference:** [SIDOMNI-FUTURE-EXPANSION-ROADMAP.md](./SIDOMNI-FUTURE-EXPANSION-ROADMAP.md) | [FUTURE-FEATURE-BACKLOG.md](./FUTURE-FEATURE-BACKLOG.md)

---

## 1. Closed Gaps in Phase 10.2

1. **Read-Only Organization Settings → Closed:** Added `0020_phase10_2_org_settings` migration, `SettingsController` (`GET`/`PATCH /api/v1/settings`), `SettingsService` with `AuditLog`, and 4-tab editable `/settings` UI.
2. **Manual CSV Textarea in Settlements → Closed:** Replaced with `.csv`/`.xlsx` file upload (`ExcelJS` XLSX parsing), sample CSV template download, and mandatory `Preview & Validate` gate.
3. **File-Based Meesho Account Showing API Key Controls → Closed:** Removed `Rotate Key`, `Revoke`, and `Key v1` metadata from `FILE_BASED` accounts in `/channels`.
4. **Static Overview Dashboard → Closed:** Added date, channel, and location filters, clickable KPIs, channel sales breakdown, order status distribution, and WMS task queue counts.
5. **Conflated Movement Deltas → Closed:** Separated `Physical Delta` and `Reserved Delta` columns in `/inventory/movements`.

---

## 2. Externally Blocked Items (Not Defective, Awaiting External Inputs)

1. **Live Amazon SP-API & Flipkart Seller API Synchronization:** Adapters, SSRF allowlists, LWA/OAuth token exchange, encrypted credential storage, and connection verification are implemented. Live execution requires real seller credentials entered by the organization owner in **Sales Channels**.
2. **Production Infrastructure & `v1.0.0` Tag:** Staging/production cloud provisioning, physical PITR/storage DR drills, Supabase production auth configuration, and `v1.0.0` tagging are held pending explicit owner approval.
3. **Post-v1.0.0 Expansion (`Phases 12–18`):** 43 proposed future capabilities are catalogued in [FUTURE-FEATURE-BACKLOG.md](./FUTURE-FEATURE-BACKLOG.md) as `PROPOSED` / `PARTIALLY_IMPLEMENTED` / `EXTERNALLY_GATED` / `DEFERRED` and remain out of `v1.0.0` scope.
