# SidOmni — Phase 01 Final Live Verification Report

**Date:** 2026-12-14  
**Status:** Phase 01 Live Verification **COMPLETE** *(Awaiting explicit user approval before Phase 02)*  
**Phase 02 Status:** **NOT STARTED**

---

## 1. Defects Discovered & Fixed During Live Verification

1. **Challenge-Based Step-Up Session Validity (`apps/api/src/modules/auth/auth.controller.ts`):**
   - `verifyStepUp` now updates `user_sessions` via `updateMany` conditioned on `status = 'ACTIVE'`, `revokedAt IS NULL`, and `expiresAt > now` after `verifyTotpWithProvider(...)`, rejecting revoked/expired sessions with `401 SESSION_EXPIRED` without writing `STEP_UP_VERIFIED` or issuing cookies.
   - Regression test added in `apps/api/src/security/__tests__/session-lifecycle.test.ts`.
2. **NestJS Constructor DI Under `tsx watch` (`apps/api/src/**`):**
   - Added explicit `@Inject(...)` parameter decorators on `AuthGuard`, `RbacGuard`, `AuthController`, `AdminController`, and `HealthController` so runtime DI resolves identically under both `tsx watch` (dev) and `tsc` (`dist/main.js`).
3. **Last-Owner Lock Table Privilege (`apps/api/src/modules/admin/admin.controller.ts`):**
   - Live testing revealed `SELECT ... FROM org_memberships m INNER JOIN roles r ... FOR UPDATE` failed with PostgreSQL `42501: permission denied for table roles` because `sidomni_app` has read-only `SELECT` on `roles`. Changed to `FOR UPDATE OF m` to lock only `org_memberships`.
4. **Least-Privilege PostgreSQL & Worker Queue (`infrastructure/postgres/init-roles.sql`, `apps/worker/src/main.ts`, `0001_phase01_foundation/migration.sql`):**
   - Hosted Supabase PostgreSQL is incompatible with `ALTER SCHEMA public OWNER TO sidomni_migrator` and custom `BYPASSRLS` grants for `SECURITY DEFINER` helpers under `FORCE ROW LEVEL SECURITY`. Local PostgreSQL 16 (`sidomni_dev`) is used for the database alongside the dedicated Supabase dev project for Auth & TOTP MFA.
   - Removed unnecessary `CREATE EXTENSION "pgcrypto"` from `0001_phase01_foundation` (`gen_random_uuid()` is core in PostgreSQL 13+), granted `BYPASSRLS` to `sidomni_migrator` only (`sidomni_app` remains `NOBYPASSRLS`), pre-created `pgboss` schema owned by `sidomni_app`, and configured `createSchema: false` in `PgBoss`.

---

## 2. Actual Executed Verification Evidence

| Check | Result | Observed Evidence |
|---|---|---|
| `pnpm db:migrate` | **PASSED** | Applied `0001_phase01_foundation`, `0002_phase01_remediation`, `0003_step_up_challenges` as `sidomni_migrator` |
| `pnpm db:rls:verify` | **PASSED** | `role=sidomni_app (rolsuper=false, rolbypassrls=false, fail-closed=true)` |
| Live Services & Health | **PASSED** | `@sidomni/web` (`:3000`), `@sidomni/api` (`:3001`), `@sidomni/worker` (`worker-USER-PC-99008`, `HEALTHY`) verified via `/api/v1/health/live` & `/api/v1/health/ready` |
| `node scripts/verify-phase01-live.mjs` | **PASSED** | **10/10** live checks against real Supabase Auth + local PostgreSQL + API: (1) signup/login, (2) first-owner onboarding + `aal2` enforcement + replay block, (3) TOTP MFA enroll/verify + `aal1` block + `aal2` pass, (4) step-up challenge/verify + replay block, (5) `409 LAST_OWNER_PROTECTED`, (6) org switch + unauthorized org block, (7) `FORCE RLS` + cross-tenant isolation, (8) token refresh preserving `expires_at` & `step_up_verified_at`, (9) password recovery, (10) `sessions/revoke-all` + JWT replay rejection |
| `pnpm test` | **PASSED** | **30** unit & regression tests across all 6 packages (`7` shared, `1` web, `2` database, `2` worker, `18` api) |
| `pnpm test:e2e` | **PASSED** | **7/7** Playwright E2E + `@axe-core/playwright` WCAG 2.2 AA tests (0 violations across 360px, 768px, 1024px, 1440px, light/dark themes, forged cookie rejection) |
| `pnpm lint` & `pnpm typecheck` | **PASSED** | 0 lint errors (2 non-blocking `no-console` warnings), 7/7 typecheck tasks passed |
| `pnpm build` | **PASSED** | All packages + Next.js `16.5.1` production build succeeded |
| `pnpm security:audit` | **PASSED** | 0 Critical, 0 High (1 low, 2 moderate transitive) |
| `node scripts/check-secrets.mjs` | **PASSED (Source)** | 0 secrets in source/tracked files (flagged only gitignored `.env.local`) |

---

## 3. Remaining Non-Blocking Items / Notes

1. **Supabase Dev Email Confirmation:** Temporarily toggled `Confirm email` OFF for automated test user signup; restore **Confirm email = ON** in Supabase Dashboard (**Authentication → Providers → Email**) after review.
2. **External CLI Security Scanners:** `gitleaks`, `semgrep`, `trivy`, and `osv-scanner` are not installed locally on this Windows workstation (configured in `.github/workflows/ci.yml`); local secret scanning (`scripts/check-secrets.mjs`) and `pnpm audit --audit-level=high` passed with 0 Critical/High findings.
3. **Design-Kit Archive:** `SidOmni-design-kit.zip` remains at repository root (excluded from `SidOmni-phase01-final-review.zip`) awaiting explicit user approval to move outside the repository.
