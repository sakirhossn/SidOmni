# SidOmni — Environment Configuration Guide

**Last Updated:** 2026-12-19  
**Validation Schema:** `packages/shared/src/env.ts` (`validateServerEnv`)

---

## 1. Environment Isolation Matrix

| Variable / Control | Local Dev | Automated CI / E2E | Staging | Production |
|---|---|---|---|---|
| `NODE_ENV` | `development` | `test` / `production` | `production` | `production` |
| `APP_ENV` | `local` | `ci` | `staging` | `production` |
| `COOKIE_SECURE` | `false` (auto `true` over HTTPS proxy) | `false` | `true` | `true` |
| `SUPABASE_USE_LEGACY_HS256` | `false` | `true` (unit/E2E synthetic JWTs only) | **`false`** (ES256 JWKS) | **`false`** (ES256 JWKS) |
| `TRUST_PROXY_HOPS` | `0` or `1` | `1` | `1` | `1` |
| `DATABASE_URL` | Local PG (`sidomni_app`) | Ephemeral CI PG (`sidomni_app`) | Staging PG (`sidomni_app`) | Prod PG (`sidomni_app`) |
| `DIRECT_DATABASE_URL` | Local PG (`sidomni_migrator`) | Ephemeral CI PG (`sidomni_migrator`) | Staging PG (`sidomni_migrator`) | Prod PG (`sidomni_migrator`) |
| `PRIVATE_STORAGE_DIR` | `.storage` | `.storage` | `/var/lib/sidomni/storage` | `/var/lib/sidomni/storage` |
| `CREDENTIALS_ENCRYPTION_KEY_v1` | Dev 32-byte key | Ephemeral CI key | Staging KMS/Vault key | Production KMS/Vault key |
| `CORS_ALLOWED_ORIGINS` | `http://localhost:3000` | `http://localhost:3000` | `https://staging.sidomni.in` | `https://app.sidomni.in` |

> **Critical Rule:** Never share `CREDENTIALS_ENCRYPTION_KEY_*`, `CSRF_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, or `DATABASE_URL` across environments. Never seed synthetic UAT data into Staging or Production.

---

## 2. Service-Separated Variable Checklist (Staging & Production)

| Variable | Service(s) | Purpose | Safe Source / Generation |
|---|---|---|---|
| `NODE_ENV` / `APP_ENV` | `api`, `worker`, `web` | Runtime mode (`production` / `staging`) | Static config |
| `PORT_API` / `PORT_WEB` | `api`, `web` | Internal HTTP ports (`3001` / `3000`) | Static config |
| `TRUST_PROXY_HOPS` | `api` | Proxy hop count (`1` behind Caddy) | Static config |
| `COOKIE_SECURE` | `api` | Enforces `Secure` cookies (`true`) | Static config |
| `CORS_ALLOWED_ORIGINS` | `api` | Strict origin allowlist (`https://<domain>`) | Domain config |
| `DATABASE_URL` | `api`, `worker` | Least-privilege `sidomni_app` (`NOBYPASSRLS`) | Managed PG + `init-roles.sql` |
| `DIRECT_DATABASE_URL` | `migrate` only | `sidomni_migrator` for forward migrations | Managed PG + `init-roles.sql` |
| `PRIVATE_STORAGE_DIR` | `api`, `worker` | Persistent product image & export dir | Mounted block volume |
| `SUPABASE_URL` / `SUPABASE_JWKS_URL` | `api`, `worker` | Auth issuer & ES256 JWKS endpoint | Supabase Project Settings |
| `SUPABASE_ANON_KEY` | `api`, `web` | Public anon key for Supabase Auth API | Supabase Project Settings |
| `SUPABASE_SERVICE_ROLE_KEY` | `api` only | Admin user invite API (`/admin/users/invite`) | Supabase Project Settings (secret) |
| `SUPABASE_USE_LEGACY_HS256` | `api` | **Must be `false`** in staging & production | Static config |
| `CSRF_SECRET` | `api` | HMAC signing key for `sidomni_csrf` | `openssl rand -hex 32` |
| `HEALTH_CHECK_TOKEN` | `api` | Protects `/api/v1/health/ready` | `openssl rand -hex 24` |
| `ACTIVE_CREDENTIALS_KEY_VERSION` / `CREDENTIALS_ENCRYPTION_KEY_v1` | `api`, `worker` | AES-256-GCM envelope key for channel secrets | `openssl rand -hex 32` (offline vault backup) |
| `OWNER_ONBOARDING_TOKEN` | `api` (initial only) | One-time owner bootstrap; remove after setup | `openssl rand -hex 24` |
| `NEXT_PUBLIC_APP_URL` / `NEXT_PUBLIC_API_URL` | `web` | Public HTTPS origin (`https://<domain>`) | Domain config |
| `API_INTERNAL_URL` | `web` | Internal SSR API origin (`http://api:3001`) | Docker network |
