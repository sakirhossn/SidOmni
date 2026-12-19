'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { getIndianFinancialYear, hasPermission, type RoleCode } from '@sidomni/shared';
import { CheckCircle2, Download, Eye, FileSpreadsheet, IndianRupee, Landmark, Receipt, TrendingUp, Wallet } from 'lucide-react';
import { ActiveFilterBar, type ActiveFilterItem } from '@/components/ui/active-filter-bar';
import { formatInrFromPaise as formatInr, formatStatusLabel } from '@/lib/presentation';
import { apiFetch } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { BarComparisonChart } from '@/components/ui/charts';
import { KpiCard } from '@/components/ui/kpi-card';
import { PlatformBadge } from '@/components/ui/marketplace-card';
import { StatusIndicator } from '@/components/ui/badge';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { buildFilterSearchParams, parseSharedFilters } from '@/lib/url-filters';

type FinanceTab = 'overview' | 'settlements' | 'gst';

interface LocationItem {
  id: string;
  code: string;
  name: string;
}

interface ChannelAccountItem {
  id: string;
  platform: string;
  accountName: string;
  status: string;
}

interface FinanceOverviewResponse {
  disclaimer: string;
  summary: {
    totalOrders: number;
    grossSalesPaise: string;
    taxableSalesPaise?: string;
    gstTaxPaise?: string;
    posReceivedPaise: string;
    marketplaceSettledPaise: string;
    receivedPaymentsPaise: string;
    customerReceivablesPaise: string;
    confirmedSettlementReceivablesPaise?: string;
    estimatedUnsettledOrderReceivablesPaise?: string;
    marketplaceSettlementReceivablesPaise: string;
    supplierTotalInvoicedPaise: string;
    supplierPaidPaise: string;
    supplierPayablesPaise: string;
    creditNotesPaise: string;
    refundsTotalPaise: string;
    marketplaceFeesPaise: string;
  };
  pagination: {
    page: number;
    limit: number;
    salesTotal: number;
    purchasesTotal: number;
  };
  salesRegister: Array<{ id: string; orderNumber: string; channelCode: string; status: string; totalPaise: string }>;
  purchaseRegister: Array<{
    id: string;
    invoiceNumber: string;
    status: string;
    totalPaise: string;
    paidPaise: string;
    supplier?: { name: string } | null;
  }>;
}

interface SettlementLineRecord {
  id: string;
  transactionId?: string | null;
  externalOrderId: string;
  orderId?: string | null;
  externalSku?: string | null;
  transactionType: string;
  grossSalesPaise: string;
  netAmountPaise: string;
  matchStatus: string;
  discrepancyReason?: string | null;
}

interface SettlementRecord {
  id: string;
  platform: string;
  channelAccountId?: string | null;
  locationId?: string | null;
  settlementRef: string;
  settlementDate: string;
  grossSalesPaise: string;
  netSettlementPaise: string;
  actualPaidPaise: string;
  variancePaise: string;
  acceptedVariancePaise?: string;
  matchedCount: number;
  unmatchedCount: number;
  correctionCount?: number;
  status: string;
  notes?: string | null;
  lines?: SettlementLineRecord[];
}

interface SettlementListResponse {
  items: SettlementRecord[];
  meta: { page: number; limit: number; total: number; totalPages: number };
}

interface SettlementPreviewResponse {
  valid: boolean;
  previewToken?: string | null;
  warnings: string[];
  summary: {
    rowCount: number;
    matchedCount: number;
    unmatchedCount: number;
    ambiguousCount: number;
    grossSalesPaise: string;
    netSettlementPaise: string;
    actualPaidPaise: string;
    variancePaise: string;
  };
  lines: Array<{
    externalOrderId: string;
    orderId: string | null;
    matchStatus: string;
    discrepancyReason: string | null;
    netAmountPaise: string;
  }>;
}

interface GstReportResponse {
  financialYear: string;
  month: number | null;
  inputTaxCreditDisclaimer?: string;
  summary: {
    outputTaxablePaise: string;
    outputCgstPaise: string;
    outputSgstPaise: string;
    outputIgstPaise: string;
    creditNoteTaxablePaise?: string;
    creditNoteTaxPaise: string;
    netOutputTaxablePaise?: string;
    netOutputTaxPaise: string;
    inputPurchaseTaxPaise: string;
    recordedPurchaseTaxPaise?: string;
    tcsPaise: string;
    tdsPaise: string;
    invoiceCount: number;
    creditNoteCount: number;
  };
  hsnSummary: Array<{ hsnCode: string; taxablePaise: string; cgstPaise: string; sgstPaise: string; igstPaise: string }>;
  rateSummary: Array<{ gstRateBps: number; taxablePaise: string; totalTaxPaise: string }>;
}

// Uses shared Indian currency formatter from @/lib/presentation

function statusTone(s: string): 'success' | 'warning' | 'error' | 'neutral' {
  if (s === 'RECONCILED' || s === 'MATCHED' || s === 'MANUALLY_RECONCILED' || s === 'PAID' || s === 'DELIVERED') return 'success';
  if (s === 'DISCREPANCY' || s === 'UNMATCHED' || s === 'CANCELLED') return 'error';
  if (s === 'PENDING_RECONCILIATION' || s === 'PARTIAL' || s === 'UNPAID') return 'warning';
  return 'neutral';
}

const ctrlCls =
  'min-h-[44px] sm:min-h-[38px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[14px]';

const VALID_FINANCE_TABS = new Set<FinanceTab>(['overview', 'settlements', 'gst']);

function FinanceContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const filters = useMemo(() => parseSharedFilters(searchParams), [searchParams]);
  const rawTab = searchParams.get('tab') as FinanceTab | null;
  const tab: FinanceTab = rawTab && VALID_FINANCE_TABS.has(rawTab) ? rawTab : 'overview';
  const { from: fromDate, to: toDate, channelCode: channelFilter, locationId: locationFilter, page } = filters;

  const [role, setRole] = useState<RoleCode | null>(null);
  const [overview, setOverview] = useState<FinanceOverviewResponse | null>(null);
  const [settlements, setSettlements] = useState<SettlementRecord[]>([]);
  const [gstReport, setGstReport] = useState<GstReportResponse | null>(null);
  const [locations, setLocations] = useState<LocationItem[]>([]);
  const [channelAccounts, setChannelAccounts] = useState<ChannelAccountItem[]>([]);

  const updateFilters = useCallback(
    (patch: Record<string, string | number | undefined | null>, resetPage = true) => {
      const next = buildFilterSearchParams(new URLSearchParams(searchParams.toString()), patch, { resetPage });
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  // GST filters
  const [fy, setFy] = useState<string>(() => getIndianFinancialYear());
  const [month, setMonth] = useState<string>('');

  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Settlement import & preview form
  const requestedSettlementPlatform = (searchParams.get('platform') ?? filters.channelCode).toUpperCase();
  const initialSettlementPlatform: 'AMAZON' | 'FLIPKART' | 'MEESHO' =
    requestedSettlementPlatform === 'FLIPKART' || requestedSettlementPlatform === 'MEESHO'
      ? requestedSettlementPlatform
      : 'AMAZON';
  const [platform, setPlatform] = useState<'AMAZON' | 'FLIPKART' | 'MEESHO'>(initialSettlementPlatform);

  useEffect(() => {
    if (
      requestedSettlementPlatform === 'AMAZON' ||
      requestedSettlementPlatform === 'FLIPKART' ||
      requestedSettlementPlatform === 'MEESHO'
    ) {
      setPlatform(requestedSettlementPlatform);
    }
  }, [requestedSettlementPlatform]);
  const [channelAccountId, setChannelAccountId] = useState('');
  const [settlementLocationId, setSettlementLocationId] = useState('');
  const [settlementRef, setSettlementRef] = useState('');
  const [settlementDate, setSettlementDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [actualPaidInr, setActualPaidInr] = useState('0.00');
  const [settlementFileName, setSettlementFileName] = useState('');
  const [settlementBase64, setSettlementBase64] = useState('');
  const [preview, setPreview] = useState<SettlementPreviewResponse | null>(null);

  // Active settlement detail / resolution / reconciliation / correction
  const [selectedSettlementId, setSelectedSettlementId] = useState<string | null>(null);
  const [lineOrderInputs, setLineOrderInputs] = useState<Record<string, string>>({});
  const [lineReasonInputs, setLineReasonInputs] = useState<Record<string, string>>({});
  const [reconcilePaidInr, setReconcilePaidInr] = useState('');
  const [reconcileNotes, setReconcileNotes] = useState('');
  const [acceptVariance, setAcceptVariance] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const ovQs = new URLSearchParams({ page: String(page), limit: '50' });
      if (fromDate) ovQs.set('from', fromDate);
      if (toDate) ovQs.set('to', toDate);
      if (channelFilter) ovQs.set('channelCode', channelFilter);
      if (locationFilter) ovQs.set('locationId', locationFilter);

      const gstQs = new URLSearchParams({ financialYear: fy });
      if (month) gstQs.set('month', month);
      if (locationFilter) gstQs.set('locationId', locationFilter);

      const settQs = new URLSearchParams({ page: '1', limit: '50' });
      if (locationFilter) settQs.set('locationId', locationFilter);

      const [me, ov, setList, gst, locs, accs] = await Promise.all([
        apiFetch<{ role: RoleCode | null }>('/auth/me').catch(() => ({ role: null })),
        apiFetch<FinanceOverviewResponse>(`/finance/overview?${ovQs.toString()}`),
        apiFetch<SettlementListResponse | SettlementRecord[]>(`/finance/settlements?${settQs.toString()}`),
        apiFetch<GstReportResponse>(`/finance/gst?${gstQs.toString()}`),
        apiFetch<{ data?: LocationItem[] } | LocationItem[]>('/locations').catch(() => []),
        apiFetch<ChannelAccountItem[]>('/finance/channel-accounts').catch(() => []),
      ]);
      if (me.role) setRole(me.role);
      setOverview(ov);
      setSettlements(Array.isArray(setList) ? setList : setList.items);
      setGstReport(gst);
      setLocations(Array.isArray(locs) ? locs : (locs.data ?? []));
      setChannelAccounts(Array.isArray(accs) ? accs : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load finance workspace');
    } finally {
      setLoading(false);
    }
  }, [page, fromDate, toDate, channelFilter, locationFilter, fy, month]);

  useEffect(() => {
    void load();
  }, [load]);

  const canReconcile = role ? hasPermission(role, 'refund:approve') || hasPermission(role, 'purchasing:approve') : false;
  const canExport = role ? hasPermission(role, 'export:financial') : false;
  const platformAccounts = channelAccounts.filter((a) => a.platform === platform);
  const selectedSettlement = settlements.find((s) => s.id === selectedSettlementId) ?? null;

  if (loading && !overview) return <LoadingSkeleton rows={6} />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Finance, Settlements &amp; GST</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Operational sales &amp; purchase registers, customer &amp; marketplace receivables, payables, settlement reconciliation, and India GST summaries.
        </p>
      </div>

      {overview?.disclaimer && (
        <div role="note" className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)] px-4 py-2.5 text-[12px] text-[var(--color-muted-foreground)]">
          {overview.disclaimer}
        </div>
      )}

      {error && <ErrorState message={error} onRetry={() => void load()} />}
      {statusMsg && (
        <div role="status" className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-2.5 text-[13px] text-[var(--color-foreground)]">
          {statusMsg}
        </div>
      )}

      <div className="space-y-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
          <input type="date" aria-label="From Date (IST)" className={ctrlCls} value={fromDate} onChange={(e) => updateFilters({ from: e.target.value })} />
          <input type="date" aria-label="To Date (IST)" className={ctrlCls} value={toDate} onChange={(e) => updateFilters({ to: e.target.value })} />
          <select aria-label="Channel Filter" className={ctrlCls} value={channelFilter} onChange={(e) => updateFilters({ channelCode: e.target.value })}>
            <option value="">All Channels</option>
            <option value="AMAZON">Amazon</option>
            <option value="FLIPKART">Flipkart</option>
            <option value="MEESHO">Meesho</option>
            <option value="LOCAL_SHOP">Local Shop (POS)</option>
            <option value="DIRECT">Direct</option>
            <option value="WHOLESALE">Wholesale</option>
          </select>
          <select aria-label="Warehouse Filter" className={ctrlCls} value={locationFilter} onChange={(e) => updateFilters({ locationId: e.target.value })}>
            <option value="">All Authorized Locations</option>
            {locations.map((loc) => (
              <option key={loc.id} value={loc.id}>{loc.code} — {loc.name}</option>
            ))}
          </select>
          <Button variant="secondary" onClick={() => router.replace(pathname, { scroll: false })}>
            Reset Filters
          </Button>
        </div>
        {(() => {
          const items: ActiveFilterItem[] = [];
          if (fromDate) items.push({ key: 'from', label: 'From', value: fromDate, onRemove: () => updateFilters({ from: '' }) });
          if (toDate) items.push({ key: 'to', label: 'To', value: toDate, onRemove: () => updateFilters({ to: '' }) });
          if (channelFilter) items.push({ key: 'channelCode', label: 'Channel', value: formatStatusLabel(channelFilter), onRemove: () => updateFilters({ channelCode: '' }) });
          if (locationFilter) {
            const loc = locations.find((l) => l.id === locationFilter);
            items.push({ key: 'locationId', label: 'Location', value: loc ? `${loc.code} — ${loc.name}` : locationFilter.slice(0, 8), onRemove: () => updateFilters({ locationId: '' }) });
          }
          return <ActiveFilterBar items={items} onResetAll={() => router.replace(pathname, { scroll: false })} />;
        })()}
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Finance sections">
        <Button variant={tab === 'overview' ? 'primary' : 'secondary'} role="tab" aria-selected={tab === 'overview'} onClick={() => updateFilters({ tab: 'overview' }, false)}>
          <IndianRupee className="h-4 w-4" aria-hidden="true" />
          Overview &amp; Registers
        </Button>
        <Button variant={tab === 'settlements' ? 'primary' : 'secondary'} role="tab" aria-selected={tab === 'settlements'} onClick={() => updateFilters({ tab: 'settlements' }, false)}>
          <Landmark className="h-4 w-4" aria-hidden="true" />
          Marketplace Settlements ({settlements.length})
        </Button>
        <Button variant={tab === 'gst' ? 'primary' : 'secondary'} role="tab" aria-selected={tab === 'gst'} onClick={() => updateFilters({ tab: 'gst' }, false)}>
          <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
          India GST Reporting
        </Button>
      </div>

      {tab === 'overview' && overview && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            <KpiCard
              label={`Gross Sales (Incl. GST · ${String(overview.summary.totalOrders)})`}
              value={formatInr(overview.summary.grossSalesPaise)}
              icon={IndianRupee}
              subtext={`Taxable: ${formatInr(overview.summary.taxableSalesPaise ?? '0')} · GST: ${formatInr(overview.summary.gstTaxPaise ?? '0')}`}
            />
            <KpiCard
              label="Customer Receivables"
              value={formatInr(overview.summary.customerReceivablesPaise)}
              icon={Receipt}
              tone="info"
              subtext="Direct / POS open balances"
            />
            <KpiCard
              label="Est. Unsettled Receivables"
              value={formatInr(overview.summary.estimatedUnsettledOrderReceivablesPaise ?? overview.summary.marketplaceSettlementReceivablesPaise)}
              icon={Wallet}
              tone="warning"
              subtext={`Confirmed settlements: ${formatInr(overview.summary.confirmedSettlementReceivablesPaise ?? '0')}`}
            />
            <KpiCard
              label="Supplier Payables"
              value={formatInr(overview.summary.supplierPayablesPaise)}
              icon={Landmark}
              subtext={locationFilter ? 'Location-scoped' : 'Org-wide (not channel-filtered)'}
            />
            <KpiCard
              label="Marketplace Fees"
              value={formatInr(overview.summary.marketplaceFeesPaise)}
              icon={TrendingUp}
              subtext={`Credit notes: ${formatInr(overview.summary.creditNotesPaise)}`}
            />
          </div>

          <Card>
            <h2 className="mb-3 text-[16px] font-semibold">Operational Financial Summary</h2>
            <BarComparisonChart
              items={[
                {
                  label: 'Gross Sales (Incl. GST)',
                  value: Math.max(0, Number(overview.summary.grossSalesPaise)),
                  formattedValue: formatInr(overview.summary.grossSalesPaise),
                },
                {
                  label: 'Taxable Sales (Excl. GST)',
                  value: Math.max(0, Number(overview.summary.taxableSalesPaise ?? '0')),
                  formattedValue: formatInr(overview.summary.taxableSalesPaise ?? '0'),
                },
                {
                  label: 'Marketplace Settled',
                  value: Math.max(0, Number(overview.summary.marketplaceSettledPaise)),
                  formattedValue: formatInr(overview.summary.marketplaceSettledPaise),
                },
                {
                  label: 'Supplier Payables',
                  value: Math.max(0, Number(overview.summary.supplierPayablesPaise)),
                  formattedValue: formatInr(overview.summary.supplierPayablesPaise),
                },
              ]}
            />
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="min-w-0">
              <h2 className="mb-3 text-[16px] font-semibold">Sales Register ({overview.pagination.salesTotal})</h2>
              {overview.salesRegister.length === 0 ? (
                <EmptyState title="No sales in period" description="Orders in selected filters appear here." />
              ) : (
                <DataTableWrapper label="Sales Register">
                    <thead className="border-b border-[var(--color-border)] bg-[var(--color-surface-secondary)]">
                      <tr>
                        <TableHeadCell>Order</TableHeadCell>
                        <TableHeadCell>Channel</TableHeadCell>
                        <TableHeadCell>Status</TableHeadCell>
                        <TableHeadCell numeric>Total</TableHeadCell>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border)]">
                      {overview.salesRegister.map((o) => (
                        <tr key={o.id}>
                          <TableCell mono>{o.orderNumber}</TableCell>
                          <TableCell><PlatformBadge platform={o.channelCode} /></TableCell>
                          <TableCell><StatusIndicator tone={statusTone(o.status)} label={o.status} /></TableCell>
                          <TableCell numeric mono>{formatInr(o.totalPaise)}</TableCell>
                        </tr>
                      ))}
                    </tbody>
                </DataTableWrapper>
              )}
            </Card>

            <Card className="min-w-0">
              <h2 className="mb-3 text-[16px] font-semibold">Purchase Register ({overview.pagination.purchasesTotal})</h2>
              {overview.purchaseRegister.length === 0 ? (
                <EmptyState title="No supplier invoices" description="Recorded supplier invoices appear here." />
              ) : (
                <DataTableWrapper label="Purchase Register">
                    <thead className="border-b border-[var(--color-border)] bg-[var(--color-surface-secondary)]">
                      <tr>
                        <TableHeadCell>Invoice</TableHeadCell>
                        <TableHeadCell>Supplier</TableHeadCell>
                        <TableHeadCell>Status</TableHeadCell>
                        <TableHeadCell numeric>Balance</TableHeadCell>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border)]">
                      {overview.purchaseRegister.map((inv) => {
                        const bal = BigInt(inv.totalPaise) - BigInt(inv.paidPaise);
                        return (
                          <tr key={inv.id}>
                            <TableCell mono>{inv.invoiceNumber}</TableCell>
                            <TableCell>{inv.supplier?.name ?? '—'}</TableCell>
                            <TableCell><StatusIndicator tone={statusTone(inv.status)} label={inv.status} /></TableCell>
                            <TableCell numeric mono>{formatInr(bal)}</TableCell>
                          </tr>
                        );
                      })}
                    </tbody>
                </DataTableWrapper>
              )}
            </Card>
          </div>
        </div>
      )}

      {tab === 'settlements' && (
        <div className="space-y-6">
          {canReconcile && (
            <Card>
              <h2 className="mb-1 text-[16px] font-semibold">Upload, Validate &amp; Import Marketplace Settlement</h2>
              <p className="mb-4 text-[13px] text-[var(--color-muted-foreground)]">
                Upload a marketplace settlement CSV or XLSX file, run validation preview, and verify matched orders and fees before importing.
              </p>
              <div className="mb-4 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)] px-3 py-2 text-[12px] text-[var(--color-muted-foreground)]">
                <strong className="text-[var(--color-foreground)]">{formatStatusLabel(platform)} Settlement Guidance:</strong>{' '}
                {platform === 'AMAZON'
                  ? 'Original Marketplace Export: Amazon Seller Central Settlement Report (V2). Normalize or map your export into SidOmni’s required columns (external_order_id as Amazon Order ID, gross_sales_inr, commission_inr, shipping_fee_inr, collection_fee_inr, tcs_inr, tds_inr) using the Amazon template below.'
                  : platform === 'FLIPKART'
                    ? 'Original Marketplace Export: Flipkart Seller Hub Settlement Sheet. Normalize or map your export into SidOmni’s required columns (external_order_id as Flipkart Order ID e.g. OD..., gross_sales_inr, commission_inr, shipping_fee_inr, collection_fee_inr, tcs_inr, tds_inr) using the Flipkart template below.'
                    : 'Original Marketplace Export: Meesho Supplier Panel Payment / Settlement Sheet. Normalize or map your export into SidOmni’s required columns (external_order_id as Sub Order No e.g. MSH-SUB-..., gross_sales_inr, shipping_fee_inr, tcs_inr, tds_inr) using the Meesho template below. Note: unverified raw portal exports must be mapped to these normalized columns before preview.'}
              </div>
              <form
                className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!preview || !preview.valid || !preview.previewToken) {
                    setError('Please upload a settlement file and pass Preview & Validate before importing.');
                    return;
                  }
                  setBusyKey('imp-set');
                  setError(null);
                  setStatusMsg(null);
                  const actualPaidPaise = Math.round(Number(actualPaidInr || '0') * 100);
                  void apiFetch('/finance/settlements/import', {
                    method: 'POST',
                    body: JSON.stringify({
                      platform,
                      ...(channelAccountId ? { channelAccountId } : {}),
                      ...(settlementLocationId ? { locationId: settlementLocationId } : {}),
                      settlementRef,
                      settlementDate,
                      actualPaidPaise,
                      fileName: settlementFileName,
                      base64Data: settlementBase64,
                      previewToken: preview.previewToken,
                    }),
                  })
                    .then(() => {
                      setStatusMsg(`Settlement ${settlementRef} imported.`);
                      setSettlementRef('');
                      setSettlementFileName('');
                      setSettlementBase64('');
                      setPreview(null);
                      return load();
                    })
                    .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Settlement import failed'))
                    .finally(() => setBusyKey(null));
                }}
              >
                <div>
                  <label htmlFor="set-platform" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                    Platform <span className="text-[var(--color-error)]">*</span>
                  </label>
                  <select
                    id="set-platform"
                    className={ctrlCls}
                    value={platform}
                    onChange={(e) => {
                      setPlatform(e.target.value as 'AMAZON' | 'FLIPKART' | 'MEESHO');
                      setChannelAccountId('');
                      setPreview(null);
                    }}
                  >
                    <option value="AMAZON">Amazon</option>
                    <option value="FLIPKART">Flipkart</option>
                    <option value="MEESHO">Meesho</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="set-account" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                    Seller Account
                  </label>
                  <select id="set-account" className={ctrlCls} value={channelAccountId} onChange={(e) => { setChannelAccountId(e.target.value); setPreview(null); }}>
                    <option value="">All Seller Accounts</option>
                    {platformAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>{acc.accountName}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="set-warehouse" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                    Settlement Warehouse
                  </label>
                  <select id="set-warehouse" className={ctrlCls} value={settlementLocationId} onChange={(e) => { setSettlementLocationId(e.target.value); setPreview(null); }}>
                    <option value="">All / Org-Wide</option>
                    {locations.map((loc) => (
                      <option key={loc.id} value={loc.id}>{loc.code} — {loc.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="set-ref" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                    Settlement Reference # <span className="text-[var(--color-error)]">*</span>
                  </label>
                  <input id="set-ref" className={ctrlCls} placeholder="e.g. AMZ-SET-2026-01" value={settlementRef} onChange={(e) => { setSettlementRef(e.target.value); setPreview(null); }} required />
                </div>
                <div>
                  <label htmlFor="set-date" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                    Settlement Date <span className="text-[var(--color-error)]">*</span>
                  </label>
                  <input id="set-date" className={ctrlCls} type="date" value={settlementDate} onChange={(e) => { setSettlementDate(e.target.value); setPreview(null); }} required />
                </div>
                <div>
                  <label htmlFor="set-paid" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                    Actual Bank Payout (₹) <span className="text-[var(--color-error)]">*</span>
                  </label>
                  <input id="set-paid" className={ctrlCls} type="number" step="0.01" placeholder="0.00" value={actualPaidInr} onChange={(e) => { setActualPaidInr(e.target.value); setPreview(null); }} required />
                </div>
                <div className="sm:col-span-2 lg:col-span-3 rounded-[8px] border border-dashed border-[var(--color-border)] bg-[var(--color-surface-secondary)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <label htmlFor="settlement-file-input" className="block text-[13px] font-medium">
                        Settlement File (CSV or XLSX) <span className="text-[var(--color-error)]">*</span>
                      </label>
                      <p className="mt-0.5 text-[12px] text-[var(--color-muted-foreground)]">
                        {settlementFileName
                          ? `Selected: ${settlementFileName}`
                          : 'Required columns: external_order_id, gross_sales_inr, commission_inr, shipping_fee_inr, collection_fee_inr, ad_deduction_inr, refund_deduction_inr, tcs_inr, tds_inr'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busyKey !== null}
                        onClick={() => {
                          setBusyKey('tpl-csv');
                          setError(null);
                          void apiFetch<{ fileName: string; csv?: string }>(
                            `/finance/settlements/template?platform=${platform}&format=csv`,
                          )
                            .then((res) => {
                              const blob = new Blob([res.csv ?? ''], { type: 'text/csv;charset=utf-8' });
                              const url = URL.createObjectURL(blob);
                              const a = document.createElement('a');
                              a.href = url;
                              a.download = res.fileName;
                              a.click();
                              URL.revokeObjectURL(url);
                            })
                            .catch((err: unknown) => setError(err instanceof Error ? err.message : 'CSV template download failed'))
                            .finally(() => setBusyKey(null));
                        }}
                      >
                        Download {formatStatusLabel(platform)} CSV Template
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busyKey !== null}
                        onClick={() => {
                          setBusyKey('tpl-xlsx');
                          setError(null);
                          void apiFetch<{ fileName: string; base64Data?: string; mimeType?: string }>(
                            `/finance/settlements/template?platform=${platform}&format=xlsx`,
                          )
                            .then((res) => {
                              if (!res.base64Data) throw new Error('Missing XLSX template');
                              const bin = atob(res.base64Data);
                              const bytes = new Uint8Array(bin.length);
                              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                              const blob = new Blob([bytes], {
                                type: res.mimeType ?? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                              });
                              const url = URL.createObjectURL(blob);
                              const a = document.createElement('a');
                              a.href = url;
                              a.download = res.fileName;
                              a.click();
                              URL.revokeObjectURL(url);
                            })
                            .catch((err: unknown) => setError(err instanceof Error ? err.message : 'XLSX template download failed'))
                            .finally(() => setBusyKey(null));
                        }}
                      >
                        Download {formatStatusLabel(platform)} XLSX Template
                      </Button>
                      <label className="inline-flex h-9 cursor-pointer items-center rounded-[8px] bg-[var(--color-primary)] px-3 text-[12px] font-medium text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)]">
                        <span>{settlementFileName ? 'Change File' : 'Choose CSV / XLSX'}</span>
                        <input
                          id="settlement-file-input"
                          type="file"
                          accept=".csv,.xlsx"
                          className="sr-only"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (!file) return;
                            setError(null);
                            setPreview(null);
                            setSettlementFileName(file.name);
                            const reader = new FileReader();
                            reader.onload = () => {
                              setSettlementBase64(typeof reader.result === 'string' ? reader.result : '');
                            };
                            reader.readAsDataURL(file);
                          }}
                        />
                      </label>
                    </div>
                  </div>
                </div>
                <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busyKey === 'prev-set' || !settlementBase64 || !settlementRef.trim()}
                    onClick={() => {
                      setBusyKey('prev-set');
                      setError(null);
                      const actualPaidPaise = Math.round(Number(actualPaidInr || '0') * 100);
                      void apiFetch<SettlementPreviewResponse>('/finance/settlements/preview', {
                        method: 'POST',
                        body: JSON.stringify({
                          platform,
                          ...(channelAccountId ? { channelAccountId } : {}),
                          ...(settlementLocationId ? { locationId: settlementLocationId } : {}),
                          settlementRef,
                          settlementDate,
                          actualPaidPaise,
                          fileName: settlementFileName,
                          base64Data: settlementBase64,
                        }),
                      })
                        .then((res) => setPreview(res))
                        .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Preview failed'))
                        .finally(() => setBusyKey(null));
                    }}
                  >
                    <Eye className="h-4 w-4" aria-hidden="true" />
                    {busyKey === 'prev-set' ? 'Validating File...' : 'Preview & Validate'}
                  </Button>
                  <Button type="submit" disabled={busyKey === 'imp-set' || !preview || !preview.valid}>
                    {busyKey === 'imp-set' ? 'Importing...' : 'Confirm & Import Settlement'}
                  </Button>
                </div>
              </form>

              {preview && (
                <div className="mt-4 space-y-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)] p-4 text-[13px]">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
                    <span>
                      Validation Preview: {preview.summary.rowCount} row(s) · Matched: {preview.summary.matchedCount} · Unmatched: {preview.summary.unmatchedCount} · Ambiguous: {preview.summary.ambiguousCount}
                    </span>
                    <span className="font-mono tabular-nums">
                      Gross {formatInr(preview.summary.grossSalesPaise)} | Expected Net {formatInr(preview.summary.netSettlementPaise)} | Variance {formatInr(preview.summary.variancePaise)}
                    </span>
                  </div>
                  {preview.warnings.length > 0 && (
                    <ul className="list-disc pl-5 text-[12px] text-[var(--color-warning)]">
                      {preview.warnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  )}
                  {preview.lines.length > 0 && (
                    <DataTableWrapper label="Settlement preview lines">
                      <thead>
                        <tr>
                          <TableHeadCell>External Order ID</TableHeadCell>
                          <TableHeadCell>Match Status</TableHeadCell>
                          <TableHeadCell numeric>Net Amount</TableHeadCell>
                          <TableHeadCell>Notes / Discrepancy</TableHeadCell>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.lines.slice(0, 25).map((ln, idx) => (
                          <tr key={`${ln.externalOrderId}-${String(idx)}`}>
                            <TableCell mono>{ln.externalOrderId}</TableCell>
                            <TableCell>
                              <StatusIndicator tone={statusTone(ln.matchStatus)} label={formatStatusLabel(ln.matchStatus)} />
                            </TableCell>
                            <TableCell numeric mono>{formatInr(ln.netAmountPaise)}</TableCell>
                            <TableCell>{ln.discrepancyReason ?? '—'}</TableCell>
                          </tr>
                        ))}
                      </tbody>
                    </DataTableWrapper>
                  )}
                </div>
              )}
            </Card>
          )}

          <Card>
            <h2 className="mb-3 text-[16px] font-semibold">Settlement History</h2>
            {settlements.length === 0 ? (
              <EmptyState title="No settlements imported" description="Import Amazon, Flipkart, or Meesho CSV statements above." />
            ) : (
              <DataTableWrapper label="Settlement History">
                  <thead className="border-b border-[var(--color-border)] bg-[var(--color-surface-secondary)]">
                    <tr>
                      <TableHeadCell>Platform</TableHeadCell>
                      <TableHeadCell>Reference</TableHeadCell>
                      <TableHeadCell>Status</TableHeadCell>
                      <TableHeadCell numeric>Expected Net</TableHeadCell>
                      <TableHeadCell numeric>Actual Paid</TableHeadCell>
                      <TableHeadCell numeric>Variance</TableHeadCell>
                      <TableHeadCell>Actions</TableHeadCell>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border)]">
                    {settlements.map((s) => (
                      <tr key={s.id}>
                        <TableCell>{s.platform}</TableCell>
                        <TableCell mono>{s.settlementRef}</TableCell>
                        <TableCell><StatusIndicator tone={statusTone(s.status)} label={s.status} /></TableCell>
                        <TableCell numeric mono>{formatInr(s.netSettlementPaise)}</TableCell>
                        <TableCell numeric mono>{formatInr(s.actualPaidPaise)}</TableCell>
                        <TableCell numeric mono>{formatInr(s.variancePaise)}</TableCell>
                        <TableCell>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              setSelectedSettlementId(selectedSettlementId === s.id ? null : s.id);
                              setReconcilePaidInr((Number(s.actualPaidPaise) / 100).toFixed(2));
                              setReconcileNotes(s.notes ?? '');
                              setAcceptVariance(false);
                            }}
                          >
                            {selectedSettlementId === s.id ? 'Close' : 'Inspect'}
                          </Button>
                        </TableCell>
                      </tr>
                    ))}
                  </tbody>
              </DataTableWrapper>
            )}
          </Card>

          {selectedSettlement && (
            <Card>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[16px] font-semibold">
                  Settlement {selectedSettlement.settlementRef} ({selectedSettlement.platform})
                </h3>
                <StatusIndicator tone={statusTone(selectedSettlement.status)} label={selectedSettlement.status} />
              </div>
              <DataTableWrapper label="Settlement Lines">
                  <thead className="border-b border-[var(--color-border)] bg-[var(--color-surface-secondary)]">
                    <tr>
                      <TableHeadCell>External Order ID</TableHeadCell>
                      <TableHeadCell>Match</TableHeadCell>
                      <TableHeadCell numeric>Net Amount</TableHeadCell>
                      <TableHeadCell>Manual Resolution</TableHeadCell>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border)]">
                    {(selectedSettlement.lines ?? []).map((ln) => (
                      <tr key={ln.id}>
                        <TableCell mono>
                          {ln.externalOrderId}
                          {ln.discrepancyReason && <div className="text-[11px] text-[var(--color-muted-foreground)]">{ln.discrepancyReason}</div>}
                        </TableCell>
                        <TableCell><StatusIndicator tone={statusTone(ln.matchStatus)} label={ln.matchStatus} /></TableCell>
                        <TableCell numeric mono>{formatInr(ln.netAmountPaise)}</TableCell>
                        <TableCell>
                          {ln.matchStatus === 'UNMATCHED' && selectedSettlement.status !== 'RECONCILED' && canReconcile ? (
                            <div className="flex flex-wrap gap-2">
                              <input
                                className="w-44 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-[12px]"
                                aria-label={`Order UUID for ${ln.externalOrderId}`}
                                placeholder="Order UUID (optional)"
                                value={lineOrderInputs[ln.id] ?? ''}
                                onChange={(e) => setLineOrderInputs((p) => ({ ...p, [ln.id]: e.target.value }))}
                              />
                              <input
                                className="w-44 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-[12px]"
                                aria-label={`Discrepancy reason for ${ln.externalOrderId}`}
                                placeholder="Discrepancy reason"
                                value={lineReasonInputs[ln.id] ?? ''}
                                onChange={(e) => setLineReasonInputs((p) => ({ ...p, [ln.id]: e.target.value }))}
                              />
                              <Button
                                size="sm"
                                disabled={busyKey === `res-${ln.id}`}
                                onClick={() => {
                                  setBusyKey(`res-${ln.id}`);
                                  setError(null);
                                  void apiFetch(`/finance/settlements/lines/${ln.id}/resolve`, {
                                    method: 'POST',
                                    body: JSON.stringify({
                                      ...(lineOrderInputs[ln.id]?.trim() ? { orderId: lineOrderInputs[ln.id]?.trim() } : {}),
                                      ...(lineReasonInputs[ln.id]?.trim() ? { discrepancyReason: lineReasonInputs[ln.id]?.trim() } : {}),
                                    }),
                                  })
                                    .then(() => {
                                      setStatusMsg(`Line ${ln.externalOrderId} resolved.`);
                                      return load();
                                    })
                                    .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Line resolution failed'))
                                    .finally(() => setBusyKey(null));
                                }}
                              >
                                Resolve
                              </Button>
                            </div>
                          ) : (
                            <span className="text-[12px] text-[var(--color-muted-foreground)]">{ln.orderId ? `Order ${ln.orderId.slice(0, 8)}` : '—'}</span>
                          )}
                        </TableCell>
                      </tr>
                    ))}
                  </tbody>
              </DataTableWrapper>

              {canReconcile && (
                <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-[var(--color-border)] pt-4">
                  <div className="w-40">
                    <label className="mb-1 block text-[12px] text-[var(--color-muted-foreground)]">Actual Paid (₹)</label>
                    <input className={ctrlCls} aria-label="Reconcile Actual Paid (INR)" type="number" step="0.01" value={reconcilePaidInr} onChange={(e) => setReconcilePaidInr(e.target.value)} />
                  </div>
                  <div className="min-w-[220px] flex-1">
                    <label className="mb-1 block text-[12px] text-[var(--color-muted-foreground)]">
                      {selectedSettlement.status === 'RECONCILED' ? 'Audited Correction Reason' : 'Reconciliation / Discrepancy Note'}
                    </label>
                    <input className={ctrlCls} aria-label="Reconciliation Note or Reason" value={reconcileNotes} onChange={(e) => setReconcileNotes(e.target.value)} placeholder="Enter note or reason..." />
                  </div>
                  {selectedSettlement.status !== 'RECONCILED' &&
                    Math.round(Number(reconcilePaidInr || '0') * 100) !== Number(selectedSettlement.netSettlementPaise) && (
                      <label className="flex items-center gap-2 text-[13px] text-[var(--color-foreground)]">
                        <input
                          type="checkbox"
                          className="h-4 w-4 rounded border-[var(--color-border)] accent-[var(--color-primary)]"
                          checked={acceptVariance}
                          onChange={(e) => setAcceptVariance(e.target.checked)}
                        />
                        <span>Accept non-zero variance</span>
                      </label>
                    )}
                  {selectedSettlement.status !== 'RECONCILED' ? (
                    <Button
                      disabled={
                        busyKey === 'rec-set' ||
                        selectedSettlement.unmatchedCount > 0 ||
                        (Math.round(Number(reconcilePaidInr || '0') * 100) !== Number(selectedSettlement.netSettlementPaise) &&
                          (!acceptVariance || !reconcileNotes.trim()))
                      }
                      onClick={() => {
                        setBusyKey('rec-set');
                        setError(null);
                        void apiFetch(`/finance/settlements/${selectedSettlement.id}/reconcile`, {
                          method: 'POST',
                          body: JSON.stringify({
                            actualPaidPaise: Math.round(Number(reconcilePaidInr || '0') * 100),
                            acceptVariance,
                            notes: reconcileNotes,
                          }),
                        })
                          .then(() => {
                            setStatusMsg(`Settlement ${selectedSettlement.settlementRef} reconciled.`);
                            return load();
                          })
                          .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Reconciliation failed'))
                          .finally(() => setBusyKey(null));
                      }}
                    >
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Finalize Reconciliation
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      disabled={busyKey === 'corr-set' || reconcileNotes.trim().length < 5}
                      onClick={() => {
                        setBusyKey('corr-set');
                        setError(null);
                        void apiFetch(`/finance/settlements/${selectedSettlement.id}/correct`, {
                          method: 'POST',
                          body: JSON.stringify({
                            actualPaidPaise: Math.round(Number(reconcilePaidInr || '0') * 100),
                            reason: reconcileNotes,
                          }),
                        })
                          .then(() => {
                            setStatusMsg(`Audited correction applied to ${selectedSettlement.settlementRef}.`);
                            return load();
                          })
                          .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Correction failed'))
                          .finally(() => setBusyKey(null));
                      }}
                    >
                      Apply Audited Correction
                    </Button>
                  )}
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {tab === 'gst' && gstReport && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-3">
            <input className="w-32 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[14px]" aria-label="Financial Year" value={fy} onChange={(e) => setFy(e.target.value)} />
            <select className="w-40 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[14px]" aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)}>
              <option value="">Full FY</option>
              {[4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3].map((m) => (
                <option key={m} value={String(m)}>Month {m}</option>
              ))}
            </select>
            {canExport && (
              <Button
                variant="secondary"
                onClick={() => {
                  const qs = new URLSearchParams({ financialYear: fy });
                  if (month) qs.set('month', month);
                  if (locationFilter) qs.set('locationId', locationFilter);
                  void apiFetch<string>(`/finance/gst/export?${qs.toString()}`)
                    .then((csv) => {
                      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `sidomni-gst-${fy}${month ? `-m${month}` : ''}.csv`;
                      a.click();
                      URL.revokeObjectURL(url);
                    })
                    .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Export failed'));
                }}
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                Export HSN CSV
              </Button>
            )}
          </div>

          {gstReport.inputTaxCreditDisclaimer && (
            <div role="note" className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)] px-4 py-2 text-[12px] text-[var(--color-muted-foreground)]">
              {gstReport.inputTaxCreditDisclaimer}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Card>
              <div className="text-[12px] text-[var(--color-muted-foreground)]">Output Taxable ({gstReport.summary.invoiceCount} inv)</div>
              <div className="mt-1 font-mono text-[20px] font-semibold tabular-nums">{formatInr(gstReport.summary.outputTaxablePaise)}</div>
            </Card>
            <Card>
              <div className="text-[12px] text-[var(--color-muted-foreground)]">Net Output GST</div>
              <div className="mt-1 font-mono text-[20px] font-semibold tabular-nums">{formatInr(gstReport.summary.netOutputTaxPaise)}</div>
            </Card>
            <Card>
              <div className="text-[12px] text-[var(--color-muted-foreground)]">Recorded Purchase Tax (Unverified ITC)</div>
              <div className="mt-1 font-mono text-[20px] font-semibold tabular-nums">{formatInr(gstReport.summary.inputPurchaseTaxPaise)}</div>
            </Card>
            <Card>
              <div className="text-[12px] text-[var(--color-muted-foreground)]">TCS / TDS Deducted</div>
              <div className="mt-1 font-mono text-[20px] font-semibold tabular-nums">
                {formatInr(gstReport.summary.tcsPaise)} / {formatInr(gstReport.summary.tdsPaise)}
              </div>
            </Card>
          </div>

          <Card>
            <h2 className="mb-3 text-[16px] font-semibold">HSN-Wise GST Summary</h2>
            {gstReport.hsnSummary.length === 0 ? (
              <EmptyState title="No HSN activity" description="Issued invoices and credit notes in this period appear here." />
            ) : (
              <DataTableWrapper label="HSN-Wise GST Summary">
                  <thead className="border-b border-[var(--color-border)] bg-[var(--color-surface-secondary)]">
                    <tr>
                      <TableHeadCell>HSN Code</TableHeadCell>
                      <TableHeadCell numeric>Taxable</TableHeadCell>
                      <TableHeadCell numeric>CGST</TableHeadCell>
                      <TableHeadCell numeric>SGST</TableHeadCell>
                      <TableHeadCell numeric>IGST</TableHeadCell>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border)]">
                    {gstReport.hsnSummary.map((h) => (
                      <tr key={h.hsnCode}>
                        <TableCell mono>{h.hsnCode}</TableCell>
                        <TableCell numeric mono>{formatInr(h.taxablePaise)}</TableCell>
                        <TableCell numeric mono>{formatInr(h.cgstPaise)}</TableCell>
                        <TableCell numeric mono>{formatInr(h.sgstPaise)}</TableCell>
                        <TableCell numeric mono>{formatInr(h.igstPaise)}</TableCell>
                      </tr>
                    ))}
                  </tbody>
              </DataTableWrapper>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}

export default function FinancePage() {
  return (
    <Suspense fallback={<LoadingSkeleton rows={6} />}>
      <FinanceContent />
    </Suspense>
  );
}
