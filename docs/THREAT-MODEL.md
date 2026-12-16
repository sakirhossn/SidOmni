# SidOmni — Security Threat Model (STRIDE)

**Standard:** OWASP ASVS Level 2  
**Status:** Phase 01.1 Remediated (Unit/Regression & WCAG Verified; Live DB/Supabase Integration Blocked Pending Infrastructure)  
**Scope:** `apps/web`, `apps/api`, `apps/worker`, PostgreSQL, Private Object Storage, Marketplace Webhooks.

---

## 1. Threat Matrix & Mitigations

| Threat (STRIDE) | Attack Vector | Impact | Planned Control / Mitigation |
|---|---|---|---|
| **Spoofing** | Credential stuffing, session hijacking, CSRF, webhook spoofing | Unauthorized org/financial access, fake orders | Supabase Auth + mandatory TOTP MFA (`aal2`) for privileged roles/ops; `HttpOnly; Secure; SameSite=Lax` cookies + CSRF token; rate-limited login; provider-specific webhook auth + timestamp replay window. |
| **Tampering** | Mass assignment, inventory race conditions, spreadsheet formula injection, audit log tampering, ciphertext transplant | Negative/corrupted stock, financial fraud, Excel RCE | Strict Zod DTO validation (forbid unknown keys); `SELECT ... FOR UPDATE` transactions; prefix `=,+,-,@,\t,\r` cells in exports; append-only `inventory_movements` and `audit_logs` (`REVOKE UPDATE, DELETE` from `sidomni_app`); AES-256-GCM AAD binding `org_id:channel_id:key_version`. |
| **Repudiation** | Unattributed refunds, price edits, stock adjustments, MFA resets | Undetected internal fraud | Immutable `audit_logs` (`actor_user_id`, `organization_id`, `action`, `resource_id`, `correlation_id`, `ip_address`, `created_at`); recent-auth (`≤10 min`) re-prompt for high-risk ops. |
| **Information Disclosure** | Cross-tenant IDOR/BOLA, connection-pool tenant leak, leaked marketplace tokens, stack traces, marketplace PII exposure | Data breach, compliance violation | Deny-by-default RBAC + `FORCE ROW LEVEL SECURITY` with transaction-local `SET LOCAL app.current_org_id` (fail-closed); AES-256-GCM envelope encryption; safe error responses; short-lived signed URLs; PII masking & retention purge. |
| **Denial of Service** | Oversized uploads/archive bombs, unpaginated queries, sync/webhook floods | API outage, OOM | Upload size + magic-byte + decompression limits; mandatory server-side pagination (`max=100`); endpoint rate limits; `pg-boss` durable worker isolation. |
| **Elevation of Privilege** | Frontend-only role checks, SSRF/DNS rebinding via WooCommerce/custom URLs, PDF HTML-to-SSRF | Admin takeover, internal network probing | Server-side NestJS guards on every route; DNS-resolved private/loopback IP blocking + redirect disabling on outbound channel requests; Playwright PDF network interception blocking non-local requests. |

---

## 2. Permission Matrix (RBAC + Scope)

Scopes: `Org` (Organization-wide), `Loc` (Assigned `location_scopes`), `Ch` (Assigned `channel_scopes`).

| Capability / Module | Super Admin | Ops Manager | Catalogue Mgr | Warehouse Staff | POS Cashier | Finance | Viewer |
|---|---|---|---|---|---|---|---|
| **Dashboard & Analytics** | Org | Org | Read (Catalogue) | Read (Loc) | Read (Own POS) | Org | Org (Read) |
| **Orders: View / Create / Cancel** | Org | Org / Ch | Read | Read (Loc) | POS Own Loc | Read | Read |
| **Orders: Reserve / Pack / Ship** | Org | Org | — | Loc | — | — | — |
| **PIM: Products / SKUs / Listings** | Org | Read | Org | Read (Scan) | Read (POS) | Read | Read |
| **Inventory: View / Adjust / Transfer** | Org | Org | Read | Loc (Count/Move) | Read (Loc) | Read | Read |
| **POS: Register & Billing** | Org | Org | — | — | Loc | Read | — |
| **Purchasing & Suppliers** | Org | Org | Read | GRN Only (Loc) | — | Read/Pay | Read |
| **Returns & Refunds** | Org (Recent Auth + MFA) | — | — | QC/Restock (Loc) | Store Return (Loc) | Approve Refund (Recent Auth + MFA) | Read |
| **Finance, GST & Settlements** | Org | Read | — | — | — | Org (MFA) | Read |
| **Channel Connections & Sync** | Org (MFA + Recent Auth for Creds) | Sync/Retry (Ch) | Sync Listings | — | — | — | — |
| **Admin: Users, Roles, GSTIN, Audit** | Org (MFA + Recent Auth) | — | — | — | — | Audit (Read) | — |
