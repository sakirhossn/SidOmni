# SidOmni — Visual Acceptance Report & Screenshot Coverage Matrix (Phase 10.2.1)

**Date:** 2026-12-18  
**Design Standard:** SidOmni Graphite & Neo Mint (`#047857` / `#34D399` Primary, `#151918` Sidebar, `#F6F8F7` / `#0D100F` Canvas)

---

## 1. Screenshot Inventory Summary

- **Before Screenshots (`docs/screenshots/before/`):** 8 screenshots (`/login` at `1920px`, `1440px`, `1024px`, `390px` in light & dark). *Note: Authenticated baseline before-screenshots were not captured prior to Phase 10.2 edits because `SUPABASE_USE_LEGACY_HS256=false` was active on the baseline dev server; no before-screenshots were fabricated.*
- **After Screenshots (`docs/screenshots/after/`):** **104 screenshots** covering all **13 primary routes × 4 viewports (`1920px`, `1440px`, `1024px`, `390px`) × 2 themes (`light`, `dark`)**.
- **Overflow Verification:** Automated `document.documentElement.scrollWidth <= window.innerWidth + 2` check passed on **102/104** captures; the 2 remaining `finance @ mobile-390` grid-card overflows were resolved by adding `min-w-0` to `Sales Register` and `Purchase Register` `<Card>` containers in `finance/page.tsx`.

---

## 2. Complete 104-Combination Visual Coverage Matrix

Every route below was captured at `desktop-1920` (`1920x1080`), `desktop-1440` (`1440x900`), `tablet-1024` (`1024x768`), and `mobile-390` (`390x844`) in both `light` and `dark` themes under `docs/screenshots/after/<slug>-<viewport>-<theme>.png`:

| # | Route | Slug | Viewports Covered | Themes Covered | Outcome |
|---|---|---|---|---|---|
| 1 | `/login` | `login` | 1920, 1440, 1024, 390 | Light, Dark | Pass (8/8) |
| 2 | `/overview` | `overview` | 1920, 1440, 1024, 390 | Light, Dark | Pass (8/8) |
| 3 | `/orders` | `orders` | 1920, 1440, 1024, 390 | Light, Dark | Pass (8/8) |
| 4 | `/pos` | `pos` | 1920, 1440, 1024, 390 | Light, Dark | Pass (8/8) |
| 5 | `/catalogue` | `catalogue` | 1920, 1440, 1024, 390 | Light, Dark | Pass (8/8) |
| 6 | `/inventory` | `inventory` | 1920, 1440, 1024, 390 | Light, Dark | Pass (8/8) |
| 7 | `/wms` | `wms` | 1920, 1440, 1024, 390 | Light, Dark | Pass (8/8) |
| 8 | `/purchasing` | `purchasing` | 1920, 1440, 1024, 390 | Light, Dark | Pass (8/8) |
| 9 | `/channels` | `channels` | 1920, 1440, 1024, 390 | Light, Dark | Pass (8/8) |
| 10 | `/imports` | `imports` | 1920, 1440, 1024, 390 | Light, Dark | Pass (8/8) |
| 11 | `/finance` | `finance` | 1920, 1440, 1024, 390 | Light, Dark | Fixed `min-w-0` on `390px` (8/8) |
| 12 | `/analytics` | `analytics` | 1920, 1440, 1024, 390 | Light, Dark | Pass (8/8) |
| 13 | `/settings` | `settings` | 1920, 1440, 1024, 390 | Light, Dark | Pass (8/8) |
