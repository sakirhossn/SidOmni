# SidOmni — Phase 02.1 Final Verification & Remediation Report

**Date:** 2026-12-15  
**Status:** Phase 02.1 **COMPLETE** *(Awaiting explicit user approval before Phase 03)*  
**Phase 03 Status:** **NOT STARTED**

---

## 1. Independent Review Findings, Root Causes & Implemented Corrections

| Finding | Root Cause | Affected Files | Implemented Correction | Verification |
|---|---|---|---|---|
| **Redundant `SidOmni-design-kit.zip`** | Extracted assets already existed in `docs/design.md` and `assets/branding/` | `SidOmni-design-kit.zip`, `docs/PROJECT-STATUS.md` | Verified all 4 archive entries match extracted files, then deleted ZIP | `Test-Path SidOmni-design-kit.zip` -> `False` |
| **Transfer Concurrency** | `dispatchTransfer` / `receiveTransfer` read `status` before acquiring row locks; `immediate` transfers ran in separate transactions | `apps/api/src/modules/inventory/inventory.service.ts` | Locked `stock_transfers` row `FOR UPDATE` inside `runWithRetry` (handles `40001`/`40P01`), re-validated status after lock, made `immediate` transfers single-transaction | `verify-phase02_1-hardening.mjs` PASS [1]: concurrent dispatch/receipt with different keys allows 1, rejects 1 |
| **Reversal Concurrency & Transfer Reversals** | `reverseMovement` lacked pre-insert serialization on the original movement and allowed reversing transfer entries; `sidomni_app` lacks `UPDATE` on `inventory_movements` (so `FOR UPDATE` on `inventory_movements` fails) | `apps/api/src/modules/inventory/inventory.service.ts`, `0004` unique index | Used `pg_advisory_xact_lock` + balance `FOR UPDATE` + `inventory_movements_reversed_unique_idx`; blocked `REVERSAL`, `TRANSFER_DISPATCH`, `TRANSFER_RECEIPT` | `verify-phase02_1-hardening.mjs` PASS [2] |
| **Location Auth & Idempotency Replay** | `mutateStock`/`reverseMovement` checked idempotency before `assertLocationAccess`; `listTransfers` & `reconcileBalancesWithLedger` lacked `allowedLocs` filter; idempotency keys weren't bound to payload | `inventory.service.ts`, `0005_phase02_1_hardening/migration.sql` | Validated `assertLocationAccess` first; added `idempotency_operation` & `idempotency_hash` SHA-256 binding; scoped `listTransfers` & `reconcileBalancesWithLedger` to `allowedLocs` | `verify-phase02_1-hardening.mjs` PASS [1], [3] |
| **Import/Export Permissions & Lifecycle** | `import:execute` bypassed business permissions; `confirmImport` lacked atomic claiming, row-level tracking, retry/cancel, and real worker execution | `imports.service.ts`, `imports.controller.ts`, `apps/worker/src/main.ts`, `0005` | Enforced operation-specific permissions (`catalogue:write`, `inventory:adjust`, `location:manage`) in service & worker; added `import_job_rows`, atomic `UPDATE ... RETURNING` claiming, `PARTIALLY_FAILED`/`CANCELLED`, `retryImport`, and worker membership/role revalidation | `verify-phase02_1-hardening.mjs` PASS [4] |
| **Spreadsheet Archive Validation** | Hand-rolled ZIP header loop could miss malformed/ratio-bomb ZIPs | `imports.service.ts`, `phase02-rbac-security.test.ts` | Replaced with `AdmZip` (`validateXlsxZipArchive`) enforcing valid ZIP structure, `<= 100` entries, `<= 20 MB` actual decompressed bytes, `<= 100:1` compression ratio, macro/formula rejection, duplicate/invalid header rejection | `phase02-rbac-security.test.ts` (4/4 passed) |
| **Export Truncation** | `exportRecords` capped `limit: 1000` | `imports.service.ts`, `imports.controller.ts` | Paginated in batches of 100 until `totalPages`, respecting filters/locations/cost permissions; added `export_jobs` with `expiresAt` | `verify-phase02_1-hardening.mjs` PASS [6] (`1,055` rows exported) |
| **Low-Stock Pagination & Summary** | `lowStockOnly` filtered in JS after `take: limit`; summary cards summed only current page | `inventory.service.ts`, `apps/web/src/app/(dashboard)/inventory/page.tsx` | Moved `lowStockOnly` filter and `SUM(...)` summary into PostgreSQL SQL before `LIMIT/OFFSET` | `verify-phase02_1-hardening.mjs` PASS [6] |
| **Bundle Availability Across Locations** | Virtual kit availability summed component balances across separate warehouses | `catalogue.service.ts` | Added `pg_advisory_xact_lock` for cycle checks, rejected nested bundles explicitly, and computed `immediatelyFulfillableQty` per-location separately from `orgWideTheoreticalQty` | `verify-phase02_1-hardening.mjs` PASS [5] |
| **Transfer `BigInt` Serialization & UI A11y** | `createTransfer`/`dispatch`/`receive` returned raw `BigInt` `totalCostPaise`; `LoadingSkeleton` `div` had `aria-label` without `role="status"` | `inventory.service.ts`, `states.tsx`, `transfers/page.tsx` | Added `serializeTransfer` (`safePaiseOut`), fixed `transfers` `useCallback` loop, added `role="status"` to `LoadingSkeleton` | `pnpm test:e2e` (`14/14` passed, `0` axe violations) |

---

## 2. Executed Verification Summary

| Check | Result | Observed Evidence |
|---|---|---|
| `pnpm db:migrate` | **PASSED** | Applied `0005_phase02_1_hardening` as `sidomni_migrator` |
| `pnpm db:rls:verify` | **PASSED** | `sidomni_app` (`rolsuper=false, rolbypassrls=false, fail-closed=true`) |
| `node scripts/verify-phase02-db.mjs` | **PASSED** | `8/8` real PostgreSQL 16 checks |
| `node scripts/verify-phase02_1-hardening.mjs` | **PASSED** | `6/6` concurrency, security, scale (`1,055` exported rows), worker, and bundle checks |
| `pnpm test` | **PASSED** | `43` unit & regression tests (`14` shared, `2` database, `24` api, `2` worker, `1` web) |
| `pnpm test:e2e` | **PASSED** | `14/14` Playwright E2E + `@axe-core/playwright` WCAG 2.2 AA tests (including authenticated Phase 02 operational flows, unauthorized role block, `360px`/`768px`/`1024px`/`1440px`, screenshots in `test-results/screenshots/`) |
| `pnpm lint`, `pnpm typecheck`, `pnpm build` | **PASSED** | `0` lint errors, `7/7` typecheck tasks, `22` Next.js routes built |
| `pnpm security:audit` & `check-secrets.mjs` | **PASSED** | `0` Critical/High vulnerabilities; `0` secrets in source files |

---

## 3. Remaining Limitations & Phase 01 Dev Account Note

1. **External CLI Scanners:** `gitleaks`, `semgrep`, `trivy`, and `osv-scanner` are configured in `.github/workflows/ci.yml` and remain unexecuted locally on Windows.
2. **Supabase Dev Email Confirmation:** Restore **Confirm email = ON** and disable public signup in Supabase Dashboard (**Authentication → Providers → Email**). Live recovery email delivery in `verify-phase01-live.mjs` remains rate-limited (`429 over_email_send_rate_limit`) on Supabase's free built-in SMTP.
3. **Cloud Deployment:** Managed KMS, S3/GCS private storage, and production hosting remain deferred to Phase 08.
