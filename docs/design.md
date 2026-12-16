# SidOmni — Design System

**Version:** 1.0 · Proposed implementation standard

**Product:** Unified Commerce Management System

**Tagline:** One Platform. Every Channel.

SidOmni centralizes orders, catalogues, inventory and operations across Amazon, Flipkart, Meesho, websites and physical shops. Design for efficient daily operations rather than a consumer storefront.

## 1. Brand identity

Use Graphite & Neo Mint: restrained neutral surfaces, emerald actions and mint accents. The logo concept is a geometric S ribbon representing connected commerce channels. Use the accompanying logo reference for visual direction; the SVG is a simplified, editable implementation of that concept. Keep the symbol legible at 16–32 px. Use the horizontal lockup for login, website and expanded navigation; use the symbol alone for favicon and collapsed navigation. Avoid stretching, heavy shadows and decorative effects.

## 2. Colour tokens

The following values are authoritative; do not copy conflicting values from the generated brand board.

| Token | Light | Dark |
|---|---|---|
| Primary | #047857 | #34D399 |
| Primary hover | #065F46 | #6EE7B7 |
| Primary foreground | #FFFFFF | #0D100F |
| Background | #F6F8F7 | #0D100F |
| Sidebar | #151918 | #151918 |
| Surface | #FFFFFF | #191E1B |
| Secondary surface | #EDF2EF | #252B28 |
| Foreground | #151918 | #F6F8F7 |
| Muted foreground | #64706B | #A3ADA7 |
| Border | #E2E8E5 | #303A34 |
| Selected background | #D1FAE5 | #12382B |
| Focus ring | #059669 | #34D399 |
| Success | #15803D | #86EFAC |
| Warning | #B45309 | #FCD34D |
| Error | #DC2626 | #FCA5A5 |
| Information | #0369A1 | #7DD3FC |
| Automation | #7C3AED | #C4B5FD |
| Neutral status | #475569 | #CBD5E1 |

Use #A7F3D0 for soft brand accents. Keep sidebar text light in both themes. Use status labels and icons in addition to colour. Validate all foreground/background pairs and interactive states against WCAG 2.2 AA; decorative borders are not sufficient for required control boundaries.

## 3. Typography

Use Geist Sans for the entire interface and Geist Mono only for identifiers, SKUs and technical logs. Both are available from https://vercel.com/font. Prefer self-hosted variable fonts with system fallbacks. Verify Indian rupee glyph rendering. Use tabular numerals for financial values and right-align numeric table columns.

| Element | Size | Weight |
|---|---|---|
| Wordmark | Context dependent | 700 |
| Page title | 28px | 600–700 |
| Section title | 20px | 600 |
| Card title | 16px | 600 |
| Body | 14px | 400 |
| Navigation / buttons | 14px | 500–600 |
| Table data | 13–14px | 400 |
| Labels | 12px | 500 |
| KPI values | 28–32px | 600 |

Body line height 1.5; headings 1.2–1.3. Do not use Inter merely because it appears on the generated reference board.

## 4. Interface architecture

Recommended stack: Tailwind CSS, shadcn/ui, Lucide icons. Adapt to the existing application stack rather than replacing working infrastructure solely for styling.

- Desktop: collapsible sidebar, compact header, contextual breadcrumbs, content workspace.
- Navigation: Overview, Orders, Catalogue, Inventory, Sales Channels, Customers, Analytics, Finance, Settings. Show only implemented and authorized modules.
- Dashboard: KPI cards, revenue trend, channel breakdown, recent orders and actionable exceptions.
- Orders and catalogue: searchable, filterable tables, pagination, bulk actions, column visibility, clear status labels and detail views.
- Mobile: drawer navigation, responsive cards or scrollable tables, accessible actions; never hide critical functionality.
- Support light, dark and system themes; persist preference and avoid theme flash.

## 5. Component rules

Use a 4px spacing grid (4, 8, 12, 16, 24, 32, 48). Cards: 12px radius; buttons and inputs: 8px; compact badges: 6px. Use subtle borders and minimal shadows. Default control height 36–40px; aim for 44px touch targets on mobile. Use 150–200ms transitions and respect reduced motion. Avoid glassmorphism, neon, gradients in operational UI, oversized cards and excessive whitespace. Logo artwork may use a restrained gradient.

Provide loading, empty, error, offline, disabled, hover, focus and selected states. Use confirmation for destructive actions, clear validation and accessible dialogs. Charts must include labels, legends or equivalent text, not colour alone. Use locale-aware INR formatting and dates; keep underlying values independent of display formatting.

## 6. Implementation instructions for coding agents

1. Inspect existing framework and components before editing.
2. Centralize semantic tokens in the global theme; map Tailwind and component styles to these tokens. Do not scatter hardcoded hex values across pages.
3. Configure Geist Sans and Geist Mono globally; use accessible fallback fonts.
4. Integrate the logo assets and theme-aware wordmark; use the icon for favicon.
5. Build shared layout and component primitives before applying them to modules.
6. Preserve existing business logic, authentication, integrations and data. Do not introduce mock production data or nonfunctional controls.
7. Verify keyboard navigation, visible focus, contrast, responsive layouts, both themes, table overflow and loading/error states.
8. Document changes and any deviations from this specification.

## 7. Assets and limitations

- `sidomni-logo.svg`: editable horizontal logo for light surfaces.
- `sidomni-icon.svg`: standalone symbol.
- `sidomni-brand-reference.png`: original generated visual reference; its typography and colour labels are not authoritative.

The SVG artwork is a simplified interpretation, not an exact vector trace of the generated image. Trademark clearance and production accessibility testing have not been completed. This document specifies design, not backend architecture or marketplace integration requirements.
