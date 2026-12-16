# SidOmni — Responsive UI/UX & Navigation Specification

**Authoritative Design System:** [design.md](./design.md) (v1.0 — Graphite & Neo Mint)  
**Branding Assets:** [sidomni-logo.svg](../assets/branding/sidomni-logo.svg), [sidomni-icon.svg](../assets/branding/sidomni-icon.svg)  
**Stack:** Next.js App Router, Tailwind CSS, shadcn/ui, Lucide icons, self-hosted Geist Sans & Geist Mono.

---

## 1. Design Tokens & CSP-Compatible Theme Initialization
- Centralize all Light (`#047857`, `#F6F8F7`, `#FFFFFF`, `#151918`) and Dark (`#34D399`, `#0D100F`, `#191E1B`, `#F6F8F7`) tokens plus semantic status tokens in `apps/web/src/styles/tokens.css`.
- **CSP-Compatible Zero-Flash Theme Init:** Persist theme preference (`light` | `dark` | `system`) in a cookie (`sidomni_theme`) so Next.js Server Components render the `class="dark"` / `data-theme` attribute on `<html>` during SSR; for `system`, use a **CSP nonce-tagged** minimal script (`nonce={cspNonce}`) — never `'unsafe-inline'`.
- Keep sidebar `#151918` with light text in both themes; verify `₹` glyph rendering and enforce `tabular-nums` on all financial/numeric columns.

---

## 2. Navigation & Responsive Layout
Show **only implemented and RBAC-authorized modules**:
- **Modules:** Overview (`/overview`), Orders (`/orders`), Catalogue (`/catalogue`), Inventory (`/inventory`), Sales Channels (`/channels`), Point of Sale (`/pos`), Purchasing (`/purchasing`), Customers (`/customers`), Analytics (`/analytics`), Finance (`/finance`), Settings (`/settings`).
- **Desktop (`≥1280px`):** Collapsible sidebar (`240px` / `64px` with `sidomni-icon.svg`), `56px` header with breadcrumbs, global search & command palette (`Ctrl/Cmd+K`), notification centre, theme toggle, org switcher, and user menu.
- **Tablet (`768px–1279px`):** Collapsed/drawer sidebar + horizontally scrollable tables with sticky primary identifier column.
- **Mobile (`<768px`):** Slide-over navigation drawer, `≥44px` touch targets, responsive stacked cards or scrollable tables, **zero hidden critical actions**.

---

## 3. Accessibility, Safety & Operational Controls (WCAG 2.2 AA)
- **Keyboard & Focus:** Full keyboard navigation, skip-to-content link, visible focus rings (`#059669` light / `#34D399` dark), `prefers-reduced-motion` respected across all transitions (`150–200ms`).
- **Accessible Forms & Tables:** Explicit `<label>` associations, `aria-invalid` + `aria-describedby` error messages, sortable/filterable server-paginated tables with `scope="col"` headers, column visibility, and saved views.
- **Safety Guardrails:**
  - **Unsaved-Change Warnings:** Prompt before navigating away from dirty forms (product edits, POs, settings).
  - **Destructive-Action Confirmations:** Explicit confirmation dialog naming the target record/impact before cancellations, refunds, deletions, or stock write-offs.
  - **Bulk-Operation Previews:** Show exact affected row count, validation warnings, and summary before executing bulk imports/updates.
  - **Sensitive Customer Data Masking:** Mask phone/email/address for marketplace-restricted orders and unprivileged roles (`+91 ••••••1234`), revealing only when authorized and audited.
- **Sync & Failure Transparency:**
  - Every channel card/header displays `health_status` (icon + label + colour) and **last successful sync timestamp** in `Asia/Kolkata`.
  - `/channels` provides a **Dead-Letter Queue (DLQ) & Failed-Job Recovery** view showing job ID, error summary, retry count, and manual Retry / Discard actions.
- **Honest States:** Every view implements Loading skeletons, Empty states, Error states (with `correlationId`), and Offline/Stale banners. Never render fake live stats, nonfunctional controls, or misleading success messages.
