# SidOmni — Security Audit Report (Phase 10.3)

**Date:** 2026-12-18  
**Baseline:** OWASP ASVS Level 2 Controls

---

## Verified Security Controls

1. **Authentication & Post-Only Forms:** All auth forms (`/login`, `/forgot-password`, `/reset-password`, `/onboarding`) enforce `method="post" action="/api/auth/login"`; `middleware.ts` strips sensitive query params if sent to `GET /login`; `/api/auth/login` returns `303` without logging or reflecting credentials.
2. **Error Classification (BUG-008):** `/login` distinguishes 5xx/429 upstream errors from 401 credential errors without introducing account enumeration.
3. **Content Security Policy (BUG-009):** `buildCspHeader()` isolates `'unsafe-eval'` strictly to `NODE_ENV === 'development'`. Production CSP enforces `script-src 'self' 'nonce-<nonce>'` without `'unsafe-eval'`.
4. **Same-Origin BFF Proxy (`/api/v1/[...path]`):** Enforces `Origin` matching against `x-forwarded-host` / `x-forwarded-proto` on state-changing methods and forwards `Set-Cookie`, `X-CSRF-Token`, and `X-Organization-Id` headers.
5. **PostgreSQL Row-Level Security:** Verified via `pnpm db:rls:verify` (`role=sidomni_app`, `rolsuper=false`, `rolbypassrls=false`, `fail-closed=true`, `auth_rate_limits=locked`).
6. **Dependency Audit:** `pnpm security:audit` (`pnpm audit --audit-level=high`) returned `0` known vulnerabilities.
7. **CI Scanner Configuration:** `pnpm ci:validate` validated all 8 jobs (`quality-and-security`, `gitleaks`, `semgrep`, `trivy`, `osv-scanner`, `postgres-rls-verification`, `e2e-accessibility`, `docker-smoke-test`). Container-based scanners execute in GitHub Actions CI.
