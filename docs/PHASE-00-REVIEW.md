# SidOmni — Phase 00 Architecture Review & Security Hardening

**Review Date:** 2026-12-12  
**Status:** Hardening Complete — Awaiting Explicit User Approval for Phase 01

---

## 1. Issues Identified in Initial Phase 00 Draft

1. **Repository & Asset Hygiene:** Branding assets (`sidomni-logo.svg`, `sidomni-icon.svg`, `sidomni-brand-reference.png`) were extracted into `docs/` instead of `assets/branding/`, and documentation used non-portable Windows `file:///c:/...` links.
2. **Environment & Compatibility Gaps:** Missing Windows/non-Docker PostgreSQL setup guide, Node.js LTS target vs. workstation `v26.13.1`, and stack compatibility matrix.
3. **Auth & Session Gaps:** Missing explicit server-side `aal2` MFA assurance enforcement, CSRF protection for cookie-authenticated mutations, MFA/account recovery protocol, session rotation/idle/absolute timeouts, and secure organization switching.
4. **PostgreSQL Isolation Gaps:** `FORCE ROW LEVEL SECURITY`, separate `sidomni_migrator` / `sidomni_app` (`NOBYPASSRLS`) / `sidomni_maintenance` roles, transaction-local `SET LOCAL` for connection pooling, and tenant-aware composite FKs were underspecified.
5. **Integration & Encryption Gaps:** Needed explicit non-HMAC provider auth (Amazon SP-API/SQS, Flipkart), DNS-rebinding & redirect blocking for SSRF, AES-256-GCM unique 12-byte nonce + AAD + key versioning, and missed-event reconciliation.
6. **Financial/Inventory & UI Gaps:** Needed explicit business defaults (INR, Weighted Average, `Asia/Kolkata`, UTC DB, April–March FY, `ROUND_HALF_UP`), `invoice_sequences` concurrency lock, stock reservation expiration, CSP-compatible SSR theme init, unsaved-change warnings, PII masking, and DLQ recovery UI.
7. **Security Release Gates:** Needed a unified [SECURITY-CONTROL-MATRIX.md](./SECURITY-CONTROL-MATRIX.md) with measurable acceptance criteria and explicit release blockers.

---

## 2. Before-and-After Architectural Decisions

| Area | Initial Phase 00 | Hardened Phase 00 |
|---|---|---|
| **Branding & Links** | Assets in `docs/`; `file:///c:/` links | Assets in `assets/branding/`; `docs/design.md` untouched; portable relative links verified |
| **DB Roles & RLS** | Single app role + `ENABLE RLS` | `sidomni_migrator`, `sidomni_app` (`NOBYPASSRLS`), `sidomni_maintenance` + `FORCE ROW LEVEL SECURITY` + `SET LOCAL` + composite tenant FKs |
| **Auth & CSRF** | Cookie/JWT + MFA mentioned | Mandatory `aal2` server check, double-submit `X-CSRF-Token`, recent-auth `≤10m`, idle/absolute timeouts, secure org switch |
| **Credential Encryption** | AES-256-GCM | AES-256-GCM + unique 12B nonce + AAD (`org:channel:key_version`) + key versioning & rotation |
| **Webhooks & SSRF** | Generic HMAC + IP block | Provider-specific auth (SQS/LWA, Flipkart, HMAC) + DNS-rebinding check + disabled unsafe redirects + scheduled reconciliation |
| **Theme Init** | Inline script | Cookie-backed SSR `<html>` attribute + CSP nonce-tagged script for `system` mode (no `'unsafe-inline'`) |

---

## 3. Phase 00 Acceptance Checklist

- [x] `assets/branding/` contains original SVG/PNG branding assets; `docs/design.md` preserved unmodified.
- [x] `SidOmni-design-kit.zip` preserved pending explicit user deletion approval.
- [x] All documentation uses portable relative Markdown links and resolves cleanly.
- [x] Environment toolchain verified (`node v26.13.1`, `pnpm 12.16.1`, `git 2.56.1`, `docker: not found`, `psql: not found`) and documented in [ENVIRONMENT-SETUP.md](./ENVIRONMENT-SETUP.md).
- [x] Security hardening, control matrix, and release gates documented without marking untested controls as verified.
- [x] No application code written and no cloud/production resources provisioned.
