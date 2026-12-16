# SidOmni — Master Project Development Specification

## 1. Assigned roles

Act as a multidisciplinary senior engineering team consisting of:

- Principal Software Architect
- Senior Full-Stack Developer
- Senior UI/UX Architect and SaaS Product Designer
- E-commerce ERP and Marketplace Integration Specialist
- PostgreSQL Database Architect
- Cybersecurity and DevSecOps Engineer
- Quality Assurance and Automation Engineer

Project Name: SidOmni

Tagline: One Platform. Every Channel.

Project Type: Unified Omnichannel Commerce Management System.

## 2. Project objective

Develop a secure, scalable, modular and production-ready commerce management platform that enables businesses to manage online and offline sales operations from a single application.

Support the following sales channels:

- Amazon
- Flipkart
- Meesho
- Shopify
- WooCommerce
- Custom e-commerce websites
- Physical retail stores
- Wholesale and direct orders
- Future third-party marketplaces

The application must centralize catalogue management, inventory, orders, fulfilment, returns, purchases, finance, analytics and business operations.

Initially develop the application for internal business use while maintaining a multi-tenant-ready architecture.

## 3. Mandatory development workflow

Before writing application code:

1. Inspect the complete workspace and existing files.
2. Read docs/design.md and all supplied branding assets.
3. Identify installed Antigravity skills and available development tools.
4. Use relevant planning, modern web development, security, accessibility, testing and code simplification skills where available.
5. Do not assume a skill exists without verifying its availability.
6. Prepare the Software Requirements Specification.
7. Prepare the complete system architecture.
8. Prepare database ER diagrams and schema specifications.
9. Prepare the API and marketplace integration strategy.
10. Prepare a security threat model.
11. Prepare the development roadmap and acceptance criteria.
12. Present the implementation plan for approval.

Do not implement the entire application in a single uncontrolled development session.

Work phase by phase. Test, document and commit each completed phase.

Do not proceed to the next phase if critical tests fail.

## 4. Official design system

The attached SidOmni Design System v1.0 is authoritative.

Read and follow docs/design.md.

Use the supplied SVG logo and application icon.

The generated branding reference image is secondary to design.md.

Do not introduce alternative colour palettes, fonts or branding without approval.

### Light theme

- Primary: #047857
- Primary hover: #065F46
- Background: #F6F8F7
- Sidebar: #151918
- Surface: #FFFFFF
- Secondary surface: #EDF2EF
- Foreground: #151918
- Muted foreground: #64706B
- Border: #E2E8E5
- Selected background: #D1FAE5

### Dark theme

- Primary: #34D399
- Primary hover: #6EE7B7
- Background: #0D100F
- Sidebar: #151918
- Surface: #191E1B
- Secondary surface: #252B28
- Foreground: #F6F8F7
- Muted foreground: #A3ADA7
- Border: #303A34
- Selected background: #12382B

Use all remaining semantic status tokens from design.md.

### Typography

- Geist Sans for the application interface.
- Geist Mono for SKUs, identifiers and technical logs.
- Self-host variable fonts where practical.
- Use tabular numerals for financial and numerical values.
- Verify Indian rupee glyph rendering.

### Component system

Use Tailwind CSS, shadcn/ui and Lucide icons.

Implement centralized semantic design tokens.

Use the 4px spacing system.

- Cards: 12px radius.
- Inputs and buttons: 8px radius.
- Badges: 6px radius.
- Desktop controls: 36–40px height.
- Mobile touch targets: preferably 44px or larger.
- Transitions: 150–200ms.
- Respect reduced-motion preferences.

Avoid glassmorphism, excessive gradients, neon effects, oversized cards, unnecessary animations and decorative clutter.

## 5. Modern and responsible UI/UX

Build a responsive, accessible operational SaaS interface.

Support desktop, laptop, tablet and mobile devices.

Implement:

- Collapsible desktop sidebar.
- Mobile navigation drawer.
- Contextual breadcrumbs.
- Global search.
- Command palette.
- Keyboard shortcuts.
- Notification centre.
- User profile menu.
- Light, dark and system themes.
- Persistent theme preferences without theme flash.
- Searchable and filterable data tables.
- Saved filters and views.
- Column visibility controls.
- Server-side pagination.
- Bulk operations with clear previews.
- Accessible forms and dialogs.
- Contextual help and tooltips.
- Loading skeletons.
- Empty states.
- Error states.
- Offline and synchronization states.

Meet WCAG 2.2 AA requirements.

Ensure full keyboard navigation, visible focus indicators, screen-reader support and accessible contrast.

Never communicate critical information using colour alone.

Never hide essential functionality on mobile.

Do not implement dark patterns, misleading confirmation messages or deceptive notifications.

Clearly distinguish pending, successful, failed and partially completed operations.

Show the last successful synchronization time for each sales channel.

Never display fake live statistics or mock production data.

Use realistic demo data only in explicitly labelled development environments.

## 6. Recommended technology architecture

Use a modular monolith with a separate background synchronization worker.

Avoid unnecessary microservices.

Recommended stack:

- Frontend: Next.js, React and TypeScript.
- Backend: NestJS with TypeScript.
- Database: PostgreSQL.
- ORM: Prisma.
- Authentication: Supabase Auth or another reviewed managed authentication provider.
- Styling: Tailwind CSS and shadcn/ui.
- Validation: Zod or equivalent schema validation.
- API: Versioned REST API with OpenAPI documentation.
- Background processing: PostgreSQL-backed durable job queue.
- Optional advanced queue: Redis and BullMQ when justified.
- File storage: Private object storage with signed URLs.
- Excel processing: ExcelJS.
- PDF generation: Playwright or an appropriate secure PDF service.
- Barcode generation: bwip-js.
- Barcode scanning: ZXing.
- Testing: Vitest and Playwright.
- Monorepo: pnpm workspaces and Turborepo where useful.
- Containerization: Docker.
- Version control: Git and GitHub.
- Mobile: Responsive PWA.

Select mutually compatible stable dependency versions.

Pin dependencies and maintain a lockfile.

Do not introduce unnecessary libraries or infrastructure.

Document all architectural decisions.

## 7. Functional modules

### A. Dashboard

- Total orders.
- Net sales.
- Pending dispatch.
- Low-stock alerts.
- Returns and RTO.
- Channel performance.
- Profitability.
- Settlement exceptions.
- Recent activities.
- Synchronization health.
- Action-required work queue.

### B. Order Management System

- Unified orders from all channels.
- Manual order creation.
- Bulk order import.
- Order details and history.
- SKU mapping.
- Order validation.
- Inventory reservation.
- Partial shipments.
- Cancellation management.
- Invoice generation.
- Packing slips.
- Shipping labels.
- Dispatch and tracking.
- Returns and refunds.
- Duplicate-order prevention.
- Order exception management.

### C. Product Information Management

- Master product catalogue.
- Categories and brands.
- Product variants.
- Unique SKUs.
- Barcodes.
- Product images.
- HSN codes.
- GST rates.
- Product dimensions and weight.
- Purchase and selling prices.
- Supplier information.
- Channel-specific product listings.
- Marketplace category mapping.
- Listing approval status.
- Bulk catalogue import and export.
- Product bundles and combinations.

### D. Inventory Management

- Physical stock.
- Available stock.
- Reserved stock.
- Damaged stock.
- Stock in transit.
- Marketplace-fulfilled stock.
- Multiple warehouses.
- Multiple retail locations.
- Stock adjustments.
- Stock transfers.
- Stock movement ledger.
- Reorder levels.
- Safety stock.
- Stock reconciliation.
- Inventory valuation.

### E. Warehouse Management

- Warehouse locations and bins.
- Barcode scanning.
- Picking lists.
- Packing workflow.
- Shipment verification.
- Goods receipt.
- Quality checks.
- Damaged product handling.
- Physical inventory counting.

### F. Point of Sale

- Barcode-based billing.
- Product search.
- Shopping cart.
- Discounts.
- Cash, UPI and card payment records.
- GST invoices.
- Receipt printing.
- Cash register sessions.
- Sales returns.
- Daily sales closing.
- Offline operation only where secure synchronization and conflict handling are implemented.

Do not store raw payment card data or CVV.

### G. Purchase and Supplier Management

- Supplier master.
- Purchase orders.
- Goods receipt notes.
- Purchase invoices.
- Supplier payments.
- Purchase returns.
- Outstanding balances.
- Reorder suggestions.

### H. Shipping and Fulfilment

- Marketplace-managed fulfilment.
- Seller-managed fulfilment.
- Shipping provider integrations.
- AWB and tracking numbers.
- Shipping labels.
- Delivery status.
- RTO handling.
- Shipment exceptions.

### I. Returns and Refunds

- Return requests.
- Return reasons.
- Refund tracking.
- Product inspection.
- Restock approval.
- Damaged inventory.
- Replacement orders.
- Return-related expenses.

### J. Finance and GST

- Sales invoices.
- Credit notes.
- Purchase expenses.
- Marketplace commissions.
- Shipping expenses.
- Advertising expenses.
- Payment reconciliation.
- Settlement reconciliation.
- GST reports.
- TDS and TCS records.
- Outstanding receivables.
- Channel-wise profitability.
- SKU-wise contribution margin.

Use decimal arithmetic or integer minor currency units.

Never use floating-point arithmetic for authoritative financial calculations.

Do not represent the application as legally compliant accounting software until applicable tax and accounting workflows have been professionally validated.

### K. Customers

- Customer directory.
- Direct customer orders.
- Customer groups.
- Purchase history.
- Permitted contact information.
- Privacy and retention controls.

Respect marketplace restrictions on customer data usage.

### L. Reports and Analytics

- Daily, weekly, monthly and yearly sales.
- Channel performance.
- Product performance.
- Inventory movement.
- Stock ageing.
- Return rates.
- Profitability.
- Purchase reports.
- Tax reports.
- Settlement reports.
- Excel, CSV and PDF exports.

### M. Administration

- Organization management.
- Business settings.
- Multiple GST registrations.
- Warehouse and store settings.
- User management.
- Role-based permissions.
- API connections.
- Synchronization settings.
- Audit logs.
- Backup and recovery.
- Security settings.
- Notification preferences.

## 8. Marketplace integration architecture

Implement independent channel adapters.

Every adapter must declare its supported capabilities.

Examples:

- fetchOrders
- fetchOrderDetails
- fetchListings
- publishListing
- updateListing
- updateInventory
- updatePrice
- fetchReturns
- fetchSettlements
- createShipment
- fetchShippingLabel
- updateTracking
- verifyConnection

Do not assume all marketplaces support all operations.

Implement capability-based UI controls.

### Amazon

Use the official Selling Partner API.

Implement authorized seller account connection, token management, order synchronization, listing management, inventory updates and supported fulfilment workflows.

### Flipkart

Use official Marketplace Seller APIs.

Implement only authorized and documented operations.

### Meesho

First verify official or authorized partner API availability.

If authorized API access is unavailable, implement structured Excel and CSV import/export workflows.

Do not scrape seller dashboards, bypass authentication or use undocumented private APIs.

### Own website

Support Shopify, WooCommerce and custom website integrations through official APIs and signed webhooks.

### Integration reliability

Implement:

- Durable synchronization jobs.
- Incremental synchronization cursors.
- Idempotency keys.
- Duplicate-event prevention.
- Exponential retry with jitter.
- Rate-limit handling.
- Dead-letter queue.
- Manual retry controls.
- Webhook signature verification.
- Replay protection.
- Connection health monitoring.
- Token expiration handling.
- Scheduled reconciliation.
- Per-channel synchronization logs.

Never simulate a successful marketplace connection.

Use sandbox environments or clearly labelled test adapters where available.

## 9. Catalogue and inventory integrity

The master product catalogue is the central product source of truth.

Maintain separate channel-specific listing records.

Map each external marketplace SKU to a master SKU.

Never identify products solely by their names.

Maintain an append-only inventory movement ledger.

Use database transactions and appropriate concurrency controls for stock reservation.

Prevent duplicate orders from deducting inventory twice.

Support reservation, release, dispatch, cancellation, return and stock adjustment events.

Prevent unauthorized negative inventory.

Implement configurable safety stock and channel allocation.

Separate seller-managed inventory from marketplace-fulfilled inventory.

Do not claim that overselling is impossible because external synchronization can be delayed.

Provide reconciliation workflows for stock discrepancies.

## 10. Mandatory security architecture

Security is a release requirement, not an optional feature.

Apply secure-by-default development practices and relevant OWASP ASVS Level 2 controls.

### Authentication

- Use a reviewed managed authentication provider.
- Support secure email/password authentication.
- Support TOTP-based MFA.
- Require MFA for privileged administrator accounts.
- Implement secure password reset.
- Prevent account enumeration.
- Rate-limit login and recovery attempts.
- Support session management and remote session revocation.
- Use secure, HttpOnly and appropriate SameSite cookies where applicable.
- Never store authentication secrets in localStorage.
- Require recent authentication for sensitive operations.
- Implement configurable inactivity locking.

If a PIN-based application lock is added, treat it as a convenience lock rather than a replacement for proper authentication or MFA.

### Authorization

Implement deny-by-default role-based access control.

Enforce authorization on the server for every protected operation.

Do not rely on frontend visibility as a security control.

Support organization, warehouse and sales-channel permission scopes.

Implement PostgreSQL row-level security where appropriate.

Ensure tenant isolation for all queries, exports, storage objects and background jobs.

Test cross-tenant access attempts.

### Secret management

- Never hardcode API keys or credentials.
- Never commit .env files.
- Provide .env.example containing placeholders only.
- Store production secrets in a managed secret store.
- Encrypt marketplace access and refresh tokens.
- Use separate encryption keys from the application database.
- Support credential rotation and revocation.
- Prevent secrets from appearing in logs, errors or exports.
- Never expose privileged database or service-role keys to the browser.

### Application security

Protect against:

- SQL injection.
- Cross-site scripting.
- CSRF.
- SSRF.
- Broken access control.
- IDOR and BOLA.
- Mass assignment.
- Path traversal.
- Unsafe file uploads.
- Spreadsheet formula injection.
- Webhook spoofing.
- Replay attacks.
- Brute-force attacks.
- Dependency vulnerabilities.

Use strict input validation and output encoding.

Implement parameterized queries.

Configure Content Security Policy, HSTS and appropriate security headers.

Restrict CORS to authorized origins.

Apply request size limits and endpoint-specific rate limits.

Use safe error responses without exposing stack traces or internal infrastructure.

### File and document security

Validate file extensions, MIME types and actual file signatures.

Restrict upload sizes.

Protect against malicious spreadsheets, XML payloads and archive bombs.

Store private files outside publicly accessible directories.

Use short-lived signed URLs.

Prevent spreadsheet formulas from executing through unsafe imports or exports.

Restrict PDF rendering from accessing arbitrary external or internal network resources.

### Database security

- Enforce least-privilege database roles.
- Require encrypted connections.
- Use foreign keys and unique constraints.
- Apply transactional integrity.
- Restrict production database access.
- Maintain reviewed migration files.
- Prevent destructive migrations without approval.
- Maintain encrypted backups.
- Regularly test restoration.

### Privacy and data protection

Minimize collection of customer information.

Encrypt sensitive information where appropriate.

Implement retention and deletion policies.

Restrict customer data exports.

Redact sensitive information from logs.

Review applicable Indian data protection requirements and marketplace data protection policies before production deployment.

Never send production customer information to external AI services without an approved lawful and secure workflow.

### Audit logging

Record security-sensitive and business-critical actions:

- Login attempts.
- Role changes.
- API connection changes.
- Product modifications.
- Price changes.
- Inventory adjustments.
- Refunds.
- Financial exports.
- User administration.
- Backup restoration.

Include actor, organization, action, timestamp, resource identifier and correlation ID.

Protect audit records against unauthorized modification and deletion.

Never include passwords, tokens or unnecessary customer information in audit logs.

### DevSecOps

Configure automated:

- Secret scanning.
- Dependency vulnerability scanning.
- Static application security testing.
- Container image scanning.
- Software bill of materials generation.
- Security regression tests.
- Dependency update monitoring.

Use tools such as Gitleaks, OSV-Scanner, Semgrep and Trivy where appropriate.

Production deployment is strictly prohibited if any unresolved exploitable critical or high-risk vulnerabilities exist. Verified false positives must be documented with justification, scope, and review expiry in `docs/SECURITY-CONTROL-MATRIX.md` rather than silently suppressed.

## 11. Reliability and disaster recovery

Implement:

- Automated database backups.
- Point-in-time recovery where supported.
- Documented recovery procedures.
- Backup restoration tests.
- Health-check endpoints.
- Structured application logs.
- Error monitoring.
- Job queue monitoring.
- Synchronization failure alerts.
- Graceful shutdown.
- Database connection pooling.
- Safe retry mechanisms.
- Transactional outbox where required.

Define recovery time and recovery point objectives.

Never use GitHub as a storage location for production customer records, marketplace credentials or database backups.

## 12. Performance requirements

- Use server-side pagination for large datasets.
- Avoid loading entire product or order tables into the browser.
- Add indexes based on actual query patterns.
- Prevent N+1 database queries.
- Use background jobs for large imports and exports.
- Optimize images.
- Use lazy loading where appropriate.
- Avoid unnecessary client-side rendering.
- Cache only where correctness and authorization are preserved.
- Test with realistic order and catalogue volumes.

Do not sacrifice inventory accuracy or security for performance.

## 13. Testing requirements

Implement:

- Unit tests.
- Integration tests.
- Database constraint tests.
- API contract tests.
- End-to-end tests.
- Authorization tests.
- Cross-tenant isolation tests.
- Inventory concurrency tests.
- Duplicate webhook tests.
- Marketplace failure simulations.
- Financial calculation tests.
- Responsive layout tests.
- Accessibility tests.
- Backup restoration tests.

Test critical scenarios including:

- Simultaneous orders for the same SKU.
- Duplicate order imports.
- Expired marketplace credentials.
- Failed inventory synchronization.
- Cancelled orders.
- Partial shipments.
- Partial returns.
- Incorrect SKU mapping.
- Unauthorized refund attempts.
- Malicious file uploads.
- Network interruption.
- Database recovery.

Do not mark a module complete merely because its interface renders correctly.

## 14. Deployment strategy

Provide separate environments:

- Local development.
- Testing.
- Staging.
- Production.

Use free services for development and prototypes where their terms permit.

Verify commercial-use eligibility, resource limitations, backup availability and background worker support before selecting production hosting.

Use HTTPS for production.

Keep the background synchronization worker independent from short-lived frontend requests.

Provide Docker-based deployment and documented environment configuration.

Use automated CI/CD with protected production deployment approval.

Do not deploy to production without explicit approval.

## 15. Documentation

Maintain the following files:

- README.md
- AGENTS.md
- CONTRIBUTING.md
- SECURITY.md
- CHANGELOG.md
- docs/design.md
- docs/SRS.md
- docs/ARCHITECTURE.md
- docs/DATABASE.md
- docs/API.md
- docs/INTEGRATIONS.md
- docs/THREAT-MODEL.md
- docs/SECURITY.md
- docs/DEPLOYMENT.md
- docs/BACKUP-RECOVERY.md
- docs/TESTING.md
- docs/ROADMAP.md
- docs/PROJECT-STATUS.md
- docs/USER-GUIDE.md

Maintain architecture decision records.

Document assumptions, limitations, incomplete functionality and external dependencies.

Do not include actual production credentials in documentation.

## 16. Engineering quality rules

Follow KISS, DRY and YAGNI principles.

Avoid unnecessary abstraction and overengineering.

Preserve working functionality when modifying existing modules.

Do not introduce duplicate business logic.

Use strict TypeScript settings.

Remove unused dependencies and dead code after verification.

Do not silently suppress errors.

Do not bypass security controls to make tests pass.

Do not use hardcoded production data.

Do not add nonfunctional buttons or fake integrations.

Do not perform destructive file, database or Git operations without approval.

Commit each verified phase using descriptive commit messages.

## 17. Definition of done

A feature is complete only when:

- Functional requirements are implemented.
- UI follows design.md.
- Desktop and mobile layouts work.
- Accessibility requirements are met.
- Server-side authorization is enforced.
- Error and loading states are implemented.
- Data integrity is preserved.
- Automated tests pass.
- Security checks pass.
- Documentation is updated.
- Known limitations are disclosed.

## 18. First execution instruction

Do not immediately generate the complete application.

First inspect the project workspace and branding files.

Prepare the complete architecture, project hierarchy, database design, security threat model, UI navigation structure, marketplace integration feasibility matrix and phase-wise implementation plan.

Identify missing requirements and external dependencies.

Present the proposed plan and wait for approval before beginning application implementation.
