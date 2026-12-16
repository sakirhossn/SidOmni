# SidOmni — Development Environment Setup Guide

**Supported OS:** Windows 11/10 (PowerShell 5.1+ / 7+), Linux, macOS  
**Verified Workstation Baseline (2026-12-12):**
- `node`: `v26.13.1` (`.node-version` pinned to `22.14.0` LTS; `engines.node: >=22.12.0`)
- `pnpm`: `12.16.1`
- `git`: `2.56.1.windows.1`
- `docker` / `psql`: **not installed**

---

## 1. Dedicated Dev-Only Supabase Project Setup (Windows)

1. Create a **free, development-only** Supabase project (never store production customer data or secrets in it).
2. **Authentication Settings (Supabase Dashboard -> Authentication -> Providers / Settings):**
   - Disable **Enable Sign Ups** (public self-registration must be disabled; users are invited or onboarded via the token-gated first-owner bootstrap).
   - Enable **Confirm Email** (`email_verified = true` required for onboarding).
   - Enable **Multi-Factor Authentication (TOTP)** under Authentication -> MFA.
   - Configure **Site URL** as `http://localhost:3000` and **Redirect URLs** as `http://localhost:3000/login`.
3. **API & JWT Settings (Project Settings -> API & JWT Keys):**
   - Copy `Project URL` -> `SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_URL`.
   - Copy `anon` `public` key -> `SUPABASE_ANON_KEY` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
   - Set `SUPABASE_JWKS_URL=https://<PROJECT_REF>.supabase.co/auth/v1/.well-known/jwks.json` and `SUPABASE_USE_LEGACY_HS256=false` (recommended asymmetric signing). Only set `SUPABASE_USE_LEGACY_HS256=true` + `SUPABASE_JWT_SECRET` if your dev project has not enabled asymmetric JWKS.

---

## 2. Architecture Evaluation: Single Supabase Project for Auth + PostgreSQL

- **Can a single dev Supabase project provide both Auth and PostgreSQL?**
  - **Partially / With Caveats:** Supabase provides managed PostgreSQL 15/16+ and Auth, **but** Supabase's default `postgres` / `service_role` / `authenticated` roles have specific hosting-provider grants, and Supabase's transaction pooler (Supavisor port `6543`) requires `DIRECT_DATABASE_URL` (port `5432`) for Prisma migrations.
  - **Custom Restricted Roles (`sidomni_migrator`, `sidomni_app` with `NOBYPASSRLS`):** You can create `sidomni_migrator` and `sidomni_app` in Supabase SQL Editor (`infrastructure/postgres/init-roles.sql`), **or** pair **Supabase Auth** with **local Docker PostgreSQL 16** (`infrastructure/docker-compose.yml`) for cleanest role separation and `pg-boss` worker testing.
  - **Worker (`apps/worker`):** Requires a persistent long-running Node process (never serverless) connected via `DATABASE_URL` (`sidomni_app`).

---

## 3. Windows Step-by-Step Local Setup

```powershell
# 1. Copy environment template (NEVER commit .env.local)
Copy-Item .env.example .env.local

# 2. Generate independent 256-bit cryptographically secure secrets (run once per variable):
# CSRF_SECRET:
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
# OWNER_ONBOARDING_TOKEN:
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"

# 3. Start local PostgreSQL 16 (with init-roles.sql) if using Docker Desktop:
docker compose -f infrastructure/docker-compose.yml up -d postgres

# 4. Install, generate Prisma client, migrate, and verify restricted RLS role:
pnpm install --frozen-lockfile
pnpm db:generate
pnpm db:migrate
pnpm db:rls:verify

# 5. Start web + api + worker:
pnpm dev
```
