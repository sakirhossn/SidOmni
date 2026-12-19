# SidOmni — Final Itemized Infrastructure Cost Estimate (Phase 11.2)

**Pricing Verification Date:** 2026-12-19 *(Verified against official DigitalOcean, Supabase, Cloudflare, Resend, and Sentry pricing)*  
**FX Reference:** `1 USD ≈ ₹85` (Indian billing subject to `18% GST`)  
**Approval Gate:** Do **not** purchase or provision any paid service without explicit owner approval.

---

## 1. Verified DigitalOcean Basic Droplet SKUs (`BLR1` Bangalore)

| Monthly Cap | Hourly | vCPU | RAM | SSD | Outbound Transfer | Notes |
|---:|---:|---:|---:|---:|---:|---|
| `$12.00` | `$0.01786` | 1 vCPU | 2 GB | 50 GiB | 2,000 GiB (2 TB) | Insufficient CPU/RAM headroom for full stack |
| `$18.00` | `$0.02679` | 2 vCPU | 2 GB | 60 GiB | 3,000 GiB (3 TB) | Tight RAM for Next.js + NestJS + Worker + Caddy |
| **`$24.00`** | **`$0.03571`** | **2 vCPU** | **4 GB** | **80 GiB** | **4,000 GiB (4 TB)** | **Recommended for Staging & MVP Production** |

---

## 2. Itemized Quotation: Recommended Staging vs. MVP Production

| Line Item | Provider & Exact Plan | Staging (Monthly) | MVP Production (Monthly) | Initial / One-Time | Notes & Limits |
|---|---|---:|---:|---:|---|
| **Compute (`web`, `api`, `worker`, `caddy`)** | **DigitalOcean Basic Droplet (`BLR1`)**: `2 vCPU / 4 GB RAM / 80 GB SSD` | **`$24.00`** (₹2,040) | `$24.00` (₹2,040) | `$0` | 4 TB pooled outbound transfer; internal VPC to Managed PG is free. |
| **Managed PostgreSQL + 7-Day PITR** | **DigitalOcean Managed PG 16 (`BLR1`)**: Basic `1 vCPU / 1 GB RAM / 10 GB SSD` | **`$15.00`** (₹1,275) | `$15.00` (₹1,275) | `$0` | **Automated daily backups + 7-day PITR included at `$0` extra.** Recovery forks a temporary cluster billed hourly while active. |
| **Persistent Private Storage (`PRIVATE_STORAGE_DIR`)** | **DigitalOcean Block Storage (`BLR1`)** (`$0.10/GB-mo`)<br>Staging: `20 GB` · Prod: `50 GB` | **`$2.00`** (₹170) | `$5.00` (₹425) | `$0` | Encrypted block volume mounted at `/var/lib/sidomni/storage`. |
| **Off-Host Encrypted Backups** | **Cloudflare R2** (`$0.0185/GB-mo`, `$0` egress) | **`~$0.50`** (₹43) | `~$1.50` (₹128) | `$0` | Encrypted `pg_dump` + storage snapshots. |
| **Authentication & TOTP MFA** | **Supabase Auth** (`Free`: `<=50k MAU`; `Pro`: `$25/mo` SLA) | **`$0.00`** (₹0) | `$0.00–$25.00` (₹0–₹2,125) | `$0` | Separate Staging & Prod projects (`ES256` JWKS + TOTP). |
| **DNS, TLS & WAF** | **Cloudflare Free** + **Caddy Auto-TLS** | **`$0.00`** (₹0) | `$0.00` (₹0) | `$0` | HTTPS renewal & DDoS protection. |
| **Transactional Email** | **Resend** (`Free`: 3,000/mo, 100/day; `Pro`: `$20/mo`) | **`$0.00`** (₹0) | `$0.00–$20.00` (₹0–₹1,700) | `$0` | Invites & password resets. |
| **Monitoring & Error Tracking** | **Sentry** (`Developer`: `$0`, 5k errors/mo; `Team`: `$26/mo` annual) | **`$0.00`** (₹0) | `$0.00–$26.00` (₹0–₹2,210) | `$0` | Error & latency monitoring. |
| **Domain Name** | `.in` / `.com` Registrar | — | `~$1.00` (₹85/mo equiv.) | `~₹1,000/yr` | Upfront annual domain registration. |
| **Subtotal (Before Tax)** | | **`$41.50`** (~₹3,528) | `$46.50–$116.50` (~₹3,953–₹9,903) | `~₹1,000` | |
| **Estimated 18% GST** | | `~₹635` | `~₹712–₹1,783` | `~₹180` | Applicable Indian GST. |
| **Total Estimated Monthly** | | **`~₹4,162 / mo`** | **`~₹4,665–₹11,686 / mo`** | **`~₹1,180` one-time** | **Combined Staging + MVP Prod (Free Auth/Email/Sentry): `~₹8,827/mo` incl. GST** *(up to `~₹15,848/mo` with Prod SLAs)* |
