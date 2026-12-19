# SidOmni — Backup & Disaster Recovery Guide

**Last Updated:** 2026-12-19  
**Phase:** 10.5.3 *(Local logical drill verified; staging physical PITR & volume restore drills remain Externally gated until staging infrastructure is provisioned)*
**Authoritative References:** [ARCHITECTURE.md](./ARCHITECTURE.md), [SECURITY.md](./SECURITY.md)

---

## 1. Recovery Objectives & Hosting Plan Requirements

| Environment | RPO (Recovery Point Objective) | RTO (Recovery Time Objective) | Mechanism |
|---|---|---|---|
| **Staging** | **≤ 24 hours** | **≤ 4 hours** | Daily automated DB snapshot + daily volume snapshot |
| **Production** | **≤ 15 minutes** | **≤ 2 hours** | Continuous PostgreSQL WAL archiving (PITR) + daily encrypted `PRIVATE_STORAGE_DIR` volume snapshots |

- **No Zero-Data-Loss Guarantee:** SidOmni v1.0 does not claim zero-data-loss (`RPO = 0`). Uncommitted in-flight requests or transactions within the PITR WAL window (up to 15 minutes) may require replay from marketplace APIs/webhooks after restoration.
- **Hosting-Plan Limitation (Supabase):** The current development project runs on the **Supabase Free tier**, which provides **daily automated snapshots only (RPO = 24 hours)** and does **not** include PITR. **Production go-live with RPO ≤ 15 minutes requires upgrading to Supabase Pro + PITR add-on** (or equivalent managed PostgreSQL with continuous WAL archiving).

---

## 2. Backup Frequency, Retention & Encryption

- **PostgreSQL:**
  - Automated **daily full encrypted snapshots** (retained 30 days) + **continuous WAL/PITR** (retained 7–14 days on Pro+PITR) + monthly archival snapshots (retained 12 months per business/audit policy).
  - Encrypted at rest with provider/KMS-managed keys.
- **Private File Storage (`PRIVATE_STORAGE_DIR`):**
  - **v1.0 Implementation Note:** `apps/api` (`CatalogueService` and `ImportsService`) stores uploaded product images (`product-images/<orgId>/<imageId>.<ext>`) and 15-minute temporary exports (`exports/<orgId>/<jobId>.<ext>`) on the filesystem path configured by `PRIVATE_STORAGE_DIR` (default `.storage`). An S3/GCS/Supabase Storage SDK adapter is **not** implemented in v1.0.
  - Mount `PRIVATE_STORAGE_DIR` on a persistent block volume (never ephemeral container storage) with **daily encrypted volume snapshots** (retained 30 days) or off-host encrypted `rsync`/object-store sync, **independent** of PostgreSQL backups.
- **Encryption Keys (`CREDENTIALS_ENCRYPTION_KEY_*`):** Stored and backed up in a managed secret store/vault **completely separate** from database backups and **never** stored in GitHub or the repository.

---

## 3. Domain-Specific Recovery Procedures

1. **Catalogue & Configuration (`products`, `product_variants`, `bundle_components`, `locations`, `organizations`, `org_memberships`):**
   - Restored directly from PostgreSQL snapshot/PITR; verify `user_location_access` and `organizations` settings before re-enabling API traffic.
2. **Stock & Inventory Ledger (`inventory_balances`, `inventory_movements`):**
   - `inventory_movements` is strictly append-only (`REVOKE UPDATE, DELETE FROM sidomni_app`). After PITR/snapshot restore, run `GET /api/v1/inventory/reconcile` (or `pnpm db:rls:verify`) to confirm `inventory_balances` matches `SUM(inventory_movements.quantity_delta)`.
3. **Orders, Shipments, Returns & Invoices (`orders`, `order_items`, `shipments`, `order_returns`, `invoices`, `invoice_sequences`):**
   - Restored atomically in the same PostgreSQL PITR point-in-time so `invoice_sequences` and `oms_idempotency_keys` remain consistent with issued GST tax invoices and credit notes.
4. **Financial Records (`marketplace_settlements`, `marketplace_settlement_lines`, `supplier_invoices`, `supplier_payments`, `pos_sessions`, `pos_payments`):**
   - Restored in the same PostgreSQL PITR point-in-time; verify settlement `file_hash` and `accepted_variance_paise` integrity.
5. **Marketplace Credentials (`channel_accounts`):**
   - Ciphertext, IV, auth tag, and `credential_key_version` are stored in `channel_accounts.encrypted_credentials_json`. Restore `CREDENTIALS_ENCRYPTION_KEY_<version>` from the separate secret vault into the runtime environment so AES-256-GCM decryption succeeds without re-authorizing sellers.

---

## 4. Independent Database & File Storage Restoration Drill

1. **Database Restoration (Independent of File Storage):**
   - Provision isolated staging PostgreSQL instance using `sidomni_migrator` / `sidomni_maintenance`.
   - Restore latest snapshot + WAL target timestamp via managed PITR / `pg_restore`.
   - Verify schema integrity, `FORCE ROW LEVEL SECURITY` active on all tenant tables (`pnpm db:rls:verify`), `inventory_movements` ledger balance parity, and `audit_logs` row continuity.
2. **Private File Storage Restoration (Independent of Database):**
   - Restore `PRIVATE_STORAGE_DIR/product-images` from the latest encrypted volume snapshot / off-host backup into a clean directory (`exports/` are ephemeral 15-minute files and do not require restoration).
   - Verify file permissions (readable/writable only by the `apps/api` runtime user) and confirm `product_images.storage_key` rows in PostgreSQL resolve to files on disk.
3. Record restoration test outcome in `audit_logs` and the production release checklist.

### Measured Logical Backup & Restoration Drill (2026-12-16)
- **Script:** `scripts/verify-backup-restore-drill.mjs`
- **Scope:** 10 tables covering `organizations`, `locations`, `products`, `product_variants`, `inventory_balances`, `inventory_movements`, `customers`, `orders`, `channel_accounts` (encrypted credentials), and `marketplace_settlements`.
- **Measured Backup Export Time:** `24.53 ms` (SHA-256 checksum `2aa1a33d42351846da97b61feab82d6750cd04b91cd9b14ed5b763cffe6a1d7d`)
- **Measured Isolated Restore Time:** `107.98 ms` (session-isolated temp tables)
- **Integrity Checks:** 10/10 table row counts matched, restored SHA-256 checksum matched, 9/9 tenant tables verified with `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`.
- **Note:** `pg_dump`/`pg_restore` CLI binaries are not installed on the local Windows workstation; physical PITR restoration must be drilled on the managed Supabase Pro project prior to production cutover.
