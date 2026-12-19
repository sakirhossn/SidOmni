<p align="center">
  <img src="./assets/branding/sidomni-logo.svg" alt="SidOmni" width="220" />
</p>

<h1 align="center">SidOmni — Unified Commerce Management System</h1>

<p align="center">
  <strong>One Platform. Every Channel.</strong><br/>
  Multi-tenant OMS, WMS, PIM, Inventory Ledger, Purchasing, POS, Returns/RTO, GST Finance &amp; Marketplace Integrations
</p>

<p align="center">
  <a href="https://github.com/sakirhossn/SidOmni/actions/workflows/ci.yml">
    <img src="https://github.com/sakirhossn/SidOmni/actions/workflows/ci.yml/badge.svg" alt="SidOmni CI" />
  </a>
  <img src="https://img.shields.io/badge/Node.js-22.14%20LTS-339933?logo=node.js&logoColor=white" alt="Node.js 22.14 LTS" />
  <img src="https://img.shields.io/badge/pnpm-12.16.1-F69220?logo=pnpm&logoColor=white" alt="pnpm 12.16.1" />
  <img src="https://img.shields.io/badge/PostgreSQL-16%2B%20FORCE%20RLS-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL 16+ FORCE RLS" />
  <img src="https://img.shields.io/badge/Security-OWASP%20ASVS%20L2-10B981" alt="OWASP ASVS L2" />
  <img src="https://img.shields.io/badge/Release-v1.0%20Frozen%20Candidate-0F172A" alt="Release v1.0 Frozen Candidate" />
</p>

---

## Why SidOmni?

SidOmni is an Indian-market-ready, enterprise-hardened commerce operating system engineered around **strict multi-tenant isolation**, **append-only financial & inventory ledgers**, and **zero-trust security**:

- **Multi-Tenant Isolation (`FORCE ROW LEVEL SECURITY`):** Every tenant-scoped table enforces `ENABLE` + `FORCE ROW LEVEL SECURITY` with least-privilege runtime role `sidomni_app` (`NOBYPASSRLS`) and transaction-local `SET LOCAL app.current_org_id`.
- **Financial & Tax Precision (`BigInt` Paise + `DECIMAL(18,6)`):** Eliminates floating-point drift across mixed-rate GST invoices, partial credit notes, historical COGS return reversals, and marketplace settlements.
- **OWASP ASVS Level 2 Security:** Supabase Auth (`ES256`/`RS256` JWKS), mandatory TOTP MFA (`aal2`) for privileged roles, 10-minute step-up re-authentication, CSRF double-submit + `Origin` checks, persistent DB-backed login cooldowns (`auth_rate_limits`), AES-256-GCM credential encryption (`ACTIVE_KEY_VERSION`), and immutable `audit_logs`.
- **Transactional Outbox & Concurrency:** `SELECT ... FOR UPDATE` deterministic stock locking, negative-stock prevention, and PostgreSQL-backed `pg-boss` worker with lease recovery and heartbeats.

---

## Architecture Overview

```mermaid
flowchart LR
    U["Web / Mobile Browser\n(Next.js App Router, WCAG 2.2 AA)"] -->|HTTPS + CSRF + Origin| A["apps/api\n(NestJS /api/v1, RBAC, MFA)"]
    M["Marketplaces\n(Shopify, Amazon, Flipkart, Meesho)"] -->|Webhooks / OAuth / API| A
    A -->|JWT / TOTP MFA| S["Supabase Auth"]
    A -->|sidomni_app NOBYPASSRLS| P["PostgreSQL 16+\n(FORCE RLS + pg-boss)"]
    W["apps/worker\n(pg-boss, Sweeps, Sync)"] -->|sidomni_app NOBYPASSRLS| P
    W -->|Signed / SSRF-Guarded| M
```

### Monorepo Structure

```text
SidOmni/
├── apps/
│   ├── web/                    # Next.js App Router UI (Graphite & Neo Mint, Light/Dark, 32 routes)
│   ├── api/                    # NestJS modular monolith REST API (/api/v1)
│   └── worker/                 # Standalone pg-boss background worker & scheduled sweeps
├── packages/
│   ├── database/               # Prisma schema, 19 SQL migrations, RLS & role verification
│   ├── channel-adapters/       # Capability-declared Shopify, Amazon SP-API, Flipkart & Meesho adapters
│   ├── shared/                 # Zod env validation, RBAC matrix, INR paise math, canonical hashing
│   └── config/                 # Shared strict TypeScript & ESLint flat configs
├── infrastructure/             # Docker Compose & PostgreSQL least-privilege role bootstrap (init-roles.sql)
├── scripts/                    # Verification, performance benchmark, secret scan & DR drill scripts
├── tests/e2e/                  # Playwright E2E + @axe-core/playwright WCAG 2.2 AA suites
└── docs/                       # Architecture, Security, Deployment, DR, SRS & Design System v1.0
```

---

## Core Operational Modules

| Module | Key Capabilities |
|---|---|
| **Master Catalogue (PIM) & Barcodes** | Simple, Variable & Bundle products; tenant-scoped SKUs; HSN/GST slabs; Code 128/EAN-13/UPC-A barcodes; `bwip-js` SVG labels; magic-byte-validated private media |
| **Locations & Inventory Ledger** | Warehouses, retail stores & bins; `user_location_access` scoping; append-only `inventory_movements` (`REVOKE UPDATE/DELETE`); weighted-average COGS & reconciliation |
| **Unified OMS & Invoicing** | Multi-channel order ingestion, stock reservation, shipment tracking, GST tax invoices, partial mixed-rate GST credit notes, and idempotent allocation |
| **Marketplace Channels** | Shopify, Amazon SP-API (LWA OAuth, MFN/AFN), Flipkart Seller API, and Meesho file-based workflows with versioned AES-256-GCM credentials |
| **WMS, Purchasing & POS** | Pick-list workflows, PO/GRN/supplier payments, and in-store POS checkout with `sessionStorage` checkout-key recovery |
| **Returns, Finance & Analytics** | Split restock/damaged return inspection, historical COGS invariance, settlement import/reconciliation with canonical duplicate detection, and GST exports |

---

## Quick Start (Local Development & Staging)

### Prerequisites

- **Node.js:** `22.14.0` LTS (`.node-version`; compatible with `>=22.12.0`)
- **pnpm:** `12.16.1`
- **PostgreSQL 16+:** Local Docker (`infrastructure/docker-compose.yml`), native PostgreSQL, or Supabase
- **Supabase Project:** Dedicated dev/staging project for Auth (JWKS + TOTP MFA)

### 1. Install & Configure

```bash
pnpm install --frozen-lockfile
cp .env.example .env.local   # Windows PowerShell: Copy-Item .env.example .env.local
```

Fill in **non-production** PostgreSQL and Supabase values in `.env.local` (never commit `.env*` files). See [docs/ENVIRONMENT-SETUP.md](./docs/ENVIRONMENT-SETUP.md) for detailed secret generation and Supabase Dashboard settings.

### 2. Provision Database, Migrate & Verify RLS

```bash
# Optional local PostgreSQL 16 via Docker:
docker compose -f infrastructure/docker-compose.yml up -d postgres

# Export .env.local variables into your shell, then run:
pnpm db:generate
pnpm db:migrate
pnpm db:rls:verify
```

### 3. Build & Start Services

```bash
pnpm build
pnpm --filter @sidomni/api start
pnpm --filter @sidomni/worker start
pnpm --filter @sidomni/web start
```

- **Web UI:** `http://localhost:3000`
- **API Liveness:** `http://localhost:3001/api/v1/health/live`
- **API Readiness:** `http://localhost:3001/api/v1/health/ready` (requires header `X-Health-Token: $HEALTH_CHECK_TOKEN`)

### 4. Verification Suite

```bash
pnpm ci:validate
pnpm lint
pnpm typecheck
pnpm test
pnpm security:audit
pnpm audit
node scripts/verify-phase08-pregate.mjs
node scripts/verify-backup-restore-drill.mjs
# For synthetic HS256 JWT Playwright tests, run @sidomni/api with SUPABASE_USE_LEGACY_HS256=true:
pnpm test:e2e
```

---

## Documentation

| Document | Description |
|---|---|
| [Environment Setup Guide](./docs/ENVIRONMENT-SETUP.md) | Windows/Linux/macOS installation, secret generation & Supabase Auth setup |
| [Deployment & Rollback Guide](./docs/DEPLOYMENT.md) | DigitalOcean `BLR1` checklist, rollback procedure & hosting requirements |
| [Oracle Cloud Always Free Guide](./docs/ORACLE-CLOUD-FREE-TIER-DEPLOYMENT.md) | OCI Ampere A1 ARM64 (`2 OCPU / 12 GB`), [ARM64 Report](./docs/ARM64-COMPATIBILITY-REPORT.md) & [Self-Hosted PG Backups](./docs/SELF-HOSTED-POSTGRESQL-BACKUP-GUIDE.md) |
| [Final Development Closure Report](./docs/FINAL-DEVELOPMENT-CLOSURE-REPORT.md) | Complete v1.0.0-rc closure summary & externally gated items |
| [Production Readiness Checklist](./docs/PRODUCTION-READINESS-CHECKLIST.md) | Release gates, verified test results, cutover checklist & known limitations |
| [Release Notes (v1.0.0-rc)](./docs/RELEASE-NOTES-v1.0.0-rc.md) | Release candidate summary, security/supply-chain fixes & approval gates |
| [Channel Integration Guide](./docs/CHANNEL-INTEGRATION-GUIDE.md) | Shopify, WooCommerce & Custom Web setup, HMAC & AES-256-GCM security |
| [Marketplace Guides](./docs/INTEGRATIONS.md) | Secure setup for [Amazon](./docs/AMAZON-INTEGRATION-GUIDE.md), [Flipkart](./docs/FLIPKART-INTEGRATION-GUIDE.md) & [Meesho](./docs/MEESHO-INTEGRATION-GUIDE.md) |
| [System Architecture](./docs/ARCHITECTURE.md) | Modular monolith, worker topology & Architecture Decision Records (ADRs) |
| [Security Architecture](./docs/SECURITY.md) | OWASP ASVS L2 controls, RLS, MFA, CSRF, AES-256-GCM & release gates |
| [Backup & Recovery Guide](./docs/BACKUP-RECOVERY.md) | RPO/RTO targets, PITR requirements & restoration drill procedure |
| [Phase 11 Staging Readiness](./docs/PHASE-11-STAGING-READINESS-REPORT.md) | Module audit, [Staging Architecture](./docs/STAGING-ARCHITECTURE.md), [Cost Estimates](./docs/INFRASTRUCTURE-COST-ESTIMATE.md), [Cutover Runbook](./docs/PRODUCTION-CUTOVER-RUNBOOK.md) & [Rollback Plan](./docs/RELEASE-ROLLBACK-PLAN.md) |
| [Master Future Expansion Roadmap](./docs/SIDOMNI-FUTURE-EXPANSION-ROADMAP.md) | Phases 12–18 roadmap, [Future Feature Backlog (43 items)](./docs/FUTURE-FEATURE-BACKLOG.md) & [Future Architecture Plan](./docs/FUTURE-ARCHITECTURE-PLAN.md) |
| [Design System v1.0](./docs/design.md) | Authoritative Graphite & Neo Mint visual tokens, typography & accessibility |
| [Permanent Agent Rules](./AGENTS.md) | Mandatory engineering, security & release governance rules |
