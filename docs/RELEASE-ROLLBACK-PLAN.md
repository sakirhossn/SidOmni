# SidOmni — Release Rollback Plan

**Last Updated:** 2026-12-19  
**Reference:** [PRODUCTION-CUTOVER-RUNBOOK.md](./PRODUCTION-CUTOVER-RUNBOOK.md), [BACKUP-RECOVERY.md](./BACKUP-RECOVERY.md)

---

## 1. Trigger Conditions
- Sustained 5xx error rate > 1% on `/api/v1/*` or `/login` failure.
- Confirmed authentication, authorization, tenant-isolation, or financial/inventory integrity regression.
- Worker crash loop or unrecoverable queue blockage.

## 2. Application Rollback (Zero-Data-Loss)
1. **Freeze Traffic / Maintenance Mode:** Return `503` at reverse proxy if data integrity is at risk; otherwise perform rolling container rollback.
2. **Revert Container Tags:** Point `web`, `api`, and `worker` Docker Compose / orchestrator tags back to the last known-good immutable SHA/tag and restart services.
3. **Verify Health:** Confirm `/api/v1/health/ready`, `/login`, and `worker_heartbeats` recover cleanly.

## 3. Database & Storage Rollback Policy
- **Never run destructive `DROP` or down-migrations** on a live production database.
- All v1.0.0 schema migrations are forward-only and additive; application rollback is backward-compatible within the same major schema series.
- If severe data corruption occurs, restore PostgreSQL via **PITR** to the pre-incident timestamp (`RPO <= 15 min`) and restore `PRIVATE_STORAGE_DIR` from the matching snapshot, then run `pnpm db:rls:verify` and `GET /api/v1/inventory/reconcile`.
