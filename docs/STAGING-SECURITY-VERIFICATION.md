# SidOmni — Staging Security Verification (Phase 11.2)

**Last Updated:** 2026-12-19  
**Status:** Local/CI Controls `Verified and passed` · Live Staging Environment `EXTERNALLY_GATED` (awaiting owner approval to provision)

---

| Control | Local / CI Evidence | Staging Verification Gate (Post-Provisioning) | Status |
|---|---|---|---|
| **Gitleaks Secret Scan** | `50488283457` passed (`d0cbf69`); zero real secrets in Git history | Re-verify `.env.*.staging` excluded from Git & perms `0600` | **Completed (CI) / Staging Gated** |
| **Supabase ES256/JWKS & MFA** | `JwtVerifierService` enforces `ES256`/`RS256`, `iss`, `aud`, `aal2` | Verify live login + TOTP + `SUPABASE_USE_LEGACY_HS256=false` | **EXTERNALLY_GATED** |
| **Managed PG Roles & FORCE RLS** | `init-roles.sql` handles `doadmin` non-superuser; `pnpm db:rls:verify` passed | Execute `pnpm db:rls:verify` against DO Managed PG `BLR1` | **EXTERNALLY_GATED** |
| **VPC, Firewall & DB TLS** | `Caddyfile` + `docker-compose.prod.yml` expose only ports `80/443` | Verify UFW (`22/80/443`), DO Trusted Sources, `sslmode=require` | **EXTERNALLY_GATED** |
| **CSP, CORS & Secure Cookies** | `csp.ts`, `CsrfMiddleware`, `isSecureRequest` verified in E2E | Verify HTTPS headers & `Secure; HttpOnly; SameSite=Lax` on staging domain | **EXTERNALLY_GATED** |
