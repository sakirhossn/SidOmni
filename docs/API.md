# SidOmni — Versioned REST API Specification

**Base Path:** `/api/v1`  
**Documentation:** OpenAPI 3.1 generated from NestJS DTOs + Zod schemas (`/api/docs` disabled or admin-auth-gated in production).  
**Auth & Isolation:** `HttpOnly; Secure; SameSite=Lax` session cookies (or Supabase Bearer JWT) + `X-CSRF-Token` on cookie-auth mutations + `AuthGuard` -> `MfaAssuranceGuard` -> `RolesAndScopeGuard` -> transaction-local `SET LOCAL app.current_org_id`.

---

## 1. Cross-Cutting Conventions

- **Pagination:** Server-side only (`?page=1&limit=25&sortBy=placedAt&sortDir=desc`, max `limit=100`). Envelope: `{ data: T[], meta: { page, limit, total, totalPages } }`.
- **Idempotency:** Mutating financial, inventory, order, and import endpoints require/accept `Idempotency-Key`.
- **Recent Auth & MFA:** Privileged/sensitive routes return `403 MFA_REQUIRED` (if `aal1`) or `403 RECENT_AUTH_REQUIRED` (if `auth_time > 10 min`).
- **Error Envelope:** `{ statusCode, errorCode, message, correlationId, details? }` — zero stack traces or internal SQL details.
- **Rate Limiting:** Global + endpoint-specific limits (auth, recovery, exports, bulk imports, webhooks).

---

## 2. Endpoint Groups

### Health & System
- `GET /api/v1/health/live` — Liveness probe (no DB dependency).
- `GET /api/v1/health/ready` — Readiness probe (PostgreSQL connectivity check).

### Auth, MFA, Step-Up & Organization Switching
- `GET /api/v1/auth/csrf` — Issues HMAC-signed `sidomni_csrf` cookie.
- `POST /api/v1/auth/session` — Verifies Supabase JWT, discovers active memberships via `app_list_user_memberships`, and creates/refreshes an `ACTIVE` session (rejects `REVOKED`/`EXPIRED`, never extends `expiresAt`).
- `POST /api/v1/auth/step-up` — Verifies a fresh `aal2` token (`issuedAt <= 2 min`) and updates `step_up_verified_at`.
- `GET /api/v1/auth/me` — Current user, active org, role, scopes, `aal`, and `stepUpVerifiedAt`.
- `POST /api/v1/auth/switch-org` — Atomically switches `user_sessions.organization_id` via `app_switch_session_org` and recalculates role/MFA requirements.
- `POST /api/v1/auth/logout` & `POST /api/v1/auth/sessions/revoke-all` — Marks DB session(s) `REVOKED` and calls Supabase `/auth/v1/logout`.
- `POST /api/v1/auth/onboarding` — Token-gated, MFA-required (`aal2`), advisory-locked first-owner bootstrap (`app_onboard_first_organization`).

### Dashboard & Analytics
- `GET /api/v1/dashboard/summary?from=&to=&channelId=`
- `GET /api/v1/analytics/sales|profitability|inventory-ageing|gst`
- `POST /api/v1/exports` — Queues tenant-scoped background export; returns `jobId` + short-lived signed URL (`≤ 5 min`).

### Catalogue (PIM) — Implemented in Phase 02
- `GET|POST /api/v1/catalogue/categories`, `PATCH|DELETE /api/v1/catalogue/categories/:id`
- `GET|POST /api/v1/catalogue/brands`, `PATCH|DELETE /api/v1/catalogue/brands/:id`
- `GET|POST /api/v1/catalogue/products`, `GET|PATCH|DELETE /api/v1/catalogue/products/:id`, `POST /api/v1/catalogue/products/:id/archive`
- `POST /api/v1/catalogue/products/:id/variants`, `PATCH|DELETE /api/v1/catalogue/variants/:variantId`
- `POST /api/v1/catalogue/variants/:variantId/barcodes`, `GET /api/v1/catalogue/barcodes/search`, `GET /api/v1/catalogue/barcodes/:barcodeId/svg`
- `PUT /api/v1/catalogue/variants/:bundleVariantId/bundle-components`, `GET /api/v1/catalogue/variants/:bundleVariantId/bundle-availability`
- `POST /api/v1/catalogue/products/:id/images`, `GET /api/v1/catalogue/images/:imageId`
- `GET|POST /api/v1/imports/templates/:jobType`, `POST /api/v1/imports/preview`, `POST /api/v1/imports/:jobId/confirm`, `POST /api/v1/imports/:jobId/retry`, `POST /api/v1/imports/:jobId/cancel`, `GET /api/v1/imports/jobs`, `GET /api/v1/imports/jobs/:jobId/errors.csv`, `GET /api/v1/imports/export`, `POST /api/v1/imports/export-jobs`, `GET /api/v1/imports/export-jobs/:jobId/download` *(export downloads revalidate live cost & location permissions; `preview` binds `columnMapping` to idempotency; failed queue dispatch transitions `import_jobs` to `FAILED` with `lastError`)*

### Locations & Inventory — Implemented in Phase 02
- `GET|POST /api/v1/locations`, `PATCH|DELETE /api/v1/locations/:id`, `POST /api/v1/locations/:id/bins`, `DELETE /api/v1/locations/bins/:binId`, `PUT /api/v1/locations/access/:userId`
- `GET /api/v1/inventory/balances`, `GET|POST /api/v1/inventory/movements`, `POST /api/v1/inventory/movements/:id/reverse`, `GET /api/v1/inventory/reconcile`
- `GET|POST /api/v1/inventory/transfers`, `POST /api/v1/inventory/transfers/:id/dispatch`, `POST /api/v1/inventory/transfers/:id/receive`

### Orders (OMS), Fulfilment & Returns — Implemented in Phase 03
- `GET|POST /api/v1/orders/customers`, `GET /api/v1/orders/channels`
- `GET|POST /api/v1/orders`, `POST /api/v1/orders/bulk-import`, `GET /api/v1/orders/:orderId`
- `POST /api/v1/orders/:orderId/confirm`, `POST /api/v1/orders/:orderId/allocate` (warehouse reservation via shared inventory engine)
- `POST /api/v1/orders/:orderId/shipments` (partial/full dispatch), `POST /api/v1/orders/shipments/:shipmentId/deliver`
- `POST /api/v1/orders/:orderId/cancel` (cancels unfulfilled quantities and releases reservations)
- `POST /api/v1/orders/:orderId/returns`, `POST /api/v1/orders/returns/:returnId/receive` *(MFA + Recent Auth)*, `POST /api/v1/orders/returns/:returnId/refund` *(MFA + Recent Auth)*
- `POST /api/v1/orders/:orderId/invoice` (sequential FY numbering), `GET /api/v1/orders/invoices/:invoiceId/html` *(CSP/XSS-safe HTML)*

### Point of Sale (POS)
- `POST /api/v1/pos/sessions/open`, `POST /api/v1/pos/sessions/:id/close`
- `POST /api/v1/pos/bills` — Online-first atomic bill + stock deduction + payment record + GST receipt.

### Purchasing & Suppliers
- `GET|POST /api/v1/suppliers`, `GET|POST /api/v1/purchase-orders`, `POST /api/v1/purchase-orders/:id/grn`

### Finance & GST
- `GET /api/v1/finance/invoices`, `GET /api/v1/finance/settlements`, `POST /api/v1/finance/settlements/reconcile`
- `GET /api/v1/finance/gst-summary?period=YYYY-MM`

### Sales Channels, Sync Jobs & Webhooks
- `GET|POST /api/v1/channels`, `POST /api/v1/channels/:id/verify`
- `POST /api/v1/channels/:id/sync`, `POST /api/v1/channels/:id/reconcile`
- `GET /api/v1/channels/:id/jobs`, `POST /api/v1/sync-jobs/:jobId/retry`, `POST /api/v1/sync-jobs/:jobId/discard`
- `POST /api/v1/webhooks/:channelType/:channelId` — Public ingress; provider-specific auth + replay protection.

### Administration & Audit
- `GET|POST|PATCH /api/v1/admin/users`, `GET|PATCH /api/v1/admin/roles` *(MFA + Recent Auth)*
- `GET|POST /api/v1/admin/locations`, `GET|POST /api/v1/admin/gstins` *(MFA + Recent Auth)*
- `GET /api/v1/admin/audit-logs` — Read-only, redacted, filterable.


---

## Phase 06 Endpoints (WMS, Purchasing, POS)

- **WMS (`/api/v1/wms`):**
  - `GET /wms/dashboard`, `GET /wms/scan?code=...&locationId=...`
  - `GET /wms/picking-queue`, `GET /wms/pick-lists`, `POST /wms/pick-lists`, `POST /wms/pick-lists/:id/scan`, `POST /wms/pick-lists/:id/pack`
  - `GET /wms/damaged-stock`, `POST /wms/damaged-stock/mutate`
  - `GET /wms/cycle-counts`, `POST /wms/cycle-counts`, `POST /wms/cycle-counts/:id/record`, `POST /wms/cycle-counts/:id/approve`
- **Purchasing (`/api/v1/purchasing`):**
  - `GET /purchasing/suppliers`, `POST /purchasing/suppliers`, `POST /purchasing/supplier-products`
  - `GET /purchasing/reorder-suggestions`
  - `GET /purchasing/purchase-orders`, `POST /purchasing/purchase-orders`, `POST /purchasing/purchase-orders/:id/submit`, `POST /purchasing/purchase-orders/:id/approve`, `POST /purchasing/purchase-orders/:id/cancel`
  - `GET /purchasing/grns`, `POST /purchasing/grns`, `POST /purchasing/grns/:id/qc`
  - `GET /purchasing/financials`, `POST /purchasing/invoices`, `POST /purchasing/payments`
- **POS (`/api/v1/pos`):**
  - `GET /pos/registers`, `POST /pos/registers`
  - `GET /pos/sessions`, `POST /pos/sessions/open`, `POST /pos/sessions/:id/close`
  - `GET /pos/catalog-search?q=...&locationId=...`
  - `POST /pos/checkout`, `GET /pos/sales`

- **Returns & Replacement (Phase 07):**
  - `GET /orders/returns` (`order:read`)
  - `POST /orders/:orderId/returns` (`order:manage`, supports `returnType`: `CUSTOMER_RETURN | MARKETPLACE_RETURN | POS_RETURN | RTO`)
  - `POST /orders/returns/:returnId/receive` (`order:manage`, split inspection: `restockQty`, `damagedQty`, `rejectedQty`, `condition`, `inspectionNotes`)
  - `POST /orders/returns/:returnId/refund` (`refund:approve`, `@RequireRecentAuth`)
  - `POST /orders/returns/:returnId/replacement` (`order:manage`, creates zero-value `CONFIRMED` replacement order linked to `OrderReturn.replacementOrderId`)
- **Finance, GST, Settlements & Analytics (Phase 07):**
  - `GET /finance/overview` (`finance:read`)
  - `GET /finance/gst` (`finance:read`)
  - `GET /finance/gst/export` (`export:financial`, `@RequireRecentAuth`, CSV with `sanitizeSpreadsheetCell`)
  - `GET /finance/analytics` (`finance:read`)
  - `GET /finance/settlements` (`finance:read`)
  - `POST /finance/settlements/import` (`finance:manage`, `@RequireRecentAuth`)
  - `POST /finance/settlements/lines/:lineId/resolve` (`finance:manage`, `@RequireRecentAuth`)
  - `POST /finance/settlements/:id/reconcile` (`finance:manage`, `@RequireRecentAuth`)
