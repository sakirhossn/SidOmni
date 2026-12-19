# SidOmni — Production Readiness Checklist (Phase 10.5.3)

**Last Updated:** 2026-12-19  
**Release Target:** Version 1.0 *(Code Frozen — Awaiting Final Owner UAT & Staging DR Drills)*  
**Overall Gate Status:** **READY FOR STAGING / EXTERNALLY GATED ON STAGING DR & OWNER APPROVAL**

---

| Gate | Requirement | Classification | Evidence / Notes |
|---|---|---|---|
| **Build & Quality** | `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` | **Verified and passed** | 9/9 lint, 9/9 typecheck, 9/9 test (`@sidomni/api` 56/56, `@sidomni/shared` 17/17), 6/6 build (33 routes) |
| **E2E & WCAG 2.2 AA** | Full Playwright + axe-core suite in a single clean run | **Verified and passed** | `pnpm test:e2e`: **45/45** passed in 4.6m (E2E API used `SUPABASE_USE_LEGACY_HS256=true` for synthetic test JWTs) |
| **Database & RLS** | Forward-only migrations + `FORCE ROW LEVEL SECURITY` | **Verified and passed** | `pnpm db:rls:verify` passed (`sidomni_app`, `rolsuper=false`, `rolbypassrls=false`, `fail-closed=true`) |
| **Security & CI** | `pnpm security:audit`, `pnpm ci:validate`, 8 GitHub Actions jobs | **Verified and passed** | 0 high/critical vulns; 8/8 CI jobs validated & monitored on GitHub Actions |
| **Auth & Session** | Live Supabase ES256/JWKS + TOTP MFA + refresh + step-up | **Verified and passed** | Local & tunnel `/login` + `/api/v1/auth/csrf` verified; owner UAT confirmed TOTP flow in Phase 10.5.1/10.5.2 |
| **POS Payment Integrity** | Mandatory manual UPI/Card reference + total match + idempotency | **Verified and passed** | Enforced in `@sidomni/shared`, `PosController`, `PosService`, and `pos/page.tsx` |
| **Marketplace Live Sync** | Live Amazon SP-API & Flipkart Seller API credentials | **Externally gated** | Internal lifecycle & preflight verified; awaiting authorized seller credentials |
| **Staging DR Drills** | Staging DB PITR restore + `PRIVATE_STORAGE_DIR` restore | **Externally gated** | Local logical drill passed; staging cloud infra not yet provisioned |
| **Release Cutover** | Tag `v1.0.0` & production deployment | **Externally gated** | Blocked pending explicit owner approval |
