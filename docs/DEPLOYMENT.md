# SidOmni — Complete Cloud Deployment, Operations & Recovery Guide

**Last Updated:** 2026-12-19  
**Target Audience:** Non-technical administrator / DevOps operator deploying SidOmni for an Indian e-commerce & retail business  
**Local Environment Setup:** See [ENVIRONMENT-SETUP.md](./ENVIRONMENT-SETUP.md) | [ENVIRONMENT-CONFIGURATION-GUIDE.md](./ENVIRONMENT-CONFIGURATION-GUIDE.md)  
**Phase 11 Cost & Staging Guides:** [INFRASTRUCTURE-COST-ESTIMATE.md](./INFRASTRUCTURE-COST-ESTIMATE.md) | [STAGING-ARCHITECTURE.md](./STAGING-ARCHITECTURE.md) | [PRODUCTION-CUTOVER-RUNBOOK.md](./PRODUCTION-CUTOVER-RUNBOOK.md) | [RELEASE-ROLLBACK-PLAN.md](./RELEASE-ROLLBACK-PLAN.md)  
**Backup & DR Details:** See [BACKUP-RECOVERY.md](./BACKUP-RECOVERY.md)

> **Important Approval Gate:** Do **not** purchase hosting, provision paid cloud infrastructure, or tag `v1.0.0` until all CI/security gates are green and explicit owner approval is given.

---

## 1. Hosting Provider Comparison (India Commercial Baseline)

SidOmni runs **4 always-on components**: `web` (Next.js), `api` (NestJS + Chromium PDF), `worker` (persistent `pg-boss` background process — **cannot** be serverless), and **PostgreSQL 16+** (with `FORCE RLS` and PITR backups), plus **Supabase Auth** (TOTP MFA).

| Provider | Indian Region | Minimum Viable Plan (2 vCPU / 4 GB + Managed PG) | Managed PostgreSQL + PITR | Persistent Storage | Maintenance & Beginner UX | Recommendation |
|---|---|---|---|---|---|---|
| **DigitalOcean (Bangalore `BLR1`)** | **Yes (`BLR1` Bangalore)** | Droplet 2 vCPU / 4 GB RAM / 80 GB SSD (\$24/mo ≈ ₹2,040) + Managed PG 16 Basic 1 GB / 10 GB (\$15/mo ≈ ₹1,275) + Volume 20 GB (\$2/mo ≈ ₹170) | **Yes** (automated daily backups + PITR) | Block Volumes (`ext4`, instant snapshots) | **Best balance** — clean UI, predictable INR-equivalent billing, `BLR1` low latency to India | **Recommended Starting Option** |
| **Hetzner Cloud** | **No** (Singapore / EU / US only) | CPX21 (3 vCPU / 4 GB RAM, €7.59/mo ≈ ₹690) + self-managed PG | **No** managed PG (must self-manage PG + WAL-G backups) | Cloud Volumes | Lowest raw cost, but higher DBA maintenance & no Indian datacenter | Not recommended for non-technical admin |
| **Railway** | **No** (Singapore `ap-southeast1` closest) | Usage-based (~₹2,500–₹4,500/mo for 3 services + PG) | Basic PG (no native DO-style PITR SLA on starter) | Persistent Volumes (single-service mount) | Very easy Git deploy, but usage pricing can spike & no India region | Secondary option for staging |
| **Render** | **No** (Singapore closest) | Starter/Standard services + Managed PG (\$19+/mo) | Yes (on paid PG plans) | Persistent Disks | Easy UI, but 3 always-on services + PG cost more than DO (`~₹4,800+/mo`) | Secondary option |
| **AWS Lightsail** | **Yes (`ap-south-1` Mumbai)** | 4 GB RAM / 2 vCPU instance (\$24/mo ≈ ₹2,040) + Managed DB (\$15/mo ≈ ₹1,275) | Yes (7-day automated snapshots) | Block Storage | Similar price to DO, but AWS console & IAM complexity is steeper for beginners | Viable alternative in Mumbai |

---

## 2. Recommended Architecture, Specs & Monthly/Annual Cost (INR)

### Preferred Stack: **DigitalOcean Bangalore (`BLR1`) + Supabase Auth (Free/Pro)**

- **Application Server (`BLR1` Droplet — Ubuntu 24.04 LTS):**
  - **Minimum:** 2 vCPU, 4 GB RAM, 80 GB NVMe SSD (runs Caddy + Web + API + Worker).
  - **Recommended (Growth):** 4 vCPU, 8 GB RAM, 160 GB NVMe SSD.
- **Database (`BLR1` Managed PostgreSQL 16):**
  - **Minimum:** 1 vCPU, 1 GB RAM, 10 GB SSD (with automated daily backups + PITR).
  - **Recommended (Growth):** 2 vCPU, 4 GB RAM, 50 GB SSD.
- **Persistent Private Storage:** DigitalOcean Block Storage Volume (**20 GB** minimum, mounted at `/var/lib/sidomni/storage` for product images & exports).
- **Off-Server Encrypted Backups:** DigitalOcean Spaces (`BLR1`, 250 GB included in \$5/mo base) or S3-compatible bucket.

### Estimated Expenses (INR, USD ≈ ₹85, + 18% GST for Indian billing)

| Line Item | Minimum Baseline (Monthly) | Recommended Growth (Monthly) |
|---|---:|---:|
| Droplet (`BLR1` Ubuntu 24.04 LTS) | \$24.00 (₹2,040) | \$48.00 (₹4,080) |
| Managed PostgreSQL 16 (with backups/PITR) | \$15.00 (₹1,275) | \$60.00 (₹5,100) |
| Block Storage Volume (20 GB / 50 GB) | \$2.00 (₹170) | \$5.00 (₹425) |
| Spaces Object Storage (Encrypted Off-Server Backups) | \$5.00 (₹425) | \$5.00 (₹425) |
| Supabase Auth (Free up to 50k MAU / Pro for SLA) | ₹0 (Free) | \$25.00 (₹2,125) |
| Domain (`yourbrand.in` / `.com`) | ~₹85/mo (₹1,000/yr) | ~₹85/mo (₹1,000/yr) |
| **Subtotal** | **~₹3,995 / month** | **~₹12,240 / month** |
| **18% GST (DigitalOcean/Supabase)** | ~₹705 / month | ~₹2,188 / month |
| **Total Estimated Cost** | **~₹4,700 / month (~₹56,400 / year)** | **~₹14,428 / month (~₹1,73,136 / year)** |

---

## 3. Account Creation & Initial Cloud Provisioning

### Step 3.1: Create Accounts
1. **DigitalOcean:** [https://www.digitalocean.com/](https://www.digitalocean.com/) — Add billing method and enable **2FA (Authenticator App)** on your DigitalOcean account.
2. **Supabase (Auth Only):** [https://supabase.com/](https://supabase.com/) — Create a project in **Mumbai (`ap-south-1`)** or **Singapore (`ap-southeast-1`)**.
3. **Domain Registrar (e.g., Cloudflare Registrar / Namecheap):** [https://www.cloudflare.com/products/registrar/](https://www.cloudflare.com/products/registrar/) — Point DNS to your Droplet's public IPv4.

### Step 3.2: Provision Ubuntu 24.04 LTS Droplet (`BLR1`)
In DigitalOcean Dashboard (**Create → Droplets**):
- **Region:** Bangalore (`BLR1`)
- **Image:** Ubuntu `24.04 (LTS) x64`
- **Size:** Basic → Regular SSD → **2 vCPU / 4 GB RAM** (\$24/mo)
- **Authentication:** SSH Key (recommended; paste your local `~/.ssh/id_ed25519.pub`)
- **Add-ons:** Enable **Monitoring** (free). Create a **20 GB Volume** in `BLR1` and attach it to this Droplet.

---

## 4. Server Setup, Docker & Private GitHub Connection

> **Where to run:** SSH into your Droplet from your local terminal: `ssh root@YOUR_DROPLET_IP`

### Step 4.1: Update OS, Configure Firewall & Mount Persistent Volume
```bash
apt update && apt upgrade -y
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable
ufw status
```
**Expected output:** `Status: active` with `OpenSSH`, `80/tcp`, and `443/tcp` allowed. (Ports `3000`, `3001`, and `5432` remain closed to the public internet.)

Mount the DigitalOcean 20 GB volume at `/var/lib/sidomni/storage`:
```bash
lsblk
# Replace /dev/sda with your attached volume device name shown by lsblk (e.g. /dev/sda)
mkfs.ext4 -F /dev/disk/by-id/scsi-0DO_Volume_sidomni-storage
mkdir -p /var/lib/sidomni/storage
mount -o discard,defaults,noatime /dev/disk/by-id/scsi-0DO_Volume_sidomni-storage /var/lib/sidomni/storage
echo '/dev/disk/by-id/scsi-0DO_Volume_sidomni-storage /var/lib/sidomni/storage ext4 defaults,nofail,discard 0 2' >> /etc/fstab
```

### Step 4.2: Install Docker Engine & Docker Compose Plugin
```bash
curl -fsSL https://get.docker.com | sh
docker --version
docker compose version
```
**Expected output:** `Docker version 27.x` (or newer) and `Docker Compose version v2.x`.

### Step 4.3: Connect to Private GitHub Repository (Read-Only Deploy Key)
```bash
ssh-keygen -t ed25519 -C "sidomni-prod-deploy" -f /root/.ssh/sidomni_deploy -N ""
cat /root/.ssh/sidomni_deploy.pub
```
1. Copy the printed public key.
2. Go to GitHub: `sakirhossn/SidOmni` → **Settings → Deploy keys → Add deploy key** (leave **Allow write access** unchecked).
3. Clone the repository on the server:
```bash
cat <<'EOF' >> /root/.ssh/config
Host github.com
  IdentityFile /root/.ssh/sidomni_deploy
  IdentitiesOnly yes
EOF
mkdir -p /opt && cd /opt
git clone git@github.com:sakirhossn/SidOmni.git sidomni
cd /opt/sidomni
```

---

## 5. Managed PostgreSQL & Supabase Auth Configuration

### Step 5.1: Managed PostgreSQL 16 (`BLR1`)
1. In DigitalOcean (**Create → Databases → PostgreSQL 16**), choose **Bangalore (`BLR1`)**, 1 vCPU / 1 GB RAM (\$15/mo).
2. Under **Trusted Sources**, add your **Droplet** so only your server can connect.
3. Verify **Automated Backups & PITR** are enabled in the Database **Settings** tab.
4. Connect as the DigitalOcean `doadmin` superuser from your Droplet and run `infrastructure/postgres/init-roles.sql` to create `sidomni_migrator`, `sidomni_app` (`NOBYPASSRLS`), and `sidomni_maintenance`:
```bash
# Run on Droplet: replace HOST, PORT, and DOADMIN_PASSWORD from DigitalOcean Dashboard
psql "postgresql://doadmin:DOADMIN_PASSWORD@HOST:25060/defaultdb?sslmode=require" -c "CREATE DATABASE sidomni_prod;"
psql "postgresql://doadmin:DOADMIN_PASSWORD@HOST:25060/sidomni_prod?sslmode=require" -f /opt/sidomni/infrastructure/postgres/init-roles.sql
```
5. Immediately replace the default passwords in `init-roles.sql` with strong random passwords:
```bash
psql "postgresql://doadmin:DOADMIN_PASSWORD@HOST:25060/sidomni_prod?sslmode=require" -c "
  ALTER ROLE sidomni_app WITH PASSWORD 'STRONG_APP_PASSWORD_HERE';
  ALTER ROLE sidomni_migrator WITH PASSWORD 'STRONG_MIGRATOR_PASSWORD_HERE';
  ALTER ROLE sidomni_maintenance WITH PASSWORD 'STRONG_MAINT_PASSWORD_HERE';
"
```

### Step 5.2: Supabase Auth Setup
1. In Supabase Dashboard → **Authentication → Providers → Email**:
   - Enable **Email** provider.
   - Set **Confirm email = ON**.
   - **Disable public self-signup** (unless temporarily bootstrapping the first owner).
2. In **Authentication → Multi-Factor Authentication**:
   - Enable **TOTP (App Authenticator)**.
3. Record from **Project Settings → API**:
   - `SUPABASE_URL` (e.g., `https://xxxx.supabase.co`)
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_JWKS_URL` (`https://xxxx.supabase.co/auth/v1/.well-known/jwks.json`)

---

## 6. Secrets, Service-Separated Environment Files & Reverse Proxy

### Step 6.1: Generate Strong Encryption & Security Keys
Run on the Droplet and **save a copy offline in your password manager / encrypted vault** (losing `CREDENTIALS_ENCRYPTION_KEY_V1` makes stored marketplace credentials unrecoverable):
```bash
echo "CSRF_SECRET=$(openssl rand -hex 32)"
echo "HEALTH_CHECK_TOKEN=$(openssl rand -hex 24)"
echo "CREDENTIALS_ENCRYPTION_KEY_V1=$(openssl rand -hex 32)"
echo "OWNER_ONBOARDING_TOKEN=$(openssl rand -hex 24)"
```

### Step 6.2: Create Service-Separated `.env.*.production` Files
Keep `DIRECT_DATABASE_URL` (`sidomni_migrator`) **strictly** in `.env.migrate.production` so `api`, `worker`, and `web` never hold migration privileges:

```bash
cd /opt/sidomni
umask 077
```

1. **`.env.migrate.production`** (migration-only):
   - `DATABASE_URL=postgresql://sidomni_app:STRONG_APP_PASSWORD@HOST:25060/sidomni_prod?sslmode=require`
   - `DIRECT_DATABASE_URL=postgresql://sidomni_migrator:STRONG_MIGRATOR_PASSWORD@HOST:25060/sidomni_prod?sslmode=require`

2. **`.env.api.production`** (`api` service):
   - `NODE_ENV=production`
   - `APP_ENV=production`
   - `PORT_API=3001`
   - `TRUST_PROXY_HOPS=1`
   - `COOKIE_SECURE=true`
   - `CORS_ALLOWED_ORIGINS=https://app.yourdomain.in`
   - `PRIVATE_STORAGE_DIR=/var/lib/sidomni/storage`
   - `DATABASE_URL=postgresql://sidomni_app:STRONG_APP_PASSWORD@HOST:25060/sidomni_prod?sslmode=require`
   - `SUPABASE_URL=https://xxxx.supabase.co`
   - `SUPABASE_ANON_KEY=...`
   - `SUPABASE_JWKS_URL=https://xxxx.supabase.co/auth/v1/.well-known/jwks.json`
   - `SUPABASE_USE_LEGACY_HS256=false`
   - `CSRF_SECRET=...`
   - `HEALTH_CHECK_TOKEN=...`
   - `ACTIVE_CREDENTIALS_KEY_VERSION=v1`
   - `CREDENTIALS_ENCRYPTION_KEY_V1=...`
   - `OWNER_ONBOARDING_TOKEN=...` *(remove after first-owner onboarding completes)*

3. **`.env.worker.production`** (`worker` service):
   - `NODE_ENV=production`, `APP_ENV=production`, `PORT_API=3001`, `TRUST_PROXY_HOPS=1`, `COOKIE_SECURE=true`
   - `CORS_ALLOWED_ORIGINS=https://app.yourdomain.in`, `PRIVATE_STORAGE_DIR=/var/lib/sidomni/storage`
   - `DATABASE_URL=postgresql://sidomni_app:STRONG_APP_PASSWORD@HOST:25060/sidomni_prod?sslmode=require`
   - `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_JWKS_URL`, `SUPABASE_USE_LEGACY_HS256=false`
   - `CSRF_SECRET`, `HEALTH_CHECK_TOKEN`, `ACTIVE_CREDENTIALS_KEY_VERSION=v1`, `CREDENTIALS_ENCRYPTION_KEY_V1`

4. **`.env.web.production`** (`web` service — **no DB URLs or server secrets**):
   - `NODE_ENV=production`
   - `NEXT_PUBLIC_APP_URL=https://app.yourdomain.in`
   - `NEXT_PUBLIC_API_URL=https://app.yourdomain.in`
   - `NEXT_PUBLIC_SUPABASE_URL=https://xxxx.supabase.co`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY=...`

Lock permissions: `chmod 600 /opt/sidomni/.env.*.production`

### Step 6.3: Domain, DNS & Automatic HTTPS (Caddy)
1. In your DNS provider, create an `A` record: `app.yourdomain.in` → `YOUR_DROPLET_IP` (TTL 300s).
2. `infrastructure/Caddyfile` automatically provisions Let's Encrypt TLS 1.2/1.3 certificates for `SIDOMNI_DOMAIN`, routes `/api/*` to `api:3001`, and routes `/*` to `web:3000`.

---

## 7. Database Migration, Container Deployment & Owner Onboarding

> **Where to run:** On the Droplet in `/opt/sidomni`

### Step 7.1: Build & Run Database Migrations
```bash
export SIDOMNI_DOMAIN=app.yourdomain.in
export NEXT_PUBLIC_APP_URL=https://app.yourdomain.in
export NEXT_PUBLIC_API_URL=https://app.yourdomain.in
export NEXT_PUBLIC_SUPABASE_URL=https://xxxx.supabase.co
export NEXT_PUBLIC_SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_KEY

docker compose -f infrastructure/docker-compose.prod.yml build
docker compose -f infrastructure/docker-compose.prod.yml --profile migrate run --rm migrate
```
**Expected output:** `19 migrations found in prisma/migrations` → `All migrations have been successfully applied.`

Verify `FORCE ROW LEVEL SECURITY` as `sidomni_app`:
```bash
docker compose -f infrastructure/docker-compose.prod.yml run --rm --no-deps api pnpm db:rls:verify
```
**Expected output:** `RLS verification passed for role=sidomni_app (rolsuper=false, rolbypassrls=false, fail-closed=true, auth_rate_limits=locked)`

### Step 7.2: Start Web, API, Worker & Caddy
```bash
docker compose -f infrastructure/docker-compose.prod.yml up -d
docker compose -f infrastructure/docker-compose.prod.yml ps
```
**Expected output:** `sidomni-caddy`, `sidomni-api`, `sidomni-worker`, and `sidomni-web` all `Up (healthy)`.

Verify API liveness & readiness (load `HEALTH_CHECK_TOKEN` from `.env.api.production` or your runtime environment first):
```bash
curl -sf https://app.yourdomain.in/api/v1/health/live
curl -sf -H "X-Health-Token: ${HEALTH_CHECK_TOKEN}" https://app.yourdomain.in/api/v1/health/ready
```

### Step 7.3: First-Owner Onboarding & MFA
1. Create your initial admin user in **Supabase Dashboard → Authentication → Users → Add user** (check **Auto Confirm User**).
2. Open `https://app.yourdomain.in/onboarding`.
3. Sign in with your Supabase email/password, **enroll & verify TOTP MFA (`aal2`)** using your authenticator app, enter your Organization Name, Slug, Full Name, and `OWNER_ONBOARDING_TOKEN`, and submit.
4. Remove `OWNER_ONBOARDING_TOKEN` from `.env.api.production` and restart `api`: `docker compose -f infrastructure/docker-compose.prod.yml up -d api`.

---

## 8. Off-Server Encrypted Backups, Monitoring & Recovery

1. **Automated Off-Server Encrypted Backups:**
   - Schedule a daily cron job on the Droplet using `sidomni_maintenance` (`pg_dump --format=custom`) and `tar` of `/var/lib/sidomni/storage`, encrypted with `openssl enc -aes-256-cbc -pbkdf2` and uploaded to DigitalOcean Spaces (`BLR1`). See [BACKUP-RECOVERY.md](./BACKUP-RECOVERY.md) for the exact script and monthly restore drill (`verify-backup-restore-drill.mjs`).
2. **Monitoring & Alerts:**
   - Configure uptime monitoring (e.g., DigitalOcean Uptime / Better Stack) on `GET /api/v1/health/live` (1-min interval) and `GET /api/v1/health/ready` (`X-Health-Token`).
   - Monitor container logs: `docker compose -f infrastructure/docker-compose.prod.yml logs -f --tail=100 api worker`.
   - Alert on: worker heartbeat missed (`> 2 min`), `channel_sync_jobs` `DEAD_LETTER` count `> 0`, `AUTH_EXPIRED`, or 5xx spikes.

---

## 9. Safe Updates, Rollback & GitHub Branch Protection

### Safe Update Procedure
```bash
cd /opt/sidomni
git fetch origin main
git checkout <VERIFIED_COMMIT_OR_TAG>
docker compose -f infrastructure/docker-compose.prod.yml build
docker compose -f infrastructure/docker-compose.prod.yml --profile migrate run --rm migrate
docker compose -f infrastructure/docker-compose.prod.yml up -d
```

### Rollback Procedure
1. **Application Container Rollback:** Re-checkout the previous verified tag/commit and run `docker compose -f infrastructure/docker-compose.prod.yml up -d` (pause `worker` if a schema change is being reverted).
2. **Database Rollback:** Never run `DROP`/`TRUNCATE` on append-only ledgers (`inventory_movements`, `audit_logs`, `order_events`). Either deploy a compensating forward migration or perform Managed PostgreSQL PITR to the pre-deploy timestamp per [BACKUP-RECOVERY.md](./BACKUP-RECOVERY.md).

### GitHub Branch Protection (`sakirhossn/SidOmni` → `main`)
Require pull requests (≥ 1 approval), `enforce_admins: true`, disable force-push/deletion, and require all **8** status checks:
- `Lint, Typecheck, Unit Tests & Audit` (`quality-and-security`)
- `Secret Scan (Gitleaks)` (`gitleaks`)
- `SAST Scan (Semgrep)` (`semgrep`)
- `Filesystem Vulnerability & Misconfig Scan (Trivy)` (`trivy`)
- `OSV Vulnerability Scan` (`osv-scanner`)
- `PostgreSQL Migrations & FORCE RLS Verification` (`postgres-rls-verification`)
- `Playwright E2E & Accessibility (WCAG 2.2 AA)` (`e2e-accessibility`)
- `Production Container Build & Smoke Test` (`docker-smoke-test`)

---

## 10. Channel & POS Operational Setup (Post-Deployment)

- **Amazon SP-API & Flipkart Seller API:** Navigate to **Sales Channels → Connect Channel**, enter official seller credentials (`LWA` / `Flipkart OAuth` — endpoints are strictly allowlisted to official Amazon/Flipkart domains), click **Verify Connection**, and map SKUs.
- **Meesho (File-Based):** Use **Sales Channels → Meesho File Import** to upload Meesho Order CSV/XLSX files (preview → duplicate check → apply) and **Finance → Settlements** for payout reconciliation.
- **Shopify & WooCommerce (Optional Future Expansion):** Remain **optional and disconnected**; no website credentials are required for initial deployment.
- **Local Shop POS:** Create a warehouse/store under **Locations**, create a register under **POS → Registers**, open a shift session with opening float, and process barcode/SKU checkouts with automatic GST invoice generation.

---

## 11. Staging Acceptance & Production Cutover Checklist

- [ ] All 8 GitHub Actions CI jobs pass on the target release commit.
- [ ] `pnpm db:migrate` (19 migrations) and `pnpm db:rls:verify` pass on Managed PostgreSQL.
- [ ] `https://app.yourdomain.in` serves valid TLS 1.2+ certificate via Caddy.
- [ ] `/api/v1/health/live` and `/api/v1/health/ready` return `200 OK` (DB + Worker `HEALTHY`).
- [ ] First-owner `/onboarding` completed with TOTP MFA (`aal2`) and `OWNER_ONBOARDING_TOKEN` removed.
- [ ] Test invoice PDF generation succeeds inside `sidomni-api` container.
- [ ] Daily off-server encrypted backup + isolated restore drill verified.
- [ ] Explicit owner approval received before production cutover and `v1.0.0` tagging.
