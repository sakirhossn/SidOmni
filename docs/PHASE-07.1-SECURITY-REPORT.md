# SidOmni Phase 07.1 — Security Report

**Date:** 2026-12-16  
**Phase:** Phase 07.1 — Financial Accuracy, Reconciliation & Security Remediation

---

## 1. Security Controls Hardened & Verified

1. **Warehouse & Channel Authorization Across Finance & Settlements:**
   - `FinanceService.getFinancialOverview`, `getGstReport`, `exportGstCsv`, `getAnalytics`, `listSettlements`, `previewSettlement`, `importSettlement`, `resolveSettlementLine`, `reconcileSettlement`, and `correctSettlement` enforce `resolveAuthorizedLocationScope` and `assertAuthorizedLocation`.
   - Warehouse-restricted users (`ACCOUNTANT` / `OPS_MANAGER` scoped via `user_location_access`) are blocked (`403 Forbidden`) from querying or modifying unauthorized warehouse finances or settlements.
   - `channelAccountId` is validated against `organizationId`, active status (`status !== 'DISCONNECTED'`), and `platform === input.platform`.
2. **Database-Backed Financial Integrity & Anti-Tampering:**
   - `0016_phase07_1_remediation` adds `order_returns_org_refund_ref_uidx` (`UNIQUE (organization_id, refund_reference) WHERE refund_reference IS NOT NULL`) and `mkt_sett_lines_org_sett_tx_uidx` (`UNIQUE (organization_id, settlement_id, transaction_id) WHERE transaction_id IS NOT NULL`).
   - Settlement `fileHash` excludes `settlementRef`, blocking duplicate-content replay under renamed references.
   - Finalized (`RECONCILED`) settlements cannot be edited via `resolveSettlementLine` or `reconcileSettlement`; authorized adjustments require `POST /finance/settlements/:id/correct` (`@RequireRecentAuth()`) with a mandatory reason and `before`/`after` audit logging.
3. **Returns, Refunds & Credit Notes:**
   - Refund-vs-replacement mutual exclusion prevents double customer compensation.
   - Cumulative credit note checks and row locking (`FOR UPDATE`) prevent over-crediting.
   - `approveAndReceiveReturn` hashes full inspection payloads in `oms_idempotency_keys` and rejects duplicate/missing inspection items.
4. **CSV Formula Injection & Secret Hygiene:**
   - `exportGstCsv` sanitizes every cell via `sanitizeSpreadsheetCell`.
   - `pnpm security:audit` reports 0 high/critical vulnerabilities (1 low, 4 moderate).
   - `node scripts/check-secrets.mjs` flags only the gitignored `.env.local` file; zero secrets exist in tracked files or `SidOmni-phase07.1-review.zip`.
