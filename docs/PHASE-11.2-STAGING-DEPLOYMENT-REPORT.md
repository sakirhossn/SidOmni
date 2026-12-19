# SidOmni — Phase 11.2 Staging Deployment & Infrastructure Readiness Report

**Date:** 2026-12-19  
**Code Baseline:** `b3223a5e502f24c9499498ae90c56bde3e57eb28`  
**Phase 11.1 Baseline:** `d0cbf6983d11c966dc186f2ba8ee48bc58fa66c9` (GitHub Actions `50488283457`: **8/8** jobs `success`)  
**Current Status:** **STOPPED AT OWNER APPROVAL GATE** *(Infrastructure provisioning, staging deployment, staging load/DR tests, and `v1.0.0` cutover are `EXTERNALLY_GATED` pending explicit owner approval of the `$41.50/mo` staging quotation)*

---

## 1. Infrastructure Specification Correction

Corrected DigitalOcean Basic Droplet SKUs (verified `2026-12-19`):
- **`$12/mo`:** 1 vCPU, 2 GB RAM, 50 GB SSD, 2 TB transfer
- **`$18/mo`:** 2 vCPU, 2 GB RAM, 60 GB SSD, 3 TB transfer
- **`$24/mo`:** 2 vCPU, 4 GB RAM, 80 GB SSD, 4 TB transfer

**Recommended SidOmni Staging Configuration (`BLR1` Bangalore):**
- `2 vCPU / 4 GB RAM` Droplet (`$24.00/mo`) + Managed PG 16 Basic `1 vCPU / 1 GB RAM / 10 GB` with 7-day PITR (`$15.00/mo`) + `20 GB` Block Storage (`$2.00/mo`) + Cloudflare R2 (`~$0.50/mo`) + Free Supabase Staging Auth / Cloudflare DNS / Resend / Sentry = **`$41.50/mo` (`~₹4,162/mo` incl. 18% GST at `₹85/USD`)**.

---

## 2. Security & Previous Secret-Scan Failure Review

- **Run `50484141627` (`d8a2128`):** `Secret Scan (Gitleaks)` failed due to documentation placeholder strings in `docs/DEPLOYMENT.md` (`DOADMIN_PASSWORD`, `STRONG_APP_PASSWORD`, `STRONG_MIGRATOR_PASSWORD`).
- **Audit Conclusion:** **Zero real secrets, tokens, or credentials entered Git history.** Commit `d0cbf69` replaced those placeholders with `<DOADMIN_PASSWORD>`, `<APP_PASSWORD>`, and `<MIGRATOR_PASSWORD>`, and `Secret Scan (Gitleaks)` in run `50488283457` passed cleanly. No Git history rewrite is required.

---

## 3. Managed PostgreSQL & Deployment Config Hardening

- **`infrastructure/postgres/init-roles.sql`:** Added `insufficient_privilege` exception handling around `BYPASSRLS` for `sidomni_migrator` so initialization succeeds cleanly under DigitalOcean Managed PG's `doadmin` role (non-superuser with `CREATEROLE`), while `sidomni_app` remains strictly `NOBYPASSRLS` and all tenant tables enforce `FORCE ROW LEVEL SECURITY`.
- **`infrastructure/docker-compose.prod.yml`:** Added container memory limits (`caddy: 256m`, `api: 1536m`, `worker: 768m`, `web: 1024m` — total `3.5 GB` fitting inside the `4 GB` Droplet), `stop_grace_period` for graceful shutdown, and `${SIDOMNI_IMAGE:-sidomni-app:latest}` support for CI-built images.

---

## 4. Activity Classification

| Activity | Classification | Notes |
|---|---|---|
| Droplet SKU & pricing verification | **Completed** | Verified `2026-12-19` |
| Gitleaks history audit & placeholder cleanup | **Completed** | `50488283457` `8/8` passed |
| Managed PG role & Docker resource hardening | **Completed** | `init-roles.sql` & `docker-compose.prod.yml` |
| Live DO `BLR1` / Supabase / R2 provisioning | **EXTERNALLY_GATED** | Awaiting explicit owner billing approval |
| Staging deployment, auth/UAT & load tests | **EXTERNALLY_GATED** | Blocked on staging provisioning |
| Staging physical PITR & R2 restore drills | **EXTERNALLY_GATED** | Blocked on staging provisioning |
