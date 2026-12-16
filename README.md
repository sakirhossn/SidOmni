# SidOmni — Unified Commerce Management System

**Tagline:** One Platform. Every Channel.  
**Release:** Version 1.0 *(Production Acceptance Candidate — Code Frozen)*

SidOmni is a multi-tenant, Indian-market-ready Unified Commerce Management System (OMS, WMS, PIM, Inventory Ledger, Purchasing, POS, Returns/RTO, GST Finance, and Marketplace Integrations) built as a `pnpm` + Turborepo monorepo with strict PostgreSQL `FORCE ROW LEVEL SECURITY`, TOTP MFA (`aal2`), and `BIGINT` paise + `DECIMAL(18,6)` financial arithmetic.

---

## Architecture & Modules

- **`apps/web`** — Next.js App Router frontend implementing the **Graphite & Neo Mint** design system ([docs/design.md](./docs/design.md)) with self-hosted Geist Sans & Geist Mono fonts, CSP-compatible Light/Dark/System themes, collapsible desktop sidebar, mobile navigation drawer, and WCAG 2.2 AA accessibility across 32 routes.
- **`apps/api`** — NestJS modular monolith REST API (`/api/v1`) enforcing Supabase Auth JWT verification (`ES256`/`RS256` JWKS), TOTP MFA (`aal2`), `10 min` step-up re-authentication, CSRF double-submit + `Origin` protection, deny-by-default RBAC, `ThrottlerGuard` + persistent `auth_rate_limits` login cooldowns, `SafeExceptionFilter` redaction, and immutable `audit_logs`.
- **`apps/worker`** — Standalone PostgreSQL-backed (`pg-boss`) background worker with graceful `SIGTERM`/`SIGINT` shutdown, structured JSON logging, `worker_heartbeats`, outbox recovery, reservation expiry sweeps, and scheduled channel reconciliation.
- **`packages/database`** — Prisma schema + 18 forward-only SQL migrations with least-privilege roles (`sidomni_migrator`, `sidomni_app` with `NOBYPASSRLS`, `sidomni_maintenance`) and `FORCE ROW LEVEL SECURITY`.
- **`packages/channel-adapters`** — Capability-declared marketplace adapters for **Shopify**, **Amazon SP-API**, **Flipkart Seller API**, and **Meesho** (file-based).
- **`packages/shared`** — Shared Zod environment validation, RBAC role/permission matrix, INR paise formatting, canonical payload hashing, and sensitive data redaction.
- **`packages/config`** — Shared strict TypeScript and ESLint flat configurations.

### Implemented Operational Modules

1. **Master Catalogue (PIM) & Barcodes:** Simple/Variable/Bundle products, tenant-scoped SKUs, HSN/GST rates, Code 128/EAN-13/UPC-A barcodes, `bwip-js` SVG labels, and private magic-byte-validated media.
2. **Locations & Inventory Ledger:** Warehouses, retail stores, bins, `user_location_access` scoping, append-only `inventory_movements` (`REVOKE UPDATE/DELETE`), `SELECT ... FOR UPDATE` concurrency control, and weighted-average `BigInt` paise + `DECIMAL(18,6)` valuation.
3. **Unified OMS & Invoicing:** Multi-channel orders, stock reservation, shipment tracking, GST tax invoices, partial credit notes across mixed GST rates, and idempotent allocation.
4. **Marketplace Channels:** Shopify, Amazon SP-API (LWA OAuth, MFN/AFN), Flipkart Seller API, and Meesho file-based workflows with AES-256-GCM encrypted credentials (`ACTIVE_KEY_VERSION`).
5. **WMS, Purchasing & POS:** Pick-lists, PO/GRN/supplier payments, and in-store POS checkout with `sessionStorage` checkout-key recovery.
6. **Returns, Finance & Analytics:** Split restock/damaged return inspection, historical COGS invariance, marketplace settlement import/reconciliation with canonical duplicate detection, GST exports, and analytics.

---

## Prerequisites

- **Node.js:** `22.14.0` LTS (`.node-version`; compatible with `>=22.12.0`).
- **pnpm:** `12.16.1` (`corepack enable` or standalone `pnpm`).
- **PostgreSQL 16+:** Via Docker Desktop (`infrastructure/docker-compose.yml`), native PostgreSQL, or a dedicated dev/staging Supabase project.
- **Supabase Project:** Dedicated dev/staging project for Auth (JWKS + TOTP MFA).

---

## Quick Start (Installation & Local Staging)

1. **Install dependencies:**
   ```bash
   pnpm install --frozen-lockfile
   ```

2. **Configure environment variables:**
   Copy `.env.example` to `.env.local` and fill in your **non-production** PostgreSQL and Supabase credentials. Never commit `.env*` files.
   - **Windows (PowerShell):** `Copy-Item .env.example .env.local`
   - **Linux / macOS:** `cp .env.example .env.local`

3. **Provision PostgreSQL & least-privilege roles:**
   - **Docker:** `docker compose -f infrastructure/docker-compose.yml up -d postgres`
   - **Native PostgreSQL 16+:** Run `infrastructure/postgres/init-roles.sql` as superuser on `sidomni_dev`.

4. **Generate Prisma client, migrate & verify RLS:**
   *(Ensure `.env.local` variables are exported in your shell before running `db:migrate` and `db:rls:verify`.)*
   ```bash
   pnpm db:generate
   pnpm db:migrate
   pnpm db:rls:verify
   ```

5. **Build & start services:**
   ```bash
   pnpm build
   pnpm --filter @sidomni/api start
   pnpm --filter @sidomni/worker start
   pnpm --filter @sidomni/web start
   ```
   - Web UI: `http://localhost:3000`
   - API Liveness: `http://localhost:3001/api/v1/health/live`
   - API Readiness: `http://localhost:3001/api/v1/health/ready` (header `X-Health-Token: $HEALTH_CHECK_TOKEN`)

6. **Run quality, security & E2E verification:**
   ```bash
   pnpm lint
   pnpm typecheck
   pnpm test
   pnpm security:audit
   node scripts/verify-phase08-pregate.mjs
   node scripts/verify-backup-restore-drill.mjs
   # Start @sidomni/api with SUPABASE_USE_LEGACY_HS256=true for synthetic HS256 JWT E2E tests:
   pnpm test:e2e
   ```

---

## Documentation Index

| Document | Purpose |
|---|---|
| [Installation & Environment Setup](./docs/ENVIRONMENT-SETUP.md) | Windows/Linux/macOS & Supabase setup |
| [Deployment & Rollback Guide](./docs/DEPLOYMENT.md) | Staging/Production config, rollback & hosting requirements |
| [Production Readiness Checklist](./docs/PRODUCTION-READINESS-CHECKLIST.md) | Release gates, verified test results & blockers |
| [System Architecture](./docs/ARCHITECTURE.md) | Modular monolith, worker & ADR overview |
| [Security Architecture](./docs/SECURITY.md) | OWASP ASVS L2 controls, RLS, MFA & AES-256-GCM |
| [Backup & Recovery Guide](./docs/BACKUP-RECOVERY.md) | RPO/RTO, PITR & restoration drill |
| [Permanent Agent Rules](./AGENTS.md) | Mandatory engineering & security rules |
