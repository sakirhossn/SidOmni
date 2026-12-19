# SidOmni — Staging & Production Cloud Architecture

**Last Updated:** 2026-12-19  
**Reference:** [ARCHITECTURE.md](./ARCHITECTURE.md), [INFRASTRUCTURE-COST-ESTIMATE.md](./INFRASTRUCTURE-COST-ESTIMATE.md)

---

```mermaid
flowchart TB
    Users["Operators & Store Cashiers\n(HTTPS)"] --> CF["Cloudflare DNS + TLS + WAF"]
    CF --> Proxy["Reverse Proxy (Caddy / Managed LB)\nHTTPS Termination & Security Headers"]
    Proxy --> Web["apps/web (Next.js :3000)"]
    Web -->|/api/v1/* Same-Origin BFF| Api["apps/api (NestJS :3001)\nRBAC, TOTP MFA, CSRF, AES-256-GCM"]
    Api --> Auth["Supabase Auth (Mumbai ap-south-1)\nES256 JWKS + TOTP MFA"]
    Api --> PG["Managed PostgreSQL 16+\n(FORCE RLS + PITR + pg-boss)"]
    Worker["apps/worker (pg-boss)\nAlways-On Container"] --> PG
    Api --> Storage["Encrypted Persistent Volume / R2\n(PRIVATE_STORAGE_DIR)"]
    Worker --> Storage
    Worker -->|SSRF-Guarded HTTPS| Channels["Amazon SP-API · Flipkart · Shopify"]
```

## Key Architectural Rules
1. **Always-On Worker:** `apps/worker` uses `pg-boss` polling and scheduled sweeps; it must run as a persistent container with restart-always policy, never as a serverless function.
2. **Database Roles:** `sidomni_migrator` runs migrations only; `sidomni_app` (`NOBYPASSRLS`) is used by `apps/api` and `apps/worker`.
3. **Private Storage:** `PRIVATE_STORAGE_DIR` is mounted on an encrypted persistent block volume with automated off-host encrypted backups (Cloudflare R2 / S3).
4. **Observability:** Sentry (errors/traces) + structured JSON logs (`correlationId`, redacted secrets) + external uptime monitor polling `/api/v1/health/live` and `/api/v1/health/ready`.
