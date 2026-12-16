# SidOmni — Inventory Logic, Concurrency & Valuation

**Status:** Phase 02 Implemented & Verified  
**Authoritative References:** [DATABASE.md](./DATABASE.md), [SECURITY.md](./SECURITY.md)

---

## 1. Non-Overlapping Stock Quantity Semantics

Every `(organization_id, variant_id, location_id, bin_id)` balance row in `inventory_balances` maintains four non-overlapping physical/transit buckets plus a variant-level safety buffer:

| Quantity | Meaning |
|---|---|
| `physical_qty` | Total physical units on hand at the location (`undamaged unreserved + reserved + damaged`). |
| `reserved_qty` | Units within `physical_qty` committed to pending orders (cannot be sold again). |
| `damaged_qty` | Units within `physical_qty` marked damaged or quarantined (not sellable). |
| `in_transit_qty` | Units dispatched from a source location toward this destination location, awaiting receipt. **Never** counted in `physical_qty` at either location simultaneously. |
| `safety_stock` | Availability buffer configured on `product_variants.safety_stock` (not a separate physical bucket). |

### Derived Formulas

- **Sellable Stock:** `sellable_qty = physical_qty - damaged_qty`
- **Net Unreserved Stock:** `net_unreserved_qty = physical_qty - reserved_qty - damaged_qty` (must be `>= 0` via DB `CHECK` constraint)
- **Available-to-Sell (ATS):**  
  `available_to_sell_qty = MAX(0, physical_qty - reserved_qty - damaged_qty - safety_stock)`

Negative inventory is **blocked by default** at both the service layer (`409 NEGATIVE_STOCK_BLOCKED`) and PostgreSQL `CHECK` constraints.

---

## 2. Append-Only Movement Ledger & Reversals

`inventory_movements` is strictly append-only (`REVOKE UPDATE, DELETE ON inventory_movements FROM sidomni_app`).

### Supported Movement Types

- `OPENING_STOCK` (+physical, weighted avg cost)
- `STOCK_RECEIPT` (+physical, weighted avg cost)
- `STOCK_ISSUE` (-physical, outgoing avg cost)
- `POSITIVE_ADJUSTMENT` (+physical, weighted avg cost)
- `NEGATIVE_ADJUSTMENT` (-physical, outgoing avg cost)
- `DAMAGE_MARK` (+damaged, physical unchanged, records damage valuation)
- `DAMAGE_RECOVER` (-damaged, physical unchanged)
- `TRANSFER_DISPATCH` (-source physical, +destination `in_transit_qty`)
- `TRANSFER_RECEIPT` (+destination physical, -destination `in_transit_qty`, weighted avg cost)
- `RESERVE` / `RELEASE` (+reserved / -reserved, preparing Phase 03 OMS)
- `REVERSAL` (compensating entry referencing `reversed_movement_id`; a movement can be reversed at most once via partial unique index)

Every mutation requires a tenant-scoped `idempotency_key` (`UNIQUE (organization_id, idempotency_key)`).

---

## 3. Concurrency, Locking & Reconciliation

1. **Row-Level Locking:** `lockOrCreateBalanceInTx` (in `@sidomni/database`) upserts the balance row (`ON CONFLICT DO NOTHING`) and acquires `SELECT ... FOR UPDATE` inside a tenant-scoped `BEGIN ... COMMIT` transaction.
2. **Unified Transactional Core:** Synchronous API imports (`ImportsService.executeClaimedJob`), synchronous stock mutations (`InventoryService.mutateStock`), and queued background imports (`apps/worker` `processQueuedImportJob`) all delegate to `executeStockMutationInTx` and `executeImportRowInTx` in `@sidomni/database`, guaranteeing identical weighted average costing, negative-stock prevention, idempotency, location scope checks, and audit logging.
3. **Deterministic Lock Ordering:** Multi-location operations (transfers) sort `(locationId)` lexicographically before acquiring `FOR UPDATE` locks to prevent deadlocks.
4. **Ledger Reconciliation:** `GET /api/v1/inventory/reconcile` runs inside a `REPEATABLE READ` PostgreSQL snapshot (`app.current_org_id` + `Prisma.TransactionIsolationLevel.RepeatableRead`) summing `quantity_delta`, `reserved_delta`, `damaged_delta`, and signed `total_cost_paise` per `(variant_id, location_id, bin_id)` from `inventory_movements`, plus `DISPATCHED` `stock_transfers`, and verifies exact equality with `inventory_balances` while detecting orphan ledger rows (`ORPHAN_LEDGER_RECORD`), orphan non-zero balances (`ORPHAN_BALANCE_RECORD`), and orphan in-transit transfers (`ORPHAN_IN_TRANSIT_TRANSFER`) without ever altering historical records.

---

## 4. Weighted Average Costing (Exact Decimal & Integer Paise)

All monetary totals are stored in `BIGINT` paise (`1 INR = 100 paise`). Per-unit weighted average cost is preserved at 6 decimal places (`DECIMAL(18,6)` `avg_cost_exact`) using scaled `BigInt` arithmetic (`1e-6` paise) with `ROUND_HALF_UP` — **never** JavaScript floating-point numbers.

- **Incoming Stock:**  
  `new_total_value = current_total_value + added_total_cost`  
  `new_avg_cost_exact = ROUND_HALF_UP((new_total_value * 10^6) / new_qty)`
- **Outgoing Stock:**  
  If `new_qty > 0`: `removed_total = ROUND_HALF_UP(avg_cost_exact * removed_qty)`.  
  If `new_qty == 0`: consumes exact remaining `total_value_paise` so zero-stock balances always reset `avg_cost_exact = 0` and `total_value_paise = 0` with zero rounding residue.
- **Accounting Assumption:** Weighted average costing and GST policies are provisional and subject to business-owner and accountant approval. Historical movement costs are never silently recalculated.

---

## 5. Product Bundles

- **Virtual Kits (`VIRTUAL_KIT`):** Do not hold independent stock. Available quantity is derived dynamically as `MIN(FLOOR(component_available_to_sell / required_qty))`.
- **Physical Kits (`PHYSICAL_KIT`):** Hold pre-assembled stock at locations.
- **Circularity Protection:** `CatalogueService.setBundleComponents` traverses `bundle_components` via BFS to reject self-references and transitive cycles (`400 CIRCULAR_BUNDLE`).
