# SidOmni — Phase 10.5.2 Final Targeted Corrections & Release Hardening Report

**Date:** 2026-12-19  
**Status:** Verified Locally & Ready for Independent Owner UAT *(Awaiting Explicit Approval to Tag `v1.0.0` & Deploy to Production)*

---

## 1. Defect-Resolution Summary

### 1.1 Dashboard & Analytics (`overview/page.tsx`, `kpi-card.tsx`, `charts.tsx`, `tokens.css`)
- **KPI Titles & Supporting Descriptions:** Removed `truncate` from `KpiCard` labels and subtexts so titles (e.g., *Marketplace Receivables*, *Inventory Valuation*) and supporting descriptions wrap cleanly without clipping.
- **Responsive KPI Grid (1024px–1440px):** Changed KPI strip from `xl:grid-cols-6` to `sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6`, preventing cramped 6-column cards on 1024px–1440px viewports while retaining 6 columns at 1920px (`2xl`).
- **Clickable Chart Drill-Downs:** Extended `DonutSegment` with `href` and made both SVG donut arcs and legend rows clickable `<Link>` targets on **Marketplace & Channel Distribution** (preserving `from`, `to`, `locationId`, and target `channelCode`) and **Order Status Breakdown** (preserving `from`, `to`, `channelCode`, `locationId`, and target `status`).
- **Duplicate Integer Order-Axis Ticks & Single-Day Presentation:** Deduplicated integer axis tick labels in `AreaTrendChart` so low-volume integer counts (e.g., `0, 1`) never repeat, and added a clean single-day bar + snapshot callout when `data.length === 1` without fabricating historical data or growth percentages.
- **Stale Metric Prevention & Org-Wide Labels:** Added an inline `Updating metrics for selected filters...` status indicator with `aria-busy={loading}` and `opacity-60` transition during filter refreshes, and explicitly labeled organization-wide metrics (*Organization-wide weighted avg*, *Organization-wide account connectivity & sync status*).
- **Dark-Mode Chart Legibility:** Tuned `--chart-grid` in `html.dark` (`#303a34`) and increased SVG axis font size to `11px`.

### 1.2 Marketplace Lifecycle (`channels.service.ts`, `channels/page.tsx`, `finance/page.tsx`)
- **Credential-Aware Actions:** `ChannelsService.listAccounts` now exposes `hasCredentials: boolean` (never exposing encrypted credential payloads). `channels/page.tsx` hides **Rotate Key** and **Revoke** when an account has no configured credentials.
- **Meesho Settlement Navigation:** Updated the Meesho hub link to `/finance?tab=settlements&channelCode=MEESHO` and updated `finance/page.tsx` to honor `platform` / `channelCode` query parameters so **Meesho** is automatically selected on the Settlements tab.
- **Dead-Letter & Preflight Enforcement:** Preserved `evaluateSyncPreflight` permanent blocking (`409 Conflict`, `PERMANENT_CONFIG`) for `FILE_BASED` and unconfigured API accounts.
- **Real Supplier Panel Compatibility Note:** CSV and XLSX templates, previews, duplicate detection, and authorized apply were verified against representative fixtures; real Meesho Supplier Panel exports should be validated by the owner during UAT if column headers differ.

### 1.3 Retail POS (`product-card.tsx`, `pos/page.tsx`)
- **GST Dropdown Clipping:** Stacked the Customer and GST Type selectors full-width inside the 5-column billing panel so `Intra-State (CGST + SGST)` and `Inter-State (IGST)` never clip.
- **Product Thumbnails & Fallback:** `ProductCard` displays authorized product thumbnails via `/api/v1/catalogue/images/:id` and falls back to the `<Package />` placeholder on missing or failed images.
- **Manual Payment Clarity:** Removed the generic `'UPI'` default reference on **Exact UPI**, disabled **Exact Cash** / **Exact UPI** when cart total is `₹0.00`, and added an explicit notice distinguishing manual payment recording from integrated payment-gateway verification.

### 1.4 Navigation & Design Polish (`app-shell.tsx`)
- **Reduced Sidebar Scrolling:** Defaulted secondary navigation groups (`Catalogue`, `Inventory`, `Operations`, `Finance`, `Administration`) to collapsed while keeping `Workspace`, `Orders`, and the active route's group expanded automatically. Retained the official SidOmni logo and Graphite & Neo Mint palette (`docs/design.md`).

---

## 2. Automated Verification Results

| Gate | Command | Result |
|---|---|---|
| Lint | `pnpm lint` | **9/9** packages passed (0 errors) |
| Typecheck | `pnpm typecheck` | **9/9** packages passed (0 errors) |
| Unit & Integration Tests | `pnpm test` | **9/9** packages passed (`@sidomni/api`: 12 files, 55/55 tests) |
| Production Build | `pnpm build` | **6/6** packages / **33/33** Next.js routes |
| Playwright E2E + WCAG 2.2 AA | `pnpm test:e2e` | **45/45** passed in a single clean run (4.6m) |
| Dependency Audit | `pnpm security:audit` | **0** high/critical vulnerabilities |
| CI Workflow Validation | `pnpm ci:validate` | **8/8** jobs validated |
| PostgreSQL RLS Verification | `pnpm db:rls:verify` | Passed (`sidomni_app`, `rolsuper=false`, `rolbypassrls=false`, `fail-closed=true`) |

---

## 3. Outstanding External Dependencies & Pre-Production Gates

1. **Amazon SP-API & Flipkart Seller API:** Live synchronization requires authorized seller LWA / OAuth credentials.
2. **Meesho Live Supplier Files:** Validate against real redacted Meesho Supplier Panel CSV/XLSX exports in UAT.
3. **Staging DR Drills:** Complete staging PostgreSQL PITR restore drill and private object-storage restore drill before production cutover.
4. **Owner Approval:** `v1.0.0` tagging and production deployment remain blocked pending explicit owner approval.
