# SidOmni — Future Modular Architecture Plan

**Last Updated:** 2026-12-19  
**Authoritative Baseline:** [ARCHITECTURE.md](./ARCHITECTURE.md), [SECURITY.md](./SECURITY.md), [design.md](./design.md)

---

## 1. Current vs. Future Modular Monolith Architecture

SidOmni's current **NestJS Modular Monolith (`apps/api`) + Next.js App Router (`apps/web`) + Standalone `pg-boss` Worker (`apps/worker`) + PostgreSQL 16 (`FORCE RLS`) + Supabase Auth** remains the authoritative foundation. We explicitly avoid premature microservices.

```mermaid
flowchart TB
    Web["apps/web (Next.js App Router)\nGraphite & Neo Mint · WCAG 2.2 AA"] -->|HTTPS + CSRF + Origin| Api["apps/api (NestJS Modular Monolith)\nAuthGuard → RbacGuard → CapabilityGuard"]
    Api -->|FORCE RLS + SET LOCAL app.current_org_id| DB["PostgreSQL 16+\nCore Ledgers + Module Tables + pg-boss"]
    Worker["apps/worker (pg-boss)\nTenant-Scoped Queues & Sweeps"] --> DB
    Api -->|Adapter Registry| Adapters["packages/channel-adapters\nAmazon · Flipkart · Meesho · Shopify · Couriers · PGs"]
    Api -->|Feature Entitlements| CapReg["Capability & Feature Flag Registry\n(Server-Enforced, Default-Disabled for Future Modules)"]
```

---

## 2. Capability Registry & Server-Side Feature Management

Every optional or future module (`F12-*` through `F18-*`) will be governed by a central **Capability Registry** in `@sidomni/shared` and persisted per-organization in `organization_capabilities` (future migration when Phase 12+ begins):

- **Fields:** `featureId`, `featureName`, `module`, `version`, `status`, `priority`, `dependencies`, `enabledForOrg`, `requiredPermissions`, `requiredExternalConfig`, `pilotStatus`, `docLink`, `owner`.
- **Default-Disabled:** Future modules default to `enabled = false` until approved, tested, and enabled for an organization.
- **Server-Side Enforcement:** A NestJS `CapabilityGuard` (paired with `AuthGuard` and `RbacGuard`) enforces module enablement on API routes; hiding UI navigation never substitutes for server authorization.
- **Non-Destructive Disable:** Disabling a module hides new entry points while preserving all historical orders, invoices, inventory movements, and audit logs.
- **Emergency Kill Switch:** Org/platform admins can disable external sync or automation rules immediately via `organization_capabilities` without redeploying.

---

## 3. Standardized Integration Adapter Architecture

All future marketplace, courier (`F12-01`), payment gateway (`F13-06`), and accounting (`F16-02`) integrations extend `packages/channel-adapters`:
- **Capability Declaration:** Explicit boolean flags (`orders`, `products`, `inventory`, `prices`, `shipments`, `returns`, `settlements`, `webhooks`, `fileImport`, `fileExport`).
- **Standard Lifecycle:** `DISCONNECTED -> AUTH_REQUIRED -> CONNECTED -> SYNCHRONIZING -> PARTIALLY_SYNCED / SYNC_FAILED / AUTH_EXPIRED / REVOKED`.
- **Security & Reliability:** AES-256-GCM envelope encryption with AAD, SSRF host allowlists, HMAC webhook verification + replay protection, rate limiting, `pg-boss` retries + permanent vs transient dead-letter classification, and immutable `audit_logs`.

---

## 4. Database Extension & Scaling Strategy

- **Tenant Isolation:** Every new table must include `organization_id UUID NOT NULL`, `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and fail-closed `app.current_org_id` policies.
- **Forward-Only Migrations:** All migrations include indexes, backfill plans, staging verification, and forward-fix/rollback notes. Zero destructive migrations without explicit approval.
- **Ledger Invariants:** Inventory mutations flow exclusively through `executeStockMutationInTx`; financial documents preserve integer paise (`BigInt`) and immutable snapshots.
- **Measured Scaling (`F18-04`):** Introduce Redis caching, search indexing, read replicas, or worker queue isolation only after benchmarked latency/throughput bottlenecks justify the operational complexity.

---

## 5. Rollout & Rollback Strategy

- **Feature Branches:** One cohesive branch/PR per approved `Fxx-yy` specification (`docs/features/<FEATURE-ID>-<FEATURE-NAME>.md`).
- **Canary / Pilot Enablement:** Enable new modules per-organization in staging -> pilot org -> general availability.
- **Rollback:** Toggle kill switch / feature flag off -> revert container image tag -> preserve database schema compatibility.
