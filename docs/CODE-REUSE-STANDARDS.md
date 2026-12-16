# SidOmni — Code Reuse & Technical Debt Prevention Standards

**Status:** Mandatory across all phases (Phase 05.1+)  
**Authoritative Reference:** [AGENTS.md](../AGENTS.md)

---

## 1. Reuse-First Development Rules

1. Follow a reuse-first development approach.
2. Before implementing any feature, search the entire repository for existing equivalent functionality.
3. Reuse existing functions, services, components, utilities, hooks, validation schemas, types and database models wherever appropriate.
4. Extend existing implementations before creating new ones.
5. Maintain a single authoritative implementation for each shared business rule.
6. Never duplicate business logic across the API, worker, frontend or marketplace adapters.
7. Never introduce unnecessary dependencies, wrappers, abstractions, files or database tables.
8. Follow DRY, KISS and YAGNI principles.
9. Do not introduce speculative functionality for unapproved future requirements.
10. Remove superseded and genuinely unused code after verifying dependencies.
11. Do not sacrifice security, readability, accessibility, data integrity or performance merely to reduce lines of code.
12. Introduce new code only when an existing implementation cannot reasonably satisfy the requirement.
13. Apply these rules to every future phase automatically.

---

## 2. Authoritative Shared Modules

| Domain | Authoritative Location |
|---|---|
| Money math, `parseInrToPaise`, RBAC permissions, `serializeCanonicalPayload`, spreadsheet cell sanitization, error codes | `packages/shared/src/` (`@sidomni/shared`) |
| Managed `PgBoss` queue client (`QueueService`), structured security logging (`SafeExceptionFilter`) | `apps/api/src/common/` |
| Tenant RLS transaction wrapper (`runInTenantTransaction`), inventory ledger (`executeStockMutationInTx`, `computeVariantAvailableToSellInTx`), location scope (`resolveAuthorizedLocationScope`, `assertAuthorizedLocation`) | `packages/database/src/tenant-context.ts`, `packages/database/src/inventory-core.ts` |
| OMS locking, virtual-kit expansion/snapshots, stock reservation, and cancellation (`lockOrderAndItemsForUpdate`, `getVirtualKitSnapshotInTx`, `expandVariantComponentsInTx`, `reserveOrderItemInTx`, `cancelOrderInTx`, `deriveSubKey`) | `packages/database/src/oms-core.ts` |
| Channel sync engine & order ingestion (`executeChannelSyncJob`, `ingestNormalizedChannelOrderInTx`) | `packages/database/src/channel-sync-engine.ts` |
| Channel adapters, SSRF guards, AES-256-GCM encryption, Zod response schemas | `packages/channel-adapters/src/` |
| UI primitives (Buttons, Inputs, Cards, Tables, Badges, Loading/Empty/Error States, Layout, Theme) | `apps/web/src/components/ui/`, `apps/web/src/components/layout/`, `apps/web/src/components/theme/` |

---

## 3. Mandatory Feature Development Process

For every future feature:
1. Search existing code.
2. Identify reusable functionality.
3. Extend existing implementations where appropriate.
4. Justify any necessary new code or dependency.
5. Implement the smallest maintainable solution.
6. Test the feature and all affected existing functionality.
7. Remove confirmed redundant code.
8. Update project documentation.
