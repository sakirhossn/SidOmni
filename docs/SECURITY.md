# SidOmni — Security Architecture & Controls

**Baseline:** OWASP ASVS Level 2  
**Status:** Design Specification (No controls implemented or tested yet; Phase 01+ implementation).  
**Authoritative References:** [AGENTS.md](../AGENTS.md), [THREAT-MODEL.md](./THREAT-MODEL.md), [SECURITY-CONTROL-MATRIX.md](./SECURITY-CONTROL-MATRIX.md)

---

## 1. Authentication, MFA & Session Hardening

- **Managed Identity Provider:** Use Supabase Auth for password hashing, token issuance, and TOTP MFA — **never** build custom password hashing or cryptographic auth protocols.
- **Mandatory MFA:** Enforced server-side for `SUPER_ADMIN`, `FINANCE`, `OPS_MANAGER`, and any user granted sensitive permissions (`refund:approve`, `channel:credentials`, `user:admin`, `export:financial`, `export:customer`).
- **Server-Side Assurance (`aal2`) & Strict JWT:** `JwtVerifierService` enforces `issuer` (`${SUPABASE_URL}/auth/v1`), `audience: 'authenticated'`, `ES256`/`RS256` JWKS (legacy `HS256` only via explicit `SUPABASE_USE_LEGACY_HS256=true`, which uses a shared symmetric secret and is discouraged in production), `exp`, `iat`, `session_id`, and `role === 'authenticated'`. `AuthGuard` binds `aal` strictly to the active verified JWT (`claims.aal`) and never inherits stale `aal2` from older DB rows.
- **Session State Machine:** `user_sessions` enforces `ACTIVE -> REVOKED` (logout, role change, idle timeout, global revocation) and `ACTIVE -> EXPIRED` (absolute lifetime). Terminal states cannot be reactivated by token replay, and `logout`/`revoke-all` also invoke Supabase `/auth/v1/logout`.
- **Recent Authentication Gate (`step_up_verified_at`):** Sensitive operations require `stepUpVerifiedAt` within `10 minutes` (updated only by `POST /api/v1/auth/step-up` with a fresh `aal2` token, never reset by token refresh).
- **Account Recovery & MFA Reset:** Self-service recovery uses Supabase Auth's rate-limited, single-use, short-lived reset flow with generic responses (preventing account enumeration). Administrative MFA reset requires `SUPER_ADMIN` approval + out-of-band identity verification + recent authentication + immutable `audit_logs` entry + automatic revocation of all user sessions.
- **CSRF Protection:** All cookie-authenticated state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) require CSRF protection via double-submit/synchronizer token (`X-CSRF-Token` validated server-side) alongside `SameSite=Lax`, `HttpOnly`, `Secure` cookies and strict `Origin`/`Referer` verification.
- **Session Rotation, Expiration & Revocation:**
  - Short-lived access tokens (`≤ 15 min`), rotating refresh tokens with reuse detection.
  - Configurable idle timeout (default `30 min` for standard users, `15 min` for privileged roles) and absolute session max lifetime (`12 hours` / `8 hours` for POS/privileged).
  - Remote session revocation ("Sign out all devices") and automatic revocation on password/role/MFA changes.
- **Recent Authentication Gate:** Operations including refunds, role/permission changes, marketplace credential updates, GSTIN edits, and financial/customer exports require re-authentication (`auth_time` within last `10 minutes`).
- **Secure Organization Switching:** Organization switching (`X-Organization-Id` or active org cookie) is validated server-side against `org_memberships` for the authenticated `user_id`; switching orgs clears client caches and re-evaluates permissions/MFA requirements.
- **Brute-Force & Enumeration Protection:** IP + account-identifier rate limiting on login, MFA verify, and password reset; uniform error messages and response timing for unknown vs. wrong-password accounts.

---

## 2. Authorization & PostgreSQL Tenant Isolation

- **Deny-by-Default RBAC:** Global NestJS `AuthGuard` -> `MfaAssuranceGuard` -> `RolesAndScopeGuard` (`APP_GUARD`). Only `/api/v1/health/*` and signature-verified `/api/v1/webhooks/*` use `@Public()`.
- **Separate Database Roles:**
  - `sidomni_migrator`: Used **only** during CI/deployment migrations; owns schema.
  - `sidomni_app`: Runtime role for `apps/api` and `apps/worker`; **non-owner, `NOBYPASSRLS`**, least-privilege `SELECT/INSERT/UPDATE/DELETE` (and **no** `UPDATE/DELETE` on `audit_logs` or `inventory_movements`).
  - `sidomni_maintenance`: Restricted read/backup role for ops/backups; never used by app runtime.
- **Fail-Closed RLS:** Every tenant-owned table enables `ENABLE ROW LEVEL SECURITY` **and** `FORCE ROW LEVEL SECURITY`. Policies require `organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid`. Missing or invalid `app.current_org_id` fails closed (returns 0 rows / rejects writes).
- **Safe Connection Pooling:** Set `SET LOCAL app.current_org_id = ...` strictly inside an explicit `BEGIN ... COMMIT` transaction per request/job so pooled connections (PgBouncer / Prisma pool) never leak tenant state across requests.

---

## 3. Credential Encryption Architecture

- **Algorithm:** Established **AES-256-GCM** (Node `crypto.createCipheriv` or managed KMS/Vault).
- **Unique Nonce:** Generate a cryptographically random 96-bit (12-byte) IV/nonce (`crypto.randomBytes(12)`) for **every** encryption operation; never reuse `(key, nonce)`.
- **Authenticated Encryption Metadata (AAD):** Bind `organization_id || ':' || channel_id || ':' || key_version` as Additional Authenticated Data (AAD) so ciphertext cannot be transplanted across tenants or channels.
- **Key Separation & Versioning:** `CREDENTIALS_ENCRYPTION_KEY_<version>` is stored in a managed secret store / env outside PostgreSQL, completely separate from `DATABASE_URL`. Store `key_version` alongside ciphertext, IV, and auth tag.
- **Rotation & Recovery:** Support zero-downtime key rotation via `ACTIVE_KEY_VERSION` + fallback decryption by `key_version` and a background re-encryption job; back up keys in the managed secret store separately from DB backups.
- **Zero Exposure:** Never log, export, audit-log, or serialize decrypted credentials or encryption keys to frontend responses.

---

## 4. Application, File & PDF Security

- **Security Headers:** Nonce-based CSP (no `'unsafe-inline'` scripts), HSTS (`max-age=31536000; includeSubDomains`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, strict CORS allowlist.
- **File Uploads:** Validate extension, MIME type, and magic bytes; enforce size & archive-bomb limits; store in private object storage; serve via short-lived signed URLs (`≤ 5 min`).
- **Spreadsheet Safety:** Sanitize exported cells beginning with `=`, `+`, `-`, `@`, `\t`, `\r` against formula injection; parse imports with bounded row/cell limits.
- **PDF Rendering:** Playwright renders local HTML templates only; intercept and abort all outbound network requests to external or private-IP targets.

- **Phase 02 Catalogue, Locations & Inventory Controls:**
  - Separate RBAC permissions: `catalogue:read`, `catalogue:write`, `catalogue:archive`, `inventory:read`, `inventory:cost:read`, `inventory:adjust`, `inventory:transfer`, `location:manage`, `import:execute`, `export:catalogue`.
  - Sensitive cost & valuation fields (`avgCostPaise`, `avgCostExact`, `totalValuePaise`, `unitCostPaise`) are redacted from API responses and exports unless the caller holds `inventory:cost:read`.
  - Location-level authorization (`user_location_access`) restricts non-admin users to their assigned locations (`403 LOCATION_ACCESS_DENIED`).
  - `inventory_movements` is strictly append-only (`REVOKE UPDATE, DELETE FROM sidomni_app`); corrections use compensating `REVERSAL` entries.
  - Product image uploads (`.storage/product-images`) and CSV/XLSX imports enforce magic-byte signatures, ZIP expansion bounds (`<= 100` entries, `<= 20 MB` uncompressed), `.xlsm`/formula rejection, and CSV formula injection neutralization.

---

## 5. Mandatory Security Release Gates

Production deployment is **strictly blocked** if any of the following exist:
1. Unresolved exploitable Critical or High-risk vulnerabilities (Gitleaks, OSV-Scanner, Semgrep, Trivy).
2. Failed cross-tenant isolation tests (API IDOR or PostgreSQL RLS bypass).
3. Failed authentication, MFA assurance, CSRF, or RBAC authorization tests.
4. Failed inventory concurrency or negative-stock constraint tests.
5. Any exposed secret or credential in code, logs, or responses.
6. Failed backup restoration test.
7. Unverified marketplace permissions / unapproved adapter operations.
8. Missing explicit user approval for production deployment.

*Verified false positives from scanners must be documented with justification, scope, and expiry in `docs/SECURITY-CONTROL-MATRIX.md` rather than silently suppressed.*
