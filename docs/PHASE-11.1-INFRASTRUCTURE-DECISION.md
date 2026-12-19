# SidOmni — Phase 11.1 Infrastructure Decision & Architecture Reconciliation

**Date:** 2026-12-19  
**Baseline Code Commit:** `b3223a5e502f24c9499498ae90c56bde3e57eb28`  
**Decision Status:** **RECOMMENDED — AWAITING EXPLICIT OWNER APPROVAL BEFORE PROVISIONING**

---

## 1. Selected Architecture: Supabase Auth + DigitalOcean Bangalore (`BLR1`)

SidOmni separates **Identity & MFA** (Supabase Auth) from **Operational Data & Queues** (DigitalOcean Managed PostgreSQL 16 in `BLR1`, plus a DigitalOcean `BLR1` Droplet running `Caddy` + `web` + `api` + `worker`).

---

## 2. Codebase Reconciliation (Verified Against Source)

| Concern | Verification in SidOmni Codebase | Compatibility Result |
|---|---|---|
| **Supabase User Identity Mapping** | `UserProfile.id` (`packages/database/prisma/schema.prisma`) is a `UUID` (`@id @db.Uuid`) with **zero foreign-key coupling** to Supabase's internal `auth.users` table. | **Fully Compatible** |
| **ES256/JWKS Verification** | `JwtVerifierService` (`apps/api/src/security/jwt-verifier.service.ts`) verifies `ES256`/`RS256` JWTs via `${SUPABASE_URL}/auth/v1/.well-known/jwks.json` (`iss`, `aud: 'authenticated'`, `sub`, `session_id`, `aal`, `exp`). | **Fully Compatible** |
| **MFA & Step-Up Auth** | `AuthController` (`step-up`) & `login/page.tsx` interact with Supabase `/auth/v1/factors/*` and `/auth/v1/token` over HTTPS; `step_up_verified_at` is stored in `user_sessions`. | **Fully Compatible** |
| **Supabase Invitations** | `AdminController` (`POST /admin/users/invite`) invokes Supabase Admin API `/auth/v1/admin/users` via `SUPABASE_SERVICE_ROLE_KEY` over HTTPS. | **Fully Compatible** |
| **Migrations, Roles & FORCE RLS** | `infrastructure/postgres/init-roles.sql` provisions `sidomni_migrator` (`BYPASSRLS` for migrations only), `sidomni_app` (`NOBYPASSRLS` runtime), and `sidomni_maintenance`. All tenant tables enforce `FORCE ROW LEVEL SECURITY` with `SET LOCAL app.current_org_id`. | **Fully Compatible** |
| **Connection Pooling & Worker** | `PrismaService` and `apps/worker` (`pg-boss` in `pgboss` schema) connect directly to DigitalOcean Managed PG (`?sslmode=require`) with internal VPC zero-egress traffic in `BLR1`. | **Fully Compatible** |
| **Database Extensions** | Only `pgcrypto` is required (`CREATE EXTENSION IF NOT EXISTS "pgcrypto"` in `init-roles.sql`), supported natively on DigitalOcean Managed PostgreSQL 16. | **Fully Compatible** |
| **Backup & PITR Compatibility** | **Verified (2026-12-19):** DigitalOcean Managed PostgreSQL Basic (`$15/mo`) **includes automated daily backups + 7-day Point-in-Time Recovery (PITR) at `$0` extra charge**. Forking/restoring to a timestamp provisions a new cluster billed at hourly rates while active. | **Fully Compatible & Lowest Cost** |

---

## 3. Why Not Unified Supabase Pro + PITR for the Application Database?

- **Cost:** Supabase Pro (`$25/mo`) + 7-day PITR add-on (`~$100/mo`, requiring Small+ compute) totals **`~$125–$135/mo`** for DB+Auth+PITR alone, versus **`$15/mo`** for DigitalOcean Managed PG 16 (`BLR1`) with 7-day PITR included + **`$0`** Supabase Auth Free tier (or `$25/mo` Supabase Pro for SLA).
- **Latency & Data Residency:** DigitalOcean `BLR1` (Bangalore) provides low-latency Indian hosting for retail POS and marketplace operations, with free internal VPC bandwidth between the Droplet and Managed PG.
- **No Code Changes Required:** Existing `infrastructure/docker-compose.prod.yml`, `infrastructure/Caddyfile`, and `infrastructure/postgres/init-roles.sql` already target this exact architecture.
