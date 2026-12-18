# SidOmni — Authentication Security Incident Report (P0)

**Incident ID:** SEC-INC-2026-12-17-AUTH-GET  
**Severity:** Critical (P0 — Credential Exposure & Production Release Blocker)  
**Status:** Remediated Locally & Verified via Automated Regression Suite *(Awaiting Owner Verification on Localhost + Temporary HTTPS Tunnel)*  
**Date:** 2026-12-17  

---

## 1. Incident Description

During remote User Acceptance Testing (UAT) of SidOmni through a Cloudflare Tunnel, submitting the `/login` form caused the user's email address and plaintext password to appear as URL query parameters in the browser address bar:

`/login?email=REDACTED&password=REDACTED`

Authentication did not complete, and the credentials were transmitted via an HTTP `GET` navigation instead of the intended `POST` authentication flow.

---

## 2. Severity and Potential Impact

- **Severity:** **Critical (P0)** — Release Blocker.
- **Potential Impact:**
  - Plaintext credentials (`email` and `password`) exposed in the browser URL bar, browser history, and `Referer` headers.
  - Plaintext credentials potentially recorded in HTTP access logs on the Next.js development server (`apps/web/.next/dev/logs/next-development.log`), reverse-proxy / Cloudflare Tunnel edge logs, and any intermediary HTTP telemetry.
  - Complete inability for remote UAT users behind Cloudflare Tunnel to authenticate.

---

## 3. Confirmed Root Cause

A three-part root cause chain was confirmed in the codebase:

1. **Missing `method="post"` and `action` on Auth `<form>` Elements (Primary Exposure Vector):**
   - `apps/web/src/app/(auth)/login/page.tsx` rendered `<form onSubmit={handlePasswordSignIn}>` (and `<form onSubmit={handleMfaVerify}>`) without `method="post"` or `action`.
   - Under HTML form semantics, any `<form>` without `method` defaults to `method="GET"` targeting the current URL (`/login`). Whenever client-side JavaScript fails to hydrate or the user submits before React attaches `onSubmit`, the browser performs a native `GET /login?email=...&password=...` navigation.
   - The same missing `method="post"` pattern existed in `forgot-password/page.tsx`, `reset-password/page.tsx`, and `onboarding/page.tsx`.

2. **Development-Mode CSP Blocking Next.js 16.5.1 + Turbopack Hydration (`EvalError`):**
   - `apps/web/src/middleware.ts` enforced `script-src 'self' 'nonce-${nonce}'` identically in both `development` and `production`.
   - In `next dev` (Next.js 16.5.1 with Turbopack), development HMR/runtime evaluation requires `'unsafe-eval'`. Blocking `eval()` prevented React from hydrating `/login` and attaching `onSubmit`, directly triggering the native HTML `GET` fallback.

3. **Hardcoded `http://localhost:3001` API URL & Cross-Origin Checks Breaking Cloudflare Tunnel UAT:**
   - `apps/web/src/lib/api-client.ts`, `apps/web/src/app/(auth)/login/page.tsx`, `apps/web/src/app/(dashboard)/settings/security/page.tsx`, and `apps/web/src/app/(dashboard)/layout.tsx` defaulted browser `fetch()` calls to `NEXT_PUBLIC_API_URL ?? 'http://localhost:3001'`.
   - From a remote browser accessing `https://<tunnel>.trycloudflare.com/login`, `http://localhost:3001` resolves to the tester's own machine (not the host API), and `apps/api/src/security/csrf.middleware.ts` rejects any `Origin` not listed in `CORS_ALLOWED_ORIGINS`.
   - Additionally, `apps/web/next.config.ts` did not load the monorepo root `.env.local`, so `next build` / `next dev` run outside CI could miss `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`.

---

## 4. Affected Files

| File | Role in Incident / Fix |
|---|---|
| `apps/web/src/app/(auth)/login/page.tsx` | Added `method="post" action="/api/auth/login"`, `name="totpCode"`, `js_required` message, `getApiUrl()`, and validated `getSafeRedirectPath()` |
| `apps/web/src/app/(auth)/forgot-password/page.tsx` | Added `method="post" action="/api/auth/login"` |
| `apps/web/src/app/(auth)/reset-password/page.tsx` | Added `method="post" action="/api/auth/login"` |
| `apps/web/src/app/(auth)/onboarding/page.tsx` | Added `method="post" action="/api/auth/login"` to all 3 auth/onboarding forms |
| `apps/web/src/middleware.ts` | Isolated `'unsafe-eval'` to `NODE_ENV === 'development'` via `buildCspHeader()`, added defense-in-depth `GET /login` sensitive query-param stripping |
| `apps/web/src/lib/csp.ts` | Pure CSP builder isolating `'unsafe-eval'` strictly to development |
| `apps/web/src/lib/auth-redirect.ts` | Open-redirect-safe `getSafeRedirectPath()` validator |
| `apps/web/src/app/api/auth/login/route.ts` | Safe `POST`-only fallback for pre-hydration / JS-disabled submissions (`303` to `/login?reason=js_required`, `405` on `GET`, never logs/reflects credentials) |
| `apps/web/src/app/api/v1/[...path]/route.ts` | Same-origin BFF proxy forwarding `/api/v1/*` to `apps/api` with strict `Origin` verification and multi-`Set-Cookie` forwarding |
| `apps/web/src/lib/api-client.ts` | Uses same-origin `''` in browser and internal API URL on server |
| `apps/web/src/app/(dashboard)/layout.tsx` | Uses centralized `getApiUrl()` |
| `apps/web/src/app/(dashboard)/settings/security/page.tsx` | Uses centralized `getApiUrl()` |
| `apps/web/next.config.ts` | Loads monorepo root `.env.local` for non-CI local dev/build when env vars are unset |
| `apps/web/src/__tests__/auth-security.test.ts` | Unit tests for CSP isolation, redirect validation, same-origin API URL, and `/api/auth/login` fallback |
| `tests/e2e/auth-security.spec.ts` | Playwright E2E tests for JS-disabled POST, GET param stripping, prod CSP, reverse-proxy headers, Enter-key error handling, MFA, and open-redirect protection |

---

## 5. Implemented Fixes

1. **POST-Only Forms & Safe Pre-Hydration / Non-JS Fallback:**
   - All auth forms now specify `method="post" action="/api/auth/login"`.
   - `POST /api/auth/login` verifies same-origin and returns `303 See Other` to `/login?reason=js_required` (`Cache-Control: no-store`) without ever reading, logging, or echoing credentials in URLs. `GET /api/auth/login` returns `405 Method Not Allowed`.
   - `middleware.ts` strips `email`, `password`, `totpCode`, `accessToken`, and `refreshToken` if ever sent to `GET /login`.
2. **Strict Dev vs. Prod CSP Isolation:**
   - `buildCspHeader()` includes `'unsafe-eval'` **only** when `NODE_ENV === 'development'`. Production builds (`next start`) serve `script-src 'self' 'nonce-<nonce>'` without `'unsafe-eval'`.
3. **Cloudflare Tunnel / Reverse-Proxy Compatibility:**
   - Browser requests route through the same-origin `/api/v1/[...path]` BFF proxy (`getApiUrl()` returns `''` in the browser), eliminating `localhost:3001` failures, mixed-content blocks, and cross-origin cookie issues behind a single Cloudflare Tunnel to port `3000`.
   - The proxy validates same-origin against `x-forwarded-host` / `x-forwarded-proto` before forwarding to `apps/api`.
4. **Validated Authentication Redirects:**
   - `getSafeRedirectPath()` rejects external URLs, protocol-relative URLs (`//`), backslashes, control characters, and `/login` loops, falling back to `/overview`.

---

## 6. Credential Exposure Assessment

- **Local Application Logs (`apps/api`):** `AuthController` hashes account identifiers (`sha256` prefix) and IP addresses; it does not log plaintext passwords or tokens.
- **Next.js Development Log (`apps/web/.next/dev/logs/next-development.log`):** Present in the workspace. Next.js dev server logs HTTP request lines (method + URL path/query), meaning any `GET /login?email=...&password=...` request during UAT may be recorded there.
- **Cloudflare Tunnel / Reverse Proxy:** Cloudflare Tunnel and edge logs may record full request URLs including query parameters for `GET` requests.
- **Browser History & Referrer:** The UAT tester's browser history and any outbound links clicked from that URL may have retained the query string.
- **Error Tracking / CI Artifacts:** No external error tracking service (e.g., Sentry) is configured in this repository; CI artifacts do not contain UAT credentials.

### Recommended Remediation Actions (Owner Action Required)
1. **Rotate Affected UAT Passwords:** Immediately reset the password for any account entered during the incident in Supabase Auth.
2. **Revoke Active Sessions:** Call `POST /api/v1/auth/sessions/revoke-all` (or revoke sessions in Supabase Dashboard) for affected accounts.
3. **Audit & Purge Logs (With Explicit Owner Approval):** Inspect/rotate `apps/web/.next/dev/logs/next-development.log` and clear UAT browser history on the test device. Do **not** delete database `audit_logs` without explicit owner approval.

---

## 7. Regression Test Results

All automated checks were executed after the final code edit:

- **Lint (`pnpm lint`):** Passed across all packages (0 errors; 2 pre-existing `no-console` warnings in `verify-rls.ts` and `apps/worker/src/logger.ts`).
- **TypeScript (`pnpm typecheck`):** Passed across all packages (0 errors).
- **Unit & Integration Tests (`pnpm test`):** Passed across all workspace packages, including:
  - `@sidomni/web`: 10/10 passed (`src/__tests__/auth-security.test.ts` — 9 tests; `src/__tests__/format.test.ts` — 1 test).
  - `@sidomni/api`: 45/45 passed (8 test files).
  - `@sidomni/shared`: 14/14 passed (2 test files).
- **Production Build (`pnpm build`):** Passed (6/6 packages built, including `/api/auth/login` and `/api/v1/[...path]`).
- **Playwright E2E & WCAG 2.2 AA (`pnpm test:e2e`):** **44/44 passed** (including all 6 new tests in `tests/e2e/auth-security.spec.ts` and all existing `shell-and-a11y`, `phase02`, `phase03`, `phase04`, `phase06`, and `phase07` specs).
- **PostgreSQL RLS Verification (`pnpm db:rls:verify`):** Passed (`role=sidomni_app`, `rolsuper=false`, `rolbypassrls=false`, `fail-closed=true`, `auth_rate_limits=locked`).
- **Development Server Smoke Check (`next dev`):** Confirmed HTTP `200` on `/login`, `'unsafe-eval'` present in dev CSP, and `form-action 'self'`.

---

## 8. CI Verification Results

- `pnpm security:audit` (`pnpm audit --audit-level=high`): **Passed** — 0 known vulnerabilities found.
- `pnpm ci:validate` (`node scripts/validate-ci-workflow.mjs`): **Passed** — all 8 GitHub Actions CI jobs validated (`quality-and-security`, `gitleaks`, `semgrep`, `trivy`, `osv-scanner`, `postgres-rls-verification`, `e2e-accessibility`, `docker-smoke-test`).
- **Note:** Container-based scanners (`gitleaks`, `semgrep`, `trivy`, `osv-scanner`, `docker-smoke-test`) execute in GitHub Actions CI rather than locally on this Windows host.

---

## 9. Remaining Limitations

1. Remote UAT verification through a live temporary Cloudflare Tunnel (`https://*.trycloudflare.com`) must be performed manually by the owner.
2. In `tests/e2e/auth-security.spec.ts`, interactive Supabase MFA/login UI flows use Playwright route interception against synthetic JWTs because CI/local E2E tests do not call external Supabase Auth over the internet.

---

## 10. Manual Owner Verification Checklist

- [ ] Restart `apps/api` and `apps/web` (or run `pnpm dev` / `pnpm start`) after pulling/reviewing changes.
- [ ] Start Cloudflare Tunnel pointing to `http://localhost:3000`.
- [ ] Verify login on `http://localhost:3000/login` (button click + Enter key + MFA if enrolled): confirm URL never contains `email`, `password`, or `totpCode`.
- [ ] Verify login on `https://<tunnel>.trycloudflare.com/login`: confirm React hydrates cleanly (no CSP `EvalError` in DevTools Console), login completes via `POST /api/v1/auth/login` -> `POST /api/v1/auth/session`, and dashboard `/overview` loads.
- [ ] Verify logout clears session and `/overview` redirects back to `/login`.
- [ ] Rotate any UAT credentials that were entered during the original incident.
