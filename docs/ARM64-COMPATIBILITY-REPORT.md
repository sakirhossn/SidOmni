# SidOmni — ARM64 (`linux/arm64`) Compatibility Report

**Last Updated:** 2026-12-19  
**Baseline:** `c320c0ee0b60a6bd7892d2b532104aec347a5f49`  
**Verification Status:** **Static & Build-Config Verified · Live ARM64 Hardware Runtime `PENDING_ARM64_VERIFICATION`** *(Current build workstation is Windows `x86-64`; actual `linux/arm64` runtime execution must be verified on the target Ampere A1 VM)*

---

## 1. Component-by-Component ARM64 Audit

| Component | Package / Image | ARM64 Support | Notes |
|---|---|---|---|
| **Base Container OS** | `node:22-alpine` (`infrastructure/Dockerfile`) | Official `linux/arm64` | Multi-arch Alpine 3.x + Node.js 22 LTS. |
| **PostgreSQL** | `postgres:16-alpine` (`docker-compose.oracle.yml`) | Official `linux/arm64` | Native ARM64 PostgreSQL 16 server & `pg_dump`/`pg_restore`. |
| **Reverse Proxy** | `caddy:2.8-alpine` (`docker-compose.oracle.yml`) | Official `linux/arm64` | Native Go binary for `linux/arm64`. |
| **Prisma Client** | `@prisma/client` (`packages/database/prisma/schema.prisma`) | Configured (`linux-musl-arm64-openssl-3.0.x`) | Updated `binaryTargets = ["native", "linux-musl-openssl-3.0.x", "linux-musl-arm64-openssl-3.0.x"]` for both `amd64` and `arm64`. |
| **PDF Rendering** | `playwright-core` + Alpine `chromium` (`apk add chromium`) | Native `aarch64` Alpine pkg | `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` + `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium` avoids x86-64 browser downloads. |
| **File Processing & Queue** | `exceljs`, `pg-boss`, `jose`, `zod`, `bwip-js` | Pure JS/TS | Zero native C++ addon compilation required. |
| **Web / API / Worker** | Next.js 16, NestJS 11, TypeScript | Multi-arch Node.js | Existing `linux/amd64` path remains completely intact. |

---

## 2. Multi-Arch Build Command (`docker buildx`)

```bash
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  -f infrastructure/Dockerfile \
  -t sidomni-app:latest .
```

*(Note: Because no ARM64 host is provisioned in this environment, live container boot and Playwright PDF rendering on `linux/arm64` remain `PENDING_ARM64_VERIFICATION` until executed on an Ampere A1 instance.)*
