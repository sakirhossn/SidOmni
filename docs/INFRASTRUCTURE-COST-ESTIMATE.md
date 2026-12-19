# SidOmni — Cloud Infrastructure Comparison & Cost Estimate

**Pricing Verification Date:** 2026-12-19 *(Verified against official provider documentation)*  
**FX Reference:** 1 USD ≈ ₹85 (plus applicable 18% GST for Indian billing)  
**Approval Gate:** Do **not** purchase or provision paid infrastructure without explicit owner approval.

---

## 1. Provider Comparison

| Component | Recommended Option | Alternative Option | Notes & Trade-offs |
|---|---|---|---|
| **Compute (`web`, `api`, `worker`)** | **DigitalOcean Droplets (`BLR1` Bangalore)** | **Railway** / **Render** | DO provides India (`BLR1`) low latency and predictable flat pricing (`$12–$48/mo`). Railway (`$5–$20/mo` + usage) & Render (`$25/mo` + instance tiers) are easier PaaS but lack India regions (`ap-southeast1` Singapore). |
| **Managed PostgreSQL** | **DigitalOcean Managed PG 16 (`BLR1`)** | **Supabase Pro + PITR** | DO Managed PG starts at `$15/mo` with automated backups/PITR in India. Supabase Pro (`$25/mo`) + PITR add-on (`~$100/mo` for 7-day retention, requires Small+ compute) is higher cost for DB+PITR, though Supabase Auth Free/Pro is ideal for Identity/MFA. |
| **Auth (Identity + TOTP MFA)** | **Supabase Auth (Free / Pro)** | — | Free up to 50k MAU (`$0`); Pro (`$25/mo`) adds SLA & email/support guarantees. |
| **Off-Host Backups / Storage** | **Cloudflare R2** | **DO Spaces (`BLR1`)** | Cloudflare R2 (`$0.0185/GB-mo`, `$0` egress) vs DO Spaces (`$5/mo` for 250 GB). |
| **DNS / CDN / HTTPS** | **Cloudflare (Free / Pro)** | Caddy Auto-TLS | Cloudflare Free (`$0`) provides DNS, DDoS protection, and proxy; Caddy handles origin TLS. |
| **Transactional Email** | **Resend** | **AWS SES** | Resend Free (`$0` up to 3,000 emails/mo, 100/day) or Pro (`$20–$35/mo`). |
| **Monitoring & Error Tracking** | **Sentry** | Grafana Cloud | Sentry Developer (`$0`, 5k errors/mo) or Team (`$26–$29/mo`, 50k errors/mo). |

---

## 2. Four-Tier Cost Estimates

### Tier 1: Initial Staging Setup
- **Compute:** DigitalOcean Droplet `BLR1` (2 vCPU / 2 GB RAM / 50 GB SSD) — `$12/mo` (₹1,020)
- **Database:** DigitalOcean Managed PG 16 Basic (1 vCPU / 1 GB RAM / 10 GB) — `$15/mo` (₹1,275)
- **Storage & Backups:** 20 GB Block Volume (`$2/mo`) + Cloudflare R2 (`~$1/mo`) — `$3/mo` (₹255)
- **Auth / Email / Monitoring / DNS:** Supabase Auth Free (`$0`), Resend Free (`$0`), Sentry Developer (`$0`), Cloudflare Free (`$0`)
- **One-Time Charges:** Domain registration (`~₹1,000/yr`)
- **Monthly Total:** **~$30/mo (~₹2,550 + 18% GST ≈ ₹3,009/mo)**
- **Limits & Trade-offs:** Single-node compute; 10 GB DB; suitable for UAT, QA, and DR drills only.

### Tier 2: Minimum Viable Production Setup (Recommended Launch)
- **Compute:** DigitalOcean Droplet `BLR1` (2 vCPU / 4 GB RAM / 80 GB NVMe) — `$24/mo` (₹2,040)
- **Database:** DigitalOcean Managed PG 16 (1 vCPU / 1 GB RAM / 10 GB, daily backups + PITR) — `$15/mo` (₹1,275)
- **Storage & Backups:** 50 GB Block Volume (`$5/mo`) + Cloudflare R2 encrypted off-host backups (`~$2/mo`) — `$7/mo` (₹595)
- **Auth / Email / Monitoring / DNS:** Supabase Auth Pro (`$25/mo` SLA) or Free (`$0`), Resend Free/Pro (`$0–$20/mo`), Sentry Team (`$26/mo`), Cloudflare Free (`$0`)
- **Monthly Total:** **~$72–$97/mo (~₹6,120–₹8,245 + 18% GST ≈ ₹7,220–₹9,730/mo)**
- **Limits & Trade-offs:** Single app host (brief restart during deploys); RPO `<= 15 min` via Managed PG PITR; handles ~1,000–3,000 orders/day.

### Tier 3: Growing-Business Infrastructure
- **Compute:** 2× DigitalOcean Droplets `BLR1` (4 vCPU / 8 GB RAM each: Web+API node + dedicated Worker/Staging node) — `$96/mo` (₹8,160)
- **Database:** DigitalOcean Managed PG 16 (2 vCPU / 4 GB RAM / 50 GB, standby/PITR) — `$60/mo` (₹5,100)
- **Storage & Backups:** 100 GB Block Volume (`$10/mo`) + Cloudflare R2 (`$5/mo`) — `$15/mo` (₹1,275)
- **Auth / Email / Monitoring / Load Balancer:** Supabase Pro (`$25/mo`), Resend Pro (`$20/mo`), Sentry Team (`$26/mo`), DO Load Balancer (`$12/mo`) — `$83/mo` (₹7,055)
- **Monthly Total:** **~$254/mo (~₹21,590 + 18% GST ≈ ₹25,475/mo)**
- **Limits & Trade-offs:** Zero-downtime rolling deploys, dedicated worker isolation, handles ~10,000+ orders/day.

### Tier 4: Enterprise-Scale Infrastructure
- **Compute:** Managed Kubernetes / Multi-AZ ECS or 3+ HA nodes (Web, API, Worker pools auto-scaled) — `$250–$500/mo`
- **Database:** HA Managed PostgreSQL Primary + Read Replica + PITR (4+ vCPU / 16 GB RAM) — `$240–$400/mo`
- **Storage, Auth, Email, Observability:** S3/R2 multi-region (`$20/mo`), Supabase Pro/Enterprise (`$25–$599/mo`), Resend Scale (`$90/mo`), Sentry Business (`$80/mo`)
- **Monthly Total:** **~$705–$1,689+/mo (~₹60,000–₹1,43,500+/mo + GST)**
- **Limits & Trade-offs:** High availability, read-replica analytics isolation, higher DevOps complexity.
