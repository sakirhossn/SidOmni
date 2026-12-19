# SidOmni — Final Itemized Infrastructure Cost Estimate (Phase 11.1)

**Pricing Verification Date:** 2026-12-19 *(Verified against official DigitalOcean, Supabase, Cloudflare, Resend, and Sentry pricing)*  
**FX Reference:** `1 USD ≈ ₹85` (Indian billing subject to `18% GST`)  
**Approval Gate:** Do **not** purchase any service without explicit owner approval.

---

## 1. Itemized Quotation: Recommended Tier 1 (Staging) + Tier 2 (MVP Production)

| Line Item | Provider & Exact Plan | Staging (Monthly) | MVP Production (Monthly) | Initial / One-Time | Notes & Limits |
|---|---|---:|---:|---:|---|
| **Compute (`web`, `api`, `worker`, `caddy`)** | **DigitalOcean Droplet (`BLR1` Bangalore)**<br>Staging: Basic `2 vCPU / 2 GB RAM / 50 GB SSD`<br>Prod: Basic `2 vCPU / 4 GB RAM / 80 GB NVMe` | `$12.00` (₹1,020) | `$24.00` (₹2,040) | `$0` | 2–4 TB pooled outbound transfer; internal VPC to Managed PG is free. *(Build images in CI or locally if using 2 GB Staging Droplet.)* |
| **Managed PostgreSQL + PITR** | **DigitalOcean Managed PG 16 (`BLR1`)**<br>Basic Single-Node `1 vCPU / 1 GB RAM / 10 GB SSD` | `$15.00` (₹1,275) | `$15.00` (₹1,275) | `$0` | **Includes automated daily backups + 7-day PITR at `$0` extra.** Recovery forks a new cluster billed hourly while active. |
| **Persistent Private Storage (`PRIVATE_STORAGE_DIR`)** | **DigitalOcean Block Storage (`BLR1`)**<br>Staging: `20 GB` · Prod: `50 GB` (`$0.10/GB-mo`) | `$2.00` (₹170) | `$5.00` (₹425) | `$0` | Encrypted block volume mounted at `/var/lib/sidomni/storage`; supports instant snapshots. |
| **Off-Host Encrypted Backups** | **Cloudflare R2** (`$0.0185/GB-mo`, `$0` egress) | `~$0.50` (₹43) | `~$1.50` (₹128) | `$0` | Encrypted `pg_dump` + storage archive snapshots; zero egress fees. |
| **Authentication & TOTP MFA** | **Supabase Auth**<br>Staging: Free (`<=50k MAU`)<br>Prod: Free (`$0`) or Pro (`$25/mo` SLA) | `$0.00` (₹0) | `$0.00–$25.00` (₹0–₹2,125) | `$0` | Separate Supabase projects for Staging & Prod (`ES256` JWKS + TOTP). |
| **DNS, TLS & WAF** | **Cloudflare Free** + **Caddy Auto-TLS** | `$0.00` (₹0) | `$0.00` (₹0) | `$0` | Origin TLS + HSTS + DDoS proxy. |
| **Transactional Email** | **Resend** (`Free`: 3,000/mo, 100/day; `Pro`: `$20/mo`) | `$0.00` (₹0) | `$0.00–$20.00` (₹0–₹1,700) | `$0` | Used for password reset / invites when volume grows. |
| **Monitoring & Error Tracking** | **Sentry** (`Developer`: `$0`, 5k errors/mo; `Team`: `$26/mo` annual) | `$0.00` (₹0) | `$0.00–$26.00` (₹0–₹2,210) | `$0` | Developer Free for staging; Team optional for Prod SLA. |
| **Domain Name** | `.in` / `.com` Registrar | — | `~$1.00` (₹85/mo equiv.) | `~₹1,000/yr` | Annual registration paid upfront. |
| **Subtotal (Before Tax)** | | **`$29.50` (~₹2,508)** | **`$46.50–$116.50` (~₹3,953–₹9,903)** | **`~₹1,000`** | |
| **Estimated 18% GST** | | `~₹451` | `~₹712–₹1,783` | `~₹180` | Applicable on cloud/domain billing in India. |
| **Total Estimated Monthly** | | **`~₹2,959 / mo`** | **`~₹4,665–₹11,686 / mo`** | **`~₹1,180` one-time** | **Combined Staging + MVP Prod: `~₹7,624–₹14,645 / mo`** *(or `~₹7,624/mo` starting with Free Auth/Email/Sentry)* |

---

## 2. Lowest-Cost Compliant Configuration Summary
- **Staging Only (Pre-Cutover):** **`~$29.50/mo` (`~₹2,959/mo` incl. 18% GST)** using DigitalOcean `BLR1` (2 GB Droplet + 1 GB Managed PG w/ 7-day PITR + 20 GB Volume) + Cloudflare R2 + Free Supabase/Resend/Sentry.
- **MVP Production Launch:** **`~$46.50/mo` (`~₹4,665/mo` incl. 18% GST)** with Free Supabase/Resend/Sentry, scaling to **`~$97–$116.50/mo`** as Pro Auth/Email/Team Sentry SLAs are enabled.
