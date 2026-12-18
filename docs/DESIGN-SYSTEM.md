# SidOmni — Design System Implementation Guide (Phase 10.3)

**Authoritative Brand & Token Reference:** [docs/design.md](./design.md)  
**Design Direction:** Premium Modern Enterprise Commerce Workspace (Graphite & Neo Mint)

---

## 1. Brand Preservation

- **Logo:** `SidOmniLogo` (`apps/web/src/components/brand/sidomni-logo.tsx`) preserved unchanged (`full` and `icon` variants).
- **Tokens (`apps/web/src/styles/tokens.css`):**
  - Light Primary: `#047857` (hover `#065F46`)
  - Dark Primary: `#34D399` (hover `#6EE7B7`)
  - Sidebar: `#151918` (selected `#12382B`, accent `#A7F3D0`)
  - Light Background / Surface: `#F6F8F7` / `#FFFFFF`
  - Dark Background / Surface: `#0D100F` / `#191E1B`
- **Typography:** Geist Sans (`--font-geist-sans`) & Geist Mono (`--font-geist-mono`) with `tabular-nums` for financial and quantity columns.

---

## 2. Shared UI & Formatting Primitives

- **Application Shell (`apps/web/src/components/layout/app-shell.tsx`):**
  - Sticky, independently scrollable collapsible sidebar with collapsed tooltips and active emerald left-border indicator.
  - Sticky top bar with human-readable breadcrumbs (`formatBreadcrumbSegment` — replaces raw UUIDs with `Details`), Global Command Palette (`Ctrl+K`), Notification Centre (live operational alerts), Theme Toggle (`light` / `dark` / `system`), Organization Switcher, and MFA Assurance indicator.
- **Data Tables (`apps/web/src/components/ui/table.tsx`):**
  - `DataTableWrapper` with horizontal scroll region, keyboard focusability, hover row states, and sticky `TableHeadCell` headers.
- **Presentation Formatters (`apps/web/src/lib/presentation.ts`):**
  - `formatInrFromPaise`: Indian Rupee `en-IN` grouping (e.g., `₹12,600.00`, `₹16,77,201.12`).
  - `formatStatusLabel`: Maps raw backend enums (`LOCAL_SHOP`, `SYNC_FAILED`, `PARTIALLY_SHIPPED`, `WEIGHTED_AVERAGE`, `RESERVE`, `RELEASE`) to readable UI labels without mutating backend contracts.
  - `getStatusTone`: Maps statuses to semantic WCAG-compliant `StatusIndicator` tones.
