# SidOmni Phase 08 — Full Security Audit Report

**Date:** 2026-12-16  
**Baseline:** OWASP ASVS Level 2  
**Auditor Role:** Application Security Specialist / DevSecOps Engineer  
**Status:** Complete (All Critical & High findings resolved; CI-only scanners documented honestly)

---

## 1. Security Controls Audited

| Domain | Implementation & Verification | Status |
|---|---|---|
| **Authentication & MFA** | Supabase Auth + `JwtVerifierService` (`ES256`/`RS256` JWKS; legacy `HS256` gated behind `SUPABASE_USE_LEGACY_HS256=true`), `aal2` enforcement via `MfaAssuranceGuard`, `step_up_verified_at` 10-min gate (`@RequireRecentAuth()`) | **Verified** (`jwt-verifier.test.ts` 3/3, `session-lifecycle.test.ts` 11/11) |
| **Session & Recovery** | `user_sessions` state machine (`ACTIVE -> REVOKED/EXPIRED`), idle & absolute timeouts, generic `/forgot-password` + `/reset-password` flow, remote revocation | **Verified** |
| **Tenant Isolation & PostgreSQL RLS** | Non-owner `sidomni_app` role (`rolsuper=false`, `rolbypassrls=false`), `FORCE ROW LEVEL SECURITY` on all tenant tables, `SET LOCAL app.current_org_id` inside transactions | **Verified** (`pnpm db:rls:verify` passed) |
| **Warehouse & Seller Account Access** | `resolveAuthorizedLocationScope` & `assertAuthorizedLocation` enforced across Orders, WMS, Purchasing, POS, Finance; Phase 08 pre-gate hardened null warehouse, mismatched warehouse, and mismatched seller account in `FinanceService` | **Verified** (`verify-phase08-pregate.mjs`) |
| **SQL Injection** | Zero `$queryRawUnsafe` / `$executeRawUnsafe` in codebase; all raw SQL uses Prisma tagged templates (`$queryRaw\`...\``) | **Verified** |
| **XSS & CSRF** | Nonce-based CSP in `apps/web/src/middleware.ts`; single `dangerouslySetInnerHTML` in `layout.tsx` is static nonce-protected system-theme script; `CsrfMiddleware` double-submit token + `SameSite=Lax`, `HttpOnly`, `Secure` | **Verified** |
| **SSRF & Webhook Validation** | `safeChannelFetch` blocks private/loopback/link-local/CGNAT IPs, disables unsafe redirects, guards DNS rebinding; raw-body HMAC/signature verification + `±5 min` replay window + `webhook_events` deduplication | **Verified** (`channel-adapters.test.ts` 6/6) |
| **API Rate Limiting** | Global `ThrottlerModule` + `ThrottlerGuard` (`120 req/60s`) + `@Throttle()` on auth endpoints; Phase 08 added `app.set('trust proxy', 1)` in `apps/api/src/main.ts` for production reverse proxies | **Verified** |
| **File Uploads & Spreadsheet Safety** | Magic-byte validation, ZIP bomb bounds (`<= 100` entries, `<= 20 MB`), `sanitizeSpreadsheetCell` formula neutralization on CSV exports | **Verified** |
| **Credential Encryption & Secrets** | AES-256-GCM with unique 12-byte IV, `org:channel:key_version` AAD, key versioning (`ACTIVE_KEY_VERSION`), zero plaintext logging | **Verified** |

---

## 2. Phase 08 Findings & Remediations

### Resolved Findings (Critical / High / Medium)
1. **[Medium] Edge Auth Protection Coverage (`apps/web/src/middleware.ts`):** `PROTECTED_PREFIXES` previously covered only `['/overview', '/settings']`. **Remediation:** Expanded `PROTECTED_PREFIXES` to all 14 authenticated dashboard route prefixes (`/orders`, `/catalogue`, `/inventory`, `/locations`, `/channels`, `/customers`, `/analytics`, `/finance`, `/wms`, `/purchasing`, `/pos`, `/imports`, `/overview`, `/settings`).
2. **[Medium] Reverse-Proxy Rate-Limiting (`apps/api/src/main.ts`):** Missing `trust proxy` caused `ThrottlerGuard` to see the proxy IP instead of `X-Forwarded-For` client IPs in production. **Remediation:** Added `app.set('trust proxy', 1)` when `NODE_ENV === 'production'` and `app.disable('x-powered-by')`.
3. **[Low] Missing `Permissions-Policy` Header (`apps/web/src/middleware.ts`):** **Remediation:** Added `Permissions-Policy: camera=(), microphone=(), geolocation=()`.
4. **[CI DevSecOps Gap] Missing SAST/Container/OSV Steps (`.github/workflows/ci.yml`):** Added Semgrep (`semgrep/semgrep-action@v1`), OSV-Scanner (`google/osv-scanner-action`), and Trivy (`aquasecurity/trivy-action`) alongside Gitleaks.

---

## 3. Dependency & Scanner Execution Results

| Scanner / Check | Executed? | Result & Honest Notes |
|---|---|---|
| `pnpm audit --audit-level=high` | **Yes (Local)** | **Passed** — `0` critical, `0` high; `4` moderate (`uuid`, `minimatch` x2, `glob`), `1` low (`esbuild` dev-server on Windows). None affect runtime API/worker production paths. |
| `node scripts/check-secrets.mjs` | **Yes (Local)** | Exited 0; flagged only gitignored `.env.local` dev values (0 secrets in tracked source). |
| **Gitleaks / Semgrep / Trivy / OSV-Scanner** | **No (Not installed on Windows)** | Configured in `.github/workflows/ci.yml` (`ubuntu-latest`); **not executed locally** and therefore not claimed as locally passed. Must pass on CI runner before production cutover. |
