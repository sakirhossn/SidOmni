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
