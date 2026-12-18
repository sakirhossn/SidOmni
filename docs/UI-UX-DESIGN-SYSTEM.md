# SidOmni — UI/UX Design System (Phase 10.2)

**Authoritative Brand Standard:** [docs/design.md](./design.md)  
**Theme:** Graphite & Neo Mint (`#047857` / `#34D399` Primary, `#151918` Sidebar, `#F6F8F7` / `#0D100F` Canvas)

---

## 1. Visual Architecture

- **Logo:** `SidOmniLogo` (`full` horizontal lockup and `icon` symbol) preserved without alteration.
- **Typography:** Geist Sans & Geist Mono with `tabular-nums` for currency and quantity columns.
- **Application Shell (`apps/web/src/components/layout/app-shell.tsx`):**
  - Sticky, independently scrollable collapsible sidebar with grouped navigation, active emerald indicator, and collapsed tooltips.
  - Sticky top bar with clickable human-readable breadcrumbs, Command Palette (`Ctrl+K`), Notification Centre (live operational alerts), Theme Toggle (`light`/`dark`/`system`), Organization Switcher, and MFA status indicator.
- **Shared Formatting & Tables (`apps/web/src/lib/presentation.ts`, `apps/web/src/components/ui/table.tsx`):**
  - Indian Rupee `en-IN` grouping (`₹12,600.00`), human-readable status labels (`Local Shop`, `Partially Shipped`, `Credentials Required`, `File-Based`), and sticky table headers.
