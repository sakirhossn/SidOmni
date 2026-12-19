# SidOmni — Self-Hosted PostgreSQL 16 Backup & Recovery Guide

**Last Updated:** 2026-12-19  
**Target Stack:** [infrastructure/docker-compose.oracle.yml](../infrastructure/docker-compose.oracle.yml) (`postgres:16-alpine`)

---

## 1. Security & Isolation Design
- **No Public Port:** `postgres` in `docker-compose.oracle.yml` exposes **zero host ports** and is reachable only on `sidomni_internal`.
- **Least-Privilege Roles:** `init-roles.sql` creates `sidomni_migrator` (migrations only), `sidomni_app` (`NOBYPASSRLS`, runtime for `api` & `worker`), and `sidomni_maintenance` (read-only backups). All tenant tables enforce `FORCE ROW LEVEL SECURITY`.

---

## 2. Automated Encrypted Off-Server Backups (Cron + `age`/OpenSSL + `rclone` to Cloudflare R2)

Schedule a daily cron job (e.g., `02:00 IST` / `20:30 UTC`) on the Oracle VM to dump PostgreSQL + archive `PRIVATE_STORAGE_DIR` (`sidomni_storage`), encrypt locally with a vault-backed passphrase/key, and upload to Cloudflare R2:

```bash
#!/usr/bin/env bash
set -euo pipefail
TS=$(date -u +%Y%m%dT%H%M%SZ)
BACKUP_DIR="/tmp/sidomni-backup-$TS"
mkdir -p "$BACKUP_DIR"

# 1. Custom-format logical PostgreSQL dump (all schemas including public & pgboss)
docker exec sidomni-postgres pg_dump -U postgres -Fc -d sidomni > "$BACKUP_DIR/sidomni-$TS.dump"

# 2. Private product-image storage archive
docker run --rm -v sidomni_storage:/src:ro -v "$BACKUP_DIR:/dst" alpine:3.20 \
  tar -czf "/dst/storage-$TS.tar.gz" -C /src .

# 3. Encrypt & upload to Cloudflare R2 (requires PASSPHRASE_FILE & configured rclone remote 'r2')
tar -czf - -C "$BACKUP_DIR" . | openssl enc -aes-256-cbc -pbkdf2 -salt -pass file:/root/.sidomni-backup-key \
  > "/tmp/sidomni-backup-$TS.tar.gz.enc"
rclone copyto "/tmp/sidomni-backup-$TS.tar.gz.enc" "r2:sidomni-backups/oracle/sidomni-backup-$TS.tar.gz.enc"

rm -rf "$BACKUP_DIR" "/tmp/sidomni-backup-$TS.tar.gz.enc"
```

---

## 3. Point-in-Time Recovery (WAL Archiving) Design
- For `RPO <= 15 min` on self-hosted PostgreSQL, enable `archive_mode = on`, `wal_level = replica`, and `archive_command` (via `pgBackRest` or `wal-g` pushing encrypted WAL segments to Cloudflare R2).
- On a single Always Free VM without WAL archiving, daily `pg_dump` provides **`RPO <= 24 hours`**.

---

## 4. Restoration Procedure (Database + Private Images)
1. Stop `api`, `worker`, and `web` (`docker compose -f infrastructure/docker-compose.oracle.yml stop api worker web`).
2. Decrypt backup from R2 (`openssl enc -d -aes-256-cbc -pbkdf2 ...`) and extract `sidomni-*.dump` and `storage-*.tar.gz`.
3. Restore PostgreSQL into a clean DB (`pg_restore --clean --if-exists --no-owner -U postgres -d sidomni sidomni-*.dump`), verify `init-roles.sql` grants, and restore `sidomni_storage` volume.
4. Start services and run verification:
   - `docker compose -f infrastructure/docker-compose.oracle.yml exec api pnpm db:rls:verify`
   - Verify `GET /api/v1/inventory/reconcile` and `GET /api/v1/catalogue/images/:id`.
