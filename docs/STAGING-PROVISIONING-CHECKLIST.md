# SidOmni — Staging Provisioning Checklist & Owner Approval Gate (Phase 11.1)

**Status:** **STOPPED AT OWNER APPROVAL GATE** *(Do not purchase or provision paid infrastructure without explicit owner approval)*

---

## 1. Required Accounts & Owner Inputs
1. **DigitalOcean Account** (with 2FA enabled & payment method).
2. **Supabase Account** (separate Staging project in `ap-south-1` Mumbai / `ap-southeast-1` Singapore).
3. **Cloudflare Account** (free DNS + R2 bucket for encrypted off-host backups).
4. **Domain / Subdomain:** e.g. `staging.yourdomain.in` pointed to the Staging Droplet IPv4.
5. **Optional (when scaling):** Resend account (transactional email), Sentry account (error tracking).

## 2. Step-by-Step Staging Provisioning Sequence (Post-Approval)
1. **Provision DigitalOcean `BLR1` Droplet:** Ubuntu 24.04 LTS, `2 vCPU / 2 GB RAM` (`$12/mo`) or `4 GB RAM` (`$24/mo`), SSH key only, UFW allowing `22`, `80`, `443` only.
2. **Attach Block Volume (`20 GB`, `BLR1`):** Format `ext4` and mount at `/var/lib/sidomni/storage` (`sidomni_storage`).
3. **Provision DigitalOcean Managed PostgreSQL 16 (`BLR1`):** Basic `1 vCPU / 1 GB / 10 GB` (`$15/mo`, 7-day PITR included), restrict Trusted Sources to the Staging Droplet only.
4. **Bootstrap DB Roles:** Run `CREATE DATABASE sidomni_staging;` and `infrastructure/postgres/init-roles.sql`, replacing all placeholder passwords with 32-byte random passwords.
5. **Configure Staging Supabase Auth:** Confirm Email ON, Self-Signup OFF, TOTP MFA ON, `Site URL = https://staging.yourdomain.in`, `Redirect URLs = https://staging.yourdomain.in/**`.
6. **Deploy via `docker-compose.prod.yml`:** Create service-separated `.env.*.staging` files (`chmod 600`), run `migrate` profile, run `pnpm db:rls:verify`, and bring up `caddy`, `api`, `worker`, and `web`.
7. **Execute Staging DR & Operational Acceptance:** Run physical PITR fork drill, `PRIVATE_STORAGE_DIR` restore drill, and full functional acceptance without touching UAT or production.
