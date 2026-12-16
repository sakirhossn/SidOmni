# SidOmni — System Architecture & ADRs

**Version:** 1.1  
**Status:** Phase 00 Hardened Design  
**Authoritative References:** [MASTER-SPECIFICATION.md](./MASTER-SPECIFICATION.md), [design.md](./design.md)

---

## 1. Architectural Style

SidOmni uses a **Modular Monolith** backend (`apps/api`) paired with a **separate Background Worker** (`apps/worker`) and a **Next.js App Router frontend** (`apps/web`), sharing strict TypeScript contracts in a `pnpm` + Turborepo monorepo.

```mermaid
flowchart TB
    User["Browser / PWA (Desktop, Tablet, Mobile)"]
    Channels["External Channels & Events\n(Amazon SP-API/SQS, Flipkart, Shopify, WooCommerce, Custom)"]

    subgraph App["SidOmni Platform"]
        Web["apps/web\nNext.js (App Router, React, Tailwind, shadcn/ui)"]
        Api["apps/api\nNestJS Modular Monolith (/api/v1, RBAC, MFA, CSRF)"]
        Worker["apps/worker\npg-boss Worker (Sync, Imports/Exports, Reconciliation, Alerts)"]
    end

    subgraph Data["Managed Infrastructure"]
        Auth["Managed Auth (Supabase Auth + TOTP MFA)"]
        DB["PostgreSQL 16+ (FORCE RLS + pg-boss Queue)"]
        Storage["Private Object Storage (Signed URLs)"]
        Secrets["Managed Secret Store / KMS"]
    end

    User -->|HTTPS| Web
    Web -->|Authenticated API + CSRF| Api
    Channels -->|Provider-Specific Auth/Webhooks| Api
    Api --> Auth
    Api --> DB
    Api --> Storage
    Worker --> DB
    Worker --> Storage
    Worker -->|Official APIs + SSRF Guards| Channels
    Api -.-> Secrets
    Worker -.-> Secrets
```

---

## 2. Complete Project Folder Hierarchy

```text
SidOmni/
├── .agents/rules/sidomni-workspace-rules.md
├── .github/workflows/
│   ├── ci.yml                         # Lint, typecheck, unit/integration/RLS tests, Gitleaks, Semgrep, OSV
│   └── deploy.yml                     # Manual-approval staging/prod deployment
├── assets/
│   └── branding/                      # sidomni-logo.svg, sidomni-icon.svg, sidomni-brand-reference.png
├── apps/
│   ├── web/                           # Next.js App Router (Frontend + PWA)
│   ├── api/                           # NestJS Modular Monolith (REST /api/v1)
│   └── worker/                        # Standalone Worker (no HTTP ingress; health heartbeat in DB/ops)
├── packages/
│   ├── database/                      # Prisma schema, SQL migrations, RLS/role scripts
│   ├── shared/                        # Zod schemas, integer-paise/decimal math, error codes
│   ├── channel-adapters/              # Independent capability-declared channel adapters
│   └── config/                        # Shared ESLint, strict TSConfig, Tailwind presets
├── docs/                              # SRS, Architecture, DB, API, Security, UI/UX, Roadmap, Status
├── docker/                            # Dockerfile.web, Dockerfile.api, Dockerfile.worker, docker-compose.yml
├── .env.example                       # Placeholder variables only
├── AGENTS.md
├── package.json
├── pnpm-workspace.yaml
└── turbo.json
```

---

## 3. Architecture Decision Records (ADRs)

- **ADR-001 (Modular Monolith + Separate Worker):** Preserves ACID transactions across OMS/Inventory/Finance while isolating long-running syncs and exports.
- **ADR-002 (PostgreSQL `pg-boss` Queue):** Enables transactional outbox enqueueing in the same DB transaction as order/webhook persistence; Redis/BullMQ deferred until throughput requires it.
- **ADR-003 (Integer Paise + Exact Decimal Intermediate Math):** Stores money as `BIGINT` paise and computes intermediate tax/cost in `DECIMAL(18,6)` with `ROUND_HALF_UP`.
- **ADR-004 (Supabase Auth + NestJS RBAC + `FORCE ROW LEVEL SECURITY`):** Managed identity + TOTP MFA (`aal2`) paired with server-side RBAC and transaction-local `SET LOCAL app.current_org_id` using non-owner `sidomni_app` role.
- **ADR-005 (AES-256-GCM Envelope Encryption):** Unique 12-byte nonce per encryption, AAD binding `org:channel:key_version`, key stored separately from DB credentials.
- **ADR-006 (Authoritative Design System):** [design.md](./design.md) tokens, Geist fonts, and `assets/branding/` SVGs with CSP-compatible SSR theme initialization.
- **ADR-007 (Unified Inventory & Order Engine for WMS/Purchasing/POS):** Phase 06 WMS (`pick_lists`, `cycle_count_sessions`), Purchasing (`suppliers`, `purchase_orders`, `goods_receipt_notes`, `supplier_invoices`, `supplier_payments`), and POS (`pos_registers`, `pos_sessions`, `pos_payments`) all mutate stock exclusively through `executeStockMutationInTx` and issue POS sales/GST invoices through `orders` + `invoices` + `invoice_sequences`.
- **ADR-008 (Phase 07 Operational Finance, GST & Historical COGS Analytics):** `FinanceModule` (`apps/api/src/modules/finance`) aggregates existing `invoices`, `credit_notes`, `supplier_invoices`, `supplier_payments`, `pos_payments`, and `marketplace_settlements` without creating a parallel accounting ledger. Historical COGS and profitability are computed from immutable `inventory_movements` (`STOCK_ISSUE`) `unit_cost_paise` snapshots rather than mutable `product_variants.avg_cost_paise`.
