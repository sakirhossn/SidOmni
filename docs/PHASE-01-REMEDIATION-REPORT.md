# SidOmni — Phase 01.1 Security Remediation & Verification Report

**Date:** 2026-12-14  
**Status:** Remediation Code & Live Verification Complete  
**Clean Review Archive:** `C:\1002\Agent\SidOmni-phase01-final-review.zip` (generated via `pnpm review:archive`)

---

## Finding-by-Finding Remediation Summary

### 1. Session Reactivation & Lifetime Extension Vulnerability
- **Original Problem:** `POST /api/v1/auth/session` used `upsert` with `update: { revokedAt: null, revokedReason: null, expiresAt: now + 12h }`, allowing revoked tokens to reactivate sessions and repeated calls to extend absolute lifetime indefinitely.
- **Affected Files:** `apps/api/src/modules/auth/auth.controller.ts`, `apps/api/src/security/auth.guard.ts`, `packages/database/prisma/schema.prisma`, `packages/database/prisma/migrations/0002_phase01_remediation/migration.sql`
- **Root Cause:** Missing session state machine (`ACTIVE` / `REVOKED` / `EXPIRED`) and unconditional `upsert` reset.
- **Implemented Correction:** Added `SessionStatus` enum (`ACTIVE`, `REVOKED`, `EXPIRED`) and stable `provider_session_id` (`session_id` JWT claim). `REVOKED` and `EXPIRED` are terminal states. `POST /api/v1/auth/session` rejects `REVOKED` (`401 SESSION_REVOKED`) and `EXPIRED` (`401 SESSION_EXPIRED`), and active refreshes never extend `expiresAt`. `logout` and `sessions/revoke-all` also call Supabase Auth `/auth/v1/logout` (`scope=local` / `scope=global`).
- **Security Implications:** Prevents replay of revoked tokens after logout, role change, or global revocation.
- **Regression Tests:** `apps/api/src/security/__tests__/session-lifecycle.test.ts` (4 tests passed).
- **Remaining Limitations:** Live Supabase `/auth/v1/logout` call and PostgreSQL `user_sessions` persistence remain `BLOCKED` until dev PostgreSQL + Supabase are configured.

### 2. Permissive JWT Verification
- **Original Problem:** `JwtVerifierService` did not enforce `issuer`, `audience`, or permitted algorithms, and fabricated `authTime`/`expiresAt` when missing.
- **Affected Files:** `apps/api/src/security/jwt-verifier.service.ts`
- **Root Cause:** Missing `jose` verification options and permissive claim fallbacks.
- **Implemented Correction:** Enforced `issuer` (`${SUPABASE_URL}/auth/v1`), `audience: 'authenticated'`, `algorithms: ['ES256', 'RS256']` for JWKS (or `HS256` only when `SUPABASE_USE_LEGACY_HS256=true`), `clockTolerance: 5`, required `sub` (UUID), `role === 'authenticated'`, `exp`, `iat`, and `session_id`. Removed all timestamp fabrication.
- **Regression Tests:** `apps/api/src/security/__tests__/jwt-verifier.test.ts` (3 tests passed: valid token, wrong issuer/audience, missing/expired `exp`, missing `session_id`, unsupported `HS384`).

### 3. Recent-Authentication Bypass via Token Refresh
- **Original Problem:** `RbacGuard` checked JWT `authTime`/`iat`, which could be reset by refreshing an access token.
- **Affected Files:** `apps/api/src/security/auth.guard.ts`, `apps/api/src/security/rbac.guard.ts`, `apps/api/src/modules/auth/auth.controller.ts`, `apps/web/src/app/(dashboard)/settings/security/page.tsx`
- **Root Cause:** Conflating JWT issuance time with interactive step-up authentication.
- **Implemented Correction:** Added `step_up_verified_at` on `user_sessions` (never reset on token refresh), added single-use 2-minute TTL `step_up_challenges` (`POST /api/v1/auth/step-up/challenge`), updated `POST /api/v1/auth/step-up` to consume the challenge atomically, verify TOTP directly against Supabase `/auth/v1/factors/:factorId/challenge` + `/verify`, verify the `user_session` remains `ACTIVE`, unrevoked, and unexpired before recording `stepUpVerifiedAt`, and added Step-Up Re-Authentication UI in `/settings/security`.
- **Regression Tests:** `apps/api/src/security/__tests__/security.test.ts` & `session-lifecycle.test.ts` (15 tests passed) + live Supabase TOTP step-up verification passed.

### 4. Stale MFA Assurance Inheritance
- **Original Problem:** `AuthGuard` used `session.aal === 'aal2' || claims.aal === 'aal2'`, allowing an older DB session to elevate a new `aal1` token.
- **Affected Files:** `apps/api/src/security/auth.guard.ts`
- **Root Cause:** Logical OR between persisted DB `aal` and active JWT `aal`.
- **Implemented Correction:** Bound `req.auth.aal` strictly to the verified active JWT (`claims.aal`).
- **Regression Tests:** `session-lifecycle.test.ts` (`binds AuthGuard MFA assurance strictly to verified JWT`).

### 5. Login & RLS Conflict + Runtime RBAC Seeding + Onboarding Race
- **Original Problem:** Membership discovery ran without tenant context (failing under `FORCE RLS`), `seedRbacCatalog` ran at app runtime, and concurrent onboarding could race.
- **Affected Files:** `packages/database/prisma/migrations/0002_phase01_remediation/migration.sql`, `apps/api/src/modules/auth/auth.controller.ts`
- **Root Cause:** Missing scoped identity-discovery function and runtime seeding/count check.
- **Implemented Correction:** Moved RBAC seeding into `0002_phase01_remediation` migration; revoked `INSERT/UPDATE/DELETE` on `roles`, `permissions`, `role_permissions`, `organizations` from `sidomni_app`; added hardened `SECURITY DEFINER` functions (`app_list_user_memberships`, `app_switch_session_org`, `app_onboard_first_organization` with `pg_advisory_xact_lock`, fixed `search_path = pg_catalog, public`, and `REVOKE ALL ... FROM PUBLIC`).
- **Remaining Limitations:** Resolved — local PostgreSQL 16 (`sidomni_dev`) + `0001`/`0002`/`0003` migrations + `pnpm db:rls:verify` executed and passed.

### 6. Last-Owner Demotion & Input Validation
- **Original Problem:** `AdminController.updateUserRole` did not prevent demoting the last active `ORG_OWNER` or validate `:userId` as UUID.
- **Affected Files:** `apps/api/src/modules/admin/admin.controller.ts`
- **Root Cause:** Missing `FOR UPDATE` owner count check and missing `ParseUUIDPipe`.
- **Implemented Correction:** Added `ParseUUIDPipe({ version: '4' })`, strict integer pagination validation, `SELECT ... FOR UPDATE OF m` lock on active `ORG_OWNER` rows (`org_memberships m` only, preserving read-only `roles` table permissions) throwing `409 LAST_OWNER_PROTECTED`, and immediate `REVOKED` session invalidation.
- **Regression Tests:** `session-lifecycle.test.ts` (`prevents demoting the last active ORG_OWNER`).

### 7. Frontend Auth Protection & Dependency Override
- **Original Problem:** `(dashboard)/layout.tsx` relied on middleware cookie presence without server-side session verification, and `effect` override allowed a major upgrade to `4.2.1`.
- **Affected Files:** `apps/web/src/app/(dashboard)/layout.tsx`, `apps/web/src/components/layout/app-shell.tsx`, `apps/web/src/app/(auth)/login/page.tsx`, `pnpm-workspace.yaml`, `tests/e2e/shell-and-a11y.spec.ts`
- **Implemented Correction:** `(dashboard)/layout.tsx` now verifies sessions server-side via `GET /api/v1/auth/me` before rendering protected HTML; forged cookies are rejected (`tests/e2e/shell-and-a11y.spec.ts`). Constrained `effect` override to `>=3.22.1 <4.0.0` (resolved `3.22.6`).

---

## Actual Verification Results

| Check | Result | Scope / Notes |
|---|---|---|
| `pnpm typecheck` | **PASSED** | All 6 packages |
| `pnpm lint` | **PASSED** | 0 errors across all 6 packages |
| `pnpm test` | **PASSED** | 30 unit & regression tests (`7` shared, `1` web, `2` database, `2` worker, `18` api) |
| `pnpm build` | **PASSED** | All packages + Next.js `16.5.1` production build |
| `pnpm test:e2e` | **PASSED** | `7/7` Playwright E2E + `@axe-core/playwright` WCAG 2.2 AA (0 violations, forged cookie rejected) |
| `node scripts/check-secrets.mjs` | **PASSED (Source)** | 0 secrets in source/tracked files (flagged only gitignored `.env.local`) |
| `pnpm security:audit` | **PASSED** | 0 Critical, 0 High (1 low, 2 moderate transitive) |
| `pnpm db:migrate` / `pnpm db:rls:verify` | **PASSED** | Migrations `0001`, `0002`, `0003` applied; `sidomni_app` `NOBYPASSRLS` + fail-closed RLS verified |
| `node scripts/verify-phase01-live.mjs` | **PASSED** | 10/10 live Supabase + PostgreSQL + API integration checks passed |
