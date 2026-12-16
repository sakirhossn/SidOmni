# SidOmni — Database Schema & Entity-Relationship Design

**Database:** PostgreSQL 16+  
**ORM:** Prisma (`packages/database`) + reviewed SQL migrations for RLS, roles, and constraints  
**Multi-Tenancy:** `organization_id` on all tenant-scoped tables + `FORCE ROW LEVEL SECURITY`  
**Time & Currency Defaults (Subject to Business-Owner Approval):**
- Database timestamps: **UTC** (`TIMESTAMPTZ`); Business timezone: `Asia/Kolkata`; Financial year: **April–March**.
- Currency: **INR**; stored monetary amounts in `BIGINT` paise (1 INR = 100 paise); intermediate tax/cost calculations use exact decimal arithmetic (`DECIMAL(18,6)`) with explicit `ROUND_HALF_UP` to nearest paise.
- Inventory valuation: **Weighted Average Cost** (`avg_cost_paise` updated on goods receipt/costed adjustment).

---

## 1. Core Entity-Relationship Diagram

```mermaid
erDiagram
    organizations ||--o{ org_gstins : has
    org_gstins ||--o{ invoice_sequences : tracks
    organizations ||--o{ org_memberships : has
    users ||--o{ org_memberships : belongs_to
    organizations ||--o{ locations : owns
    locations ||--o{ warehouse_bins : contains

    organizations ||--o{ products : owns
    products ||--o{ product_variants : has
    product_variants ||--o{ bundle_components : "kit_or_component"
    product_variants ||--o{ inventory_balances : stocked_at
    locations ||--o{ inventory_balances : holds
    product_variants ||--o{ inventory_movements : ledger_entries
    locations ||--o{ inventory_movements : location_entries

    organizations ||--o{ sales_channels : configures
    sales_channels ||--o{ channel_listings : maps
    product_variants ||--o{ channel_listings : listed_as

    sales_channels ||--o{ orders : receives
    customers ||--o{ orders : places
    orders ||--o{ order_items : contains
    product_variants ||--o{ order_items : fulfills
    orders ||--o{ shipments : ships_via
    orders ||--o{ returns : has
    orders ||--o{ invoices : billed_as

    organizations ||--o{ suppliers : manages
    suppliers ||--o{ purchase_orders : receives
    purchase_orders ||--o{ purchase_order_items : contains
    purchase_orders ||--o{ goods_receipts : received_by

    locations ||--o{ pos_sessions : runs
    pos_sessions ||--o{ orders : records

    sales_channels ||--o{ sync_jobs : queues
    sales_channels ||--o{ webhook_events : ingests
    organizations ||--o{ audit_logs : records
```

---

## 2. Database Roles & Fail-Closed Tenant Isolation

1. **Roles:**
   - `sidomni_migrator`: Schema owner; used **only** by migration scripts.
   - `sidomni_app`: Runtime role for `apps/api` and `apps/worker`; **non-owner, `NOBYPASSRLS`**, no DDL, `REVOKE UPDATE, DELETE` on `inventory_movements` and `audit_logs`.
   - `sidomni_maintenance`: Restricted backup/read-only diagnostics role.
2. **RLS & Connection Pooling:**
   - Every tenant-owned table has `ENABLE ROW LEVEL SECURITY` **and** `FORCE ROW LEVEL SECURITY`.
   - Policy: `USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)`. Missing or empty `app.current_org_id` fails closed.
   - Every API request and worker job runs DB queries inside an explicit transaction executing `SET LOCAL app.current_org_id = '<org_uuid>'`, preventing tenant leakage across pooled connections.
3. **Tenant-Aware Foreign Keys & Uniqueness:**
   - Composite unique keys `(organization_id, id)` on parent tables and composite foreign keys `(organization_id, <parent_id>)` on child tables guarantee cross-tenant links are impossible even at the schema level.

---

## 3. Domain Table Highlights & Integrity Rules

- **PIM & Channel Mapping:** `products`, `product_variants` (`master_sku` unique per org, `barcode` unique per org, `avg_cost_paise`, `reorder_level`, `safety_stock`), `bundle_components`, `channel_listings` (unique `(organization_id, channel_id, external_sku)`).
- **Inventory & Append-Only Ledger:**
  - `inventory_balances`: `physical_qty >= 0`, `reserved_qty >= 0`, `damaged_qty >= 0`, `in_transit_qty >= 0`, `CHECK (physical_qty - reserved_qty - damaged_qty >= 0)` (negative inventory blocked by default).
  - `inventory_movements` (**Append-Only**): `RESERVE`, `RELEASE`, `DISPATCH`, `RETURN_RESTOCK`, `RETURN_DAMAGED`, `PURCHASE_RECEIPT`, `TRANSFER_OUT`, `TRANSFER_IN`, `ADJUSTMENT`, `COUNT_RECONCILIATION`, `REVERSAL`. Unique `(organization_id, idempotency_key)`. Historical rows are never updated or deleted; corrections use explicit `REVERSAL` + new entry.
  - **Reservation Expiration:** `orders` / `stock_reservations` track `reservation_expires_at` for unpaid/draft/pending-validation orders so `apps/worker` releases stale holds automatically.
- **OMS, Partial Shipments & Returns:**
  - `orders`: Unique `(organization_id, channel_id, external_order_id)` prevents duplicate ingestion.
  - `order_items`: Tracks `qty` vs `shipped_qty` and `returned_qty` for partial shipments and partial returns.
- **Finance, GST & Invoice Numbering:**
  - `invoice_sequences`: `(organization_id, gstin_id, financial_year, prefix, next_number)` locked via `SELECT ... FOR UPDATE` during invoice issuance for concurrency-safe numbering.
  - `invoices`, `credit_notes`, `marketplace_settlements`, `settlement_lines`, `expenses` — immutable once finalized; adjustments via `credit_notes` or reversing entries.
- **POS:** `pos_sessions` (online-first), `payment_records` (`CASH`, `UPI`, `CARD_REF` — never raw PAN/CVV).
- **Phase 03 Unified OMS (`0007_phase03_oms`):**
  - Added 13 tenant-owned tables (`customers`, `customer_addresses`, `sales_channel_sources`, `orders`, `order_items`, `order_reservations`, `shipments`, `shipment_items`, `order_returns`, `order_return_items`, `invoice_sequences`, `invoices`, `order_events`) with `ENABLE + FORCE ROW LEVEL SECURITY`, composite `(organization_id, <fk>)` constraints, and quantity/amount `CHECK` constraints.
  - Added partial unique indexes `orders_external_unique_idx` (preventing duplicate channel external orders) and `invoices_active_order_unique_idx` (preventing duplicate active invoices).
  - `order_events` is strictly append-only (`REVOKE UPDATE, DELETE ON order_events FROM sidomni_app`).
- **Phase 02.2 Final Corrections (`0006_phase02_2_final_corrections`):**
  - Added `LocationAccessScope` enum (`ALL_LOCATIONS`, `ASSIGNED_LOCATIONS`, `NO_LOCATIONS`) and `location_scope` column on `org_memberships` with non-expanding migration rules (location-scoped roles without assignments stay `NO_LOCATIONS`).
  - Added `column_mapping_json`, `outbox_dispatched_at`, `outbox_attempts`, and `last_error` on `import_jobs` for idempotent mapping and durable queue dispatch tracking.
  - Added `required_cost_read` and `location_scope_snapshot` on `export_jobs` so downloads revalidate live cost and location permissions.
- **Phase 02.1 Hardening (`0005_phase02_1_hardening`):**
  - Added `idempotency_operation` and `idempotency_hash` to `inventory_movements` for strict payload-bound idempotency.
  - Extended `ImportJobStatus` (`PARTIALLY_FAILED`, `CANCELLED`), added `skipped_rows`, `failed_rows`, `claimed_at`, `claimed_by` to `import_jobs`, and created `import_job_rows` (`FORCE ROW LEVEL SECURITY`) for atomic claiming, row-level tracking, and safe retries.
  - Created `export_jobs` (`FORCE ROW LEVEL SECURITY`) for durable, expiring background exports.
- **Phase 02 PIM & Inventory (`0004_phase02_pim_inventory`):**
  - Added 15 tenant-owned tables (`categories`, `brands`, `products`, `product_variants`, `product_images`, `product_barcodes`, `bundle_components`, `locations`, `warehouse_bins`, `user_location_access`, `inventory_balances`, `inventory_movements`, `stock_transfers`, `stock_transfer_items`, `import_jobs`) with `FORCE ROW LEVEL SECURITY` and composite `(organization_id, <fk>)` constraints.
  - `inventory_balances` uses `UNIQUE NULLS NOT DISTINCT (organization_id, variant_id, location_id, bin_id)` and `CHECK (physical_qty - reserved_qty - damaged_qty >= 0)`.
  - `inventory_movements` is strictly append-only (`REVOKE UPDATE, DELETE ON inventory_movements FROM sidomni_app`) with `UNIQUE (organization_id, idempotency_key)` and single-reversal partial unique index.
  - `product_barcodes` enforces `UNIQUE (organization_id, barcode_value) WHERE allow_shared = FALSE` while allowing explicitly shared external barcodes.
  - Seeded 6 Phase 02 RBAC permissions (`catalogue:archive`, `inventory:cost:read`, `inventory:transfer`, `location:manage`, `import:execute`, `export:catalogue`).
- **Phase 01.1 Hardening (`0002_phase01_remediation`):**
  - `user_sessions`: `SessionStatus` (`ACTIVE`, `REVOKED`, `EXPIRED`), `provider_session_id` (unique), `step_up_verified_at`.
  - `roles`, `permissions`, `role_permissions`, `organizations` are read-only (`SELECT`) for `sidomni_app`; RBAC catalog is seeded in migration.
  - `PUBLIC` table/function grants revoked; narrowly scoped `SECURITY DEFINER` functions (`app_list_user_memberships`, `app_switch_session_org`, `app_onboard_first_organization` with `pg_advisory_xact_lock`, `SET search_path = pg_catalog, public`) granted exclusively to `sidomni_app`.


---

## Phase 06 Tables (`0013_phase06_wms_purchasing_pos`)

All 15 tables enforce `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, `tenant_isolation` policy, and `sidomni_app` grants:
- **WMS:** `pick_lists`, `pick_list_items`, `cycle_count_sessions`, `cycle_count_lines`
- **Purchasing:** `suppliers`, `supplier_products`, `purchase_orders`, `purchase_order_items`, `goods_receipt_notes`, `goods_receipt_items`, `supplier_invoices`, `supplier_payments`
- **POS:** `pos_registers`, `pos_sessions` (partial unique index `pos_sessions_open_register_uidx` on `(organization_id, register_id) WHERE status = 'OPEN'`), `pos_payments`, plus `orders.pos_session_id`
- **Returns & Settlements (Phase 07, Migration `0015_phase07_returns_settlements`):**
  - `order_returns` extended with `return_type`, `inspection_notes`, `replacement_order_id`; `order_return_items` extended with `restock_qty`, `damaged_qty`, `rejected_qty`, `condition`.
  - `marketplace_settlements` (unique `(organization_id, platform, settlement_ref)`, RLS enabled & forced) and `marketplace_settlement_lines` (RLS enabled & forced).
