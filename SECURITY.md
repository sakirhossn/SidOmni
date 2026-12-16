# Security Policy

## Supported Versions & Baseline

SidOmni targets **OWASP ASVS Level 2** controls. Production deployment is **strictly prohibited** if any unresolved exploitable Critical or High-risk vulnerabilities exist.

## Reporting a Vulnerability

- **Do not** open public GitHub issues for security vulnerabilities.
- **Do not** paste production secrets, database credentials, or customer PII into issue trackers or AI conversations.
- Report suspected vulnerabilities privately to the project security lead with reproduction steps and affected component/phase.

## Mandatory Security Controls

- Managed authentication (Supabase Auth) with mandatory TOTP MFA (`aal2`) for privileged roles and sensitive operations.
- Recent authentication (`<= 10 min`) for role changes, session revocation, credential edits, refunds, and sensitive exports.
- PostgreSQL least-privilege runtime role (`sidomni_app`, `NOBYPASSRLS`) with `FORCE ROW LEVEL SECURITY` and transaction-local `app.current_org_id`.
- See [docs/SECURITY.md](./docs/SECURITY.md) and [docs/SECURITY-CONTROL-MATRIX.md](./docs/SECURITY-CONTROL-MATRIX.md).
