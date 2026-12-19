# SidOmni — Oracle Cloud Always Free Deployment Guide (Ubuntu 24.04 LTS ARM64)

**Last Updated:** 2026-12-19 *(OCI Always Free limits verified against official Oracle Cloud documentation)*  
**Compose Stack:** [infrastructure/docker-compose.oracle.yml](../infrastructure/docker-compose.oracle.yml)  
**Self-Hosted PG Backups:** [SELF-HOSTED-POSTGRESQL-BACKUP-GUIDE.md](./SELF-HOSTED-POSTGRESQL-BACKUP-GUIDE.md)  
**ARM64 Compatibility:** [ARM64-COMPATIBILITY-REPORT.md](./ARM64-COMPATIBILITY-REPORT.md)

> **Important:** Do **not** provision paid Oracle services without explicit owner approval. Always Free tenancies have regional capacity limits (`Out of capacity` in popular regions like Mumbai/Hyderabad) and an **idle reclamation policy**.

---

## 1. Verified Oracle Cloud Always Free Limits (`2025/2026`)

| Resource | Always Free Allowance | Notes & Caveats |
|---|---|---|
| **Compute (Ampere A1 Flex ARM64)** | **2 OCPUs + 12 GB RAM** total pool | Can be 1 VM (`2 OCPU / 12 GB`) or 2 VMs (`1 OCPU / 6 GB` each). *(Adjusted by Oracle from legacy 4 OCPU / 24 GB.)* |
| **Block & Boot Storage** | **200 GB** total | Minimum boot volume is `47 GB`; allocate e.g. `100 GB` boot volume for OS, Docker images, DB, and `PRIVATE_STORAGE_DIR`. |
| **Outbound Bandwidth** | **10 TB / month** | Inbound traffic is free. |
| **Idle Reclamation Policy** | Reclaimed if `< 20%` CPU, `< 20%` Network, AND `< 20%` Memory (A1) for **7 consecutive days** (95th percentile) | Upgrading to Pay-As-You-Go (PAYG) while staying strictly inside Always Free resource caps exempts instances from idle reclamation. |

---

## 2. Step-by-Step Ubuntu 24.04 LTS ARM64 Deployment

### Step 2.1: Oracle Account & VM Creation
1. Sign up at [cloud.oracle.com](https://www.oracle.com/cloud/free/), select your Home Region (e.g., `India West (Mumbai)` or `India South (Hyderabad)`), and enable MFA on your OCI user.
2. Go to **Compute → Instances → Create Instance**:
   - **Name:** `sidomni-staging`
   - **Image:** `Canonical Ubuntu 24.04 Minimal aarch64` (ARM64)
   - **Shape:** `VM.Standard.A1.Flex` → **2 OCPUs, 12 GB RAM**
   - **Boot Volume:** `100 GB` (within 200 GB Always Free limit)
   - **SSH Keys:** Upload your `id_ed25519.pub` public key.
3. **VCN / Security List:** Allow inbound TCP `22` (restricted to your IP), `80`, and `443` **only**. Never open port `5432`, `3000`, or `3001` to the internet.

### Step 2.2: SSH, OS Firewall (`iptables`/`ufw`) & Docker Installation
```bash
ssh ubuntu@<OCI_PUBLIC_IP>
sudo apt update && sudo apt upgrade -y
# Ubuntu on OCI uses iptables rules by default; allow 80 & 443 cleanly alongside ufw or netfilter-persistent:
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo netfilter-persistent save

# Install Docker Engine & Docker Compose plugin (native ARM64)
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu
newgrp docker
docker --version && docker compose version
```

### Step 2.3: Clone Repository & Configure Environment
```bash
sudo mkdir -p /opt/sidomni && sudo chown ubuntu:ubuntu /opt/sidomni
git clone https://github.com/sakirhossn/SidOmni.git /opt/sidomni
cd /opt/sidomni
umask 077
```
1. Generate strong secrets (`openssl rand -hex 32` for `CSRF_SECRET` & `CREDENTIALS_ENCRYPTION_KEY_V1`, `openssl rand -hex 24` for `HEALTH_CHECK_TOKEN` & `OWNER_ONBOARDING_TOKEN`, plus unique DB passwords).
2. Create `.env` (for Compose substitutions: `SIDOMNI_DOMAIN`, `POSTGRES_SUPERUSER_PASSWORD`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`) and service-separated `.env.migrate.oracle`, `.env.api.oracle`, `.env.worker.oracle`, `.env.web.oracle` (pointing `DATABASE_URL` / `DIRECT_DATABASE_URL` to `@postgres:5432/sidomni`, with `SUPABASE_USE_LEGACY_HS256=false` and `COOKIE_SECURE=true`).
3. Immediately after `postgres` initializes, update the `init-roles.sql` default passwords using `ALTER ROLE ... WITH PASSWORD '<RANDOM_PASSWORD>';`.

### Step 2.4: Domain, Supabase Auth, Migrations & Launch
1. **DNS:** Point `A` record for `staging.yourdomain.in` to `<OCI_PUBLIC_IP>` (Cloudflare DNS or registrar).
2. **Supabase Auth:** Enable Email + Confirm Email + TOTP MFA; disable public self-signup; add `https://staging.yourdomain.in/**` to Redirect URLs.
3. **Build, Migrate & Start:**
```bash
cd /opt/sidomni
docker compose -f infrastructure/docker-compose.oracle.yml build
docker compose -f infrastructure/docker-compose.oracle.yml up -d postgres
docker compose -f infrastructure/docker-compose.oracle.yml --profile migrate run --rm migrate
docker compose -f infrastructure/docker-compose.oracle.yml up -d
```
4. **Verify Health & RLS:**
   - `curl -fsS https://staging.yourdomain.in/api/v1/health/live` -> `{"status":"ok"}`
   - `docker compose -f infrastructure/docker-compose.oracle.yml exec api pnpm db:rls:verify`

### Step 2.5: Updates, Rollback & Monitoring
- **Update:** `git pull origin main && docker compose -f infrastructure/docker-compose.oracle.yml build && docker compose -f infrastructure/docker-compose.oracle.yml --profile migrate run --rm migrate && docker compose -f infrastructure/docker-compose.oracle.yml up -d`
- **Rollback:** `git checkout <PREVIOUS_SHA>` and rebuild/restart containers (never run destructive down-migrations).
- **Monitoring:** Configure Sentry + external HTTPS uptime ping on `/api/v1/health/live` + disk/memory cron alerts (`df -h`, `docker stats --no-stream`).
