# SidOmni — Staging Performance & Load Verification Report (Phase 11.2)

**Last Updated:** 2026-12-19  
**Status:** **EXTERNALLY_GATED** *(Awaiting Owner Approval to Provision Staging Infrastructure)*

---

## 1. Planned Staging Load & Resource Verification Scope
Once the DigitalOcean `BLR1` staging environment (`2 vCPU / 4 GB RAM` Droplet + `1 vCPU / 1 GB RAM` Managed PG 16) is provisioned, execute representative business-volume load tests (`scripts/perf-benchmark.mjs`) and record:
- API p50 / p95 / p99 response times across `/orders`, `/pos/checkout`, `/inventory/balances`, and `/finance/overview`.
- Droplet CPU, memory (vs `3.5 GB` container limit sum), and disk utilization.
- Managed PG connection count (vs `25` max connections on Basic 1 GB plan) and `pg-boss` worker job latency.
- Error rates (`5xx = 0%`) and `PRIVATE_STORAGE_DIR` disk growth.

> **Production Sizing Rule:** Final production Droplet and Managed PG tiers will be recommended from these measured staging metrics rather than assumptions.
