# SidOmni — Testing & Quality Assurance Strategy

**Frameworks:** Vitest (unit, integration, DB constraints, concurrency, financial math), Playwright + `@axe-core/playwright` (E2E, responsive layouts, WCAG 2.2 AA).

---

## 1. Mandatory Test Suites & Acceptance Criteria

| Suite | Scope | Mandatory Scenarios |
|---|---|---|
| **Unit & Financial Math** | `packages/shared`, Zod DTOs, CSV sanitizer | Integer paise & `DECIMAL(18,6)` `ROUND_HALF_UP` GST math; weighted-average cost calculation; CSV formula escaping (`=,+,-,@,\t,\r`). |
| **DB, Concurrency & RLS** | Real PostgreSQL 16+ test DB (`sidomni_app` role) | Parallel stock deduction race (`SELECT ... FOR UPDATE`), transfer in-transit lifecycle & ledger reconciliation (`verify-phase02-db.mjs`); concurrent last-owner demotion (`verify-phase01-db-closure.mjs`); `FORCE ROW LEVEL SECURITY` fail-closed when `app.current_org_id` is unset & connection-pool isolation (`max: 1`); cross-tenant read/write blocked. |
| **Auth, CSRF & RBAC** | `apps/api` unit & regression tests | Strict JWT (`iss`, `aud`, `alg`, `exp`, `session_id`), `aal1` rejected (`403 MFA_REQUIRED`), stale/missing `stepUpVerifiedAt` rejected (`403 RECENT_AUTH_REQUIRED`), revoked-token replay rejected (`401 SESSION_REVOKED`), last-owner demotion blocked (`409 LAST_OWNER_PROTECTED`). |
| **Integration & SSRF** | `packages/channel-adapters` + `/webhooks/*` | Provider-specific webhook verification + replay rejection (`>5 min`); `429 Retry-After` backoff -> DLQ; SSRF blocking `127.0.0.1`, `169.254.169.254`, DNS rebinding, and unsafe redirects. |
| **File & PDF Security** | Upload & Playwright PDF endpoints | Reject spoofed MIME/magic bytes & oversized archives; verify Playwright PDF blocks external/private network requests. |
| **E2E, Responsive & A11y** | Playwright (`1440×900`, `1024×768`, `768×1024`, `360×800`) | Unauthenticated + forged-cookie rejection on `/overview`, Light/Dark theme switching, keyboard navigation, axe-core WCAG 2.2 AA (0 violations). UI-only checks are strictly separated from live auth integration tests. |

---

## 2. Security & Quality Release Gate Policy
- **Zero Error Suppression:** Never skip tests, relax assertions, or suppress scanner findings to pass CI.
- Any phase failure in unit, integration, concurrency, tenant isolation, or security checks blocks progression to the next phase and blocks production deployment.

---

## Phase 02.2 Verification Suite (2026-12-15)

| Suite | Scope | Command | Result |
|---|---|---|---|
| Unit & Security Tests | `@sidomni/shared` (14), `@sidomni/database` (2), `@sidomni/web` (1), `@sidomni/worker` (2), `@sidomni/api` (24) | `pnpm test` | `43/43` passed |
| RLS & Restricted Role | `sidomni_app` (`rolsuper=false`, `rolbypassrls=false`, fail-closed) | `pnpm db:rls:verify` | Passed |
| Phase 02.1 Concurrency & Hardening | Concurrent transfer/reversal, location-scoped APIs, bundle availability, >1,000-row exports | `node scripts/verify-phase02_1-hardening.mjs` | `6/6` passed |
| Phase 02.2 DB + Live `pg-boss` Worker | All 5 import types, pos/neg adjustments, queue failure handling, worker crash recovery, duplicate job block, partial retry, `NO_LOCATIONS` revocation, export permission revalidation, `REPEATABLE READ` reconciliation, streaming XLSX bomb block | `node scripts/verify-phase02_2-corrections.mjs` | `17/17` passed |
| Playwright E2E + WCAG 2.2 AA | Auth redirects, forged cookies, authenticated operational flow, RBAC block, 360/768/1024/1440px axe-core | `pnpm test:e2e` | `14/14` passed |
| Dependency Audit | High/Critical CVE check (`pnpm audit --audit-level=high`) | `pnpm security:audit` | `0` High/Critical |
| External Scanners | `gitleaks`, `semgrep`, `trivy`, `osv-scanner` | Not installed locally; configured in `.github/workflows/ci.yml` | Unexecuted locally |
