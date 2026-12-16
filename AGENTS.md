# SidOmni — Permanent Agent Rules

1. Read docs/design.md before modifying any user interface.
2. Read docs/ARCHITECTURE.md before changing system architecture.
3. Read docs/SECURITY.md before modifying authentication, authorization, integrations or sensitive data handling.
4. Read docs/PROJECT-STATUS.md before beginning any development task.
5. Preserve existing working functionality.
6. Use the simplest maintainable implementation that satisfies the requirements.
7. Never introduce alternative branding without approval.
8. Never hardcode credentials or production data.
9. Never bypass authentication, authorization or database security policies.
10. Never expose production secrets or customer information.
11. Never implement fake marketplace connections.
12. Never add nonfunctional interface controls.
13. Never suppress errors merely to make tests pass.
14. Verify server-side permissions for every protected operation.
15. Preserve transactional inventory and financial integrity.
16. Test all modified functionality.
17. Verify desktop, tablet and mobile layouts.
18. Update documentation after completing a feature.
19. Disclose incomplete features, assumptions and known limitations.
20. Do not perform destructive operations without explicit approval.
21. Do not deploy to production without explicit approval.
22. Commit only reviewed and tested changes.
23. Stop and report critical security or data integrity issues.
24. Maintain a clean, modular and understandable codebase.
25. Treat security, accessibility and data accuracy as mandatory release requirements.
26. Follow a reuse-first development approach.
27. Before implementing any feature, search the entire repository for existing equivalent functionality.
28. Reuse existing functions, services, components, utilities, hooks, validation schemas, types and database models wherever appropriate.
29. Extend existing implementations before creating new ones.
30. Maintain a single authoritative implementation for each shared business rule.
31. Never duplicate business logic across the API, worker, frontend or marketplace adapters.
32. Never introduce unnecessary dependencies, wrappers, abstractions, files or database tables.
33. Follow DRY, KISS and YAGNI principles.
34. Do not introduce speculative functionality for unapproved future requirements.
35. Remove superseded and genuinely unused code after verifying dependencies.
36. Do not sacrifice security, readability, accessibility, data integrity or performance merely to reduce lines of code.
37. Introduce new code only when an existing implementation cannot reasonably satisfy the requirement.
38. Reuse centralized security, rate-limiting, logging, and queue infrastructure (`QueueService`, `SafeExceptionFilter`, `ThrottlerGuard`, `AuthGuard`, `RbacGuard`).
39. Verify actual financial calculations, mixed-rate GST math, and historical COGS with regression tests for every confirmed defect.
40. Never hide incomplete, skipped, or failed verification, and never claim CI-only scanners passed locally if not executed.
41. Apply these rules to every future phase automatically.

## Authoritative Project References

- Permanent agent rules: `AGENTS.md`
- Authoritative design system (v1.0): `docs/design.md`
- Master project development specification: `docs/MASTER-SPECIFICATION.md`
