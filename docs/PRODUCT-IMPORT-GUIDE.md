# SidOmni — Product & Inventory Import/Export Guide

**Status:** Phase 02 Implemented & Verified

---

## 1. Supported Templates

Downloadable in **CSV** or **XLSX** from `/imports` or `GET /api/v1/imports/templates/:jobType?format=csv|xlsx`:

| Template | Required Columns | Notes |
|---|---|---|
| `PRODUCTS` | `product_name`, `product_type`, `master_sku`, `variant_name`, `mrp_inr`, `selling_price_inr` | Optional: `hsn_code`, `gst_rate_pct`, `unit_of_measurement`, `status` |
| `VARIANTS` | `product_slug`, `master_sku`, `variant_name`, `mrp_inr`, `selling_price_inr` | Optional: `weight_grams`, `reorder_level`, `safety_stock` |
| `OPENING_STOCK` | `master_sku`, `location_code`, `quantity`, `unit_cost_inr`, `reason` | Creates `OPENING_STOCK` entries in `inventory_movements` |
| `STOCK_ADJUSTMENTS` | `master_sku`, `location_code`, `movement_type`, `quantity`, `unit_cost_inr`, `reason` | Supports `POSITIVE_ADJUSTMENT`, `NEGATIVE_ADJUSTMENT`, `STOCK_RECEIPT`, `STOCK_ISSUE` |
| `LOCATIONS` | `code`, `name`, `location_type` | `WAREHOUSE`, `RETAIL_STORE`, or `STORAGE_LOCATION` |

---

## 2. Import Workflow & Modes

1. **Preview (`POST /api/v1/imports/preview`):** Validates file size (`<= 5 MB`), magic bytes (`CSV` or `XLSX` ZIP), ZIP expansion bounds (`<= 100` entries, `<= 20 MB` uncompressed, no `vbaProject.bin` macros), row limit (`<= 5,000`), duplicate keys, and formula cells.
2. **Import Modes:**
   - `CREATE_ONLY`: Rejects rows whose `master_sku` or `code` already exists.
   - `UPDATE_EXISTING`: Rejects rows that do not exist yet.
   - `UPSERT`: Creates missing records and updates existing ones.
3. **Confirm (`POST /api/v1/imports/:jobId/confirm`):** Applies valid rows idempotently using `(organization_id, idempotency_key)` and records `applied_rows`.
4. **Error Reports:** Downloadable sanitized CSV (`GET /api/v1/imports/jobs/:jobId/errors.csv`).

---

## 3. Spreadsheet Security Controls (`SEC-07`)

- **Magic-Byte Validation:** Rejects spoofed extensions and binary executables.
- **No Formula Evaluation:** Rejects `.xlsm` macros and formula cells during import.
- **CSV Formula Injection Neutralization:** All exported CSV/XLSX cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r` are prefixed with `'` on export.
- **Cost Redaction:** Inventory exports automatically omit `avg_cost_inr` and `total_value_inr` unless the caller holds `inventory:cost:read`.
