'use client';

import { getIndianFinancialYear, hasPermission, type RoleCode } from '@sidomni/shared';
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  CheckCircle2,
  IndianRupee,
  PackageCheck,
  Plus,
  RotateCcw,
  ShoppingCart,
  Store,
  TrendingUp,
  Truck,
  Wallet,
  Warehouse,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { ActiveFilterBar, type ActiveFilterItem } from '@/components/ui/active-filter-bar';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { AreaTrendChart, BarComparisonChart, DonutChart } from '@/components/ui/charts';
import { KpiCard } from '@/components/ui/kpi-card';
import { PlatformBadge } from '@/components/ui/marketplace-card';
import { PageHeader } from '@/components/ui/page-header';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { Tabs } from '@/components/ui/tabs';
import { apiFetch } from '@/lib/api-client';
import { formatInrFromPaise, formatStatusLabel, getStatusTone } from '@/lib/presentation';
import { buildDrilldownHref, buildFilterSearchParams, parseSharedFilters } from '@/lib/url-filters';

interface SessionMe {
  role: RoleCode;
  activeOrganizationId: string;
  organizations: Array<{ id: string; name: string; slug: string; role: RoleCode }>;
}

interface OverviewFinance {
  summary: {
    totalOrders: number;
    grossSalesPaise: string;
    taxableSalesPaise?: string;
    gstTaxPaise?: string;
    marketplaceSettlementReceivablesPaise: string;
    confirmedSettlementReceivablesPaise?: string;
    estimatedUnsettledOrderReceivablesPaise?: string;
    supplierPayablesPaise: string;
  };
  salesRegister: Array<{
    id: string;
    orderNumber: string;
    channelCode: string;
    status: string;
    totalPaise: string;
    createdAt: string;
  }>;
}

interface OverviewAnalytics {
  summary: {
    netSalesPaise: string;
    grossProfitPaise: string;
    inventoryValuationPaise: string;
    returnRatePct: number;
    rtoRatePct?: number;
    pendingReturnRequestsCount?: number;
    lowStockCount?: number;
  };
  channelBreakdown: Array<{ channelCode: string; orderCount: number; salesPaise: string }>;
  dailyTrend?: Array<{ date: string; salesPaise: string; orderCount: number }>;
}

interface OrderRow {
  id: string;
  orderNumber: string;
  channelCode: string;
  status: string;
  totalPaise: string;
  createdAt: string;
}

interface ChannelAccountRow {
  id: string;
  platform: string;
  accountName: string;
  status: string;
  integrationMode?: string;
  lastSyncedAt?: string | null;
}

interface WmsSnapshot {
  openPickLists: number;
  pickingQueueOrders: number;
  qcPendingGrns: number;
  openCycleCounts: number;
  damagedUnits: number;
}

interface LocationOption {
  id: string;
  code: string;
  name: string;
}

const ctrlCls =
  'min-h-[38px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px] text-[var(--color-foreground)]';

function OverviewContent() {
  const currentFy = getIndianFinancialYear();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const filters = useMemo(() => parseSharedFilters(searchParams), [searchParams]);
  const { from: fromDate, to: toDate, channelCode: channelFilter, locationId: locationFilter } = filters;

  const [role, setRole] = useState<RoleCode | null>(null);
  const [orgName, setOrgName] = useState<string>('SidOmni Workspace');
  const [financeOv, setFinanceOv] = useState<OverviewFinance | null>(null);
  const [analytics, setAnalytics] = useState<OverviewAnalytics | null>(null);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [orderSummary, setOrderSummary] = useState<Record<string, number>>({});
  const [channels, setChannels] = useState<ChannelAccountRow[]>([]);
  const [wms, setWms] = useState<WmsSnapshot | null>(null);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [trendMode, setTrendMode] = useState<'revenue' | 'orders'>('revenue');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const updateFilters = useCallback(
    (patch: Record<string, string | undefined | null>) => {
      const next = buildFilterSearchParams(new URLSearchParams(searchParams.toString()), patch);
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const me = await apiFetch<SessionMe>('/auth/me');
      setRole(me.role);
      const activeOrg = me.organizations.find((o) => o.id === me.activeOrganizationId) ?? me.organizations[0];
      if (activeOrg?.name) setOrgName(activeOrg.name);

      const qs = new URLSearchParams();
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);
      if (channelFilter) qs.set('channelCode', channelFilter);
      if (locationFilter) qs.set('locationId', locationFilter);
      const querySuffix = qs.toString() ? `&${qs.toString()}` : '';

      const tasks: Promise<void>[] = [];
      if (hasPermission(me.role, 'inventory:read')) {
        tasks.push(
          apiFetch<{ data?: LocationOption[] }>('/locations')
            .then((d) => setLocations(Array.isArray(d.data) ? d.data : []))
            .catch(() => setLocations([])),
        );
      }
      if (hasPermission(me.role, 'finance:read')) {
        tasks.push(
          apiFetch<OverviewFinance>(`/finance/overview?page=1&limit=8${querySuffix}`).then((d) => {
            setFinanceOv(d);
            setOrders(d.salesRegister);
          }),
          apiFetch<OverviewAnalytics>(`/finance/analytics?${qs.toString()}`).then(setAnalytics),
        );
      }
      if (hasPermission(me.role, 'order:read')) {
        const ordQs = new URLSearchParams({ page: '1', limit: '8' });
        if (channelFilter) ordQs.set('channelCode', channelFilter);
        if (fromDate) ordQs.set('from', fromDate);
        if (toDate) ordQs.set('to', toDate);
        if (locationFilter) ordQs.set('locationId', locationFilter);
        tasks.push(
          apiFetch<{ data?: OrderRow[]; summary?: Record<string, number> }>(`/orders?${ordQs.toString()}`).then((d) => {
            if (!hasPermission(me.role, 'finance:read')) {
              setOrders(d.data ?? []);
            }
            setOrderSummary(d.summary ?? {});
          }),
        );
      }
      if (hasPermission(me.role, 'channel:read')) {
        tasks.push(
          apiFetch<ChannelAccountRow[]>('/channels/accounts')
            .then((d) => setChannels(Array.isArray(d) ? d : []))
            .catch(() => setChannels([])),
        );
      }
      if (hasPermission(me.role, 'warehouse:operate') || hasPermission(me.role, 'inventory:read')) {
        const wmsQs = locationFilter ? `?locationId=${encodeURIComponent(locationFilter)}` : '';
        tasks.push(
          apiFetch<WmsSnapshot>(`/wms/dashboard${wmsQs}`)
            .then(setWms)
            .catch(() => setWms(null)),
        );
      }
      await Promise.all(tasks);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workspace overview');
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, channelFilter, locationFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !financeOv && orders.length === 0) {
    return (
      <div className="space-y-6">
        <LoadingSkeleton rows={6} />
      </div>
    );
  }

  if (error) {
    return <ErrorState title="Unable to load overview" message={error} onRetry={() => void load()} />;
  }

  const canFinance = role ? hasPermission(role, 'finance:read') : false;
  const canOrders = role ? hasPermission(role, 'order:read') : false;
  const canChannels = role ? hasPermission(role, 'channel:read') : false;
  const canPos = role ? hasPermission(role, 'pos:operate') : false;
  const canManageOrders = role ? hasPermission(role, 'order:manage') : false;

  const statusEntries = Object.entries(orderSummary).filter(([, count]) => count > 0);
  const totalStatusCount = statusEntries.reduce((acc, [, c]) => acc + c, 0);

  const dailyTrend = analytics?.dailyTrend ?? [];
  const revenueSpark = dailyTrend.map((d) => Math.round(Number(d.salesPaise) / 100));
  const orderSpark = dailyTrend.map((d) => d.orderCount);

  const trendChartData = dailyTrend.map((d) => ({
    label: d.date.slice(5),
    primary: trendMode === 'revenue' ? Math.round(Number(d.salesPaise) / 100) : d.orderCount,
    secondary: trendMode === 'revenue' ? d.orderCount : Math.round(Number(d.salesPaise) / 100),
  }));

  const channelSegments = (analytics?.channelBreakdown ?? []).map((ch) => ({
    label: formatStatusLabel(ch.channelCode),
    value: Math.max(0, Math.round(Number(ch.salesPaise) / 100)),
    formattedValue: formatInrFromPaise(ch.salesPaise),
    href: buildDrilldownHref('/orders', {
      from: fromDate,
      to: toDate,
      channelCode: ch.channelCode,
      locationId: locationFilter,
    }),
  }));

  const statusSegments = statusEntries.map(([st, cnt]) => ({
    label: formatStatusLabel(st),
    value: cnt,
    formattedValue: String(cnt),
    href: buildDrilldownHref('/orders', {
      from: fromDate,
      to: toDate,
      channelCode: channelFilter,
      locationId: locationFilter,
      status: st,
    }),
  }));

  const unhealthyChannels = channels.filter((c) => c.status === 'ERROR' || c.status === 'AUTH_REQUIRED');

  return (
    <div className="space-y-6">
      <PageHeader
        title="Executive Command Centre"
        subtitle={`Real-time omnichannel sales, fulfilment queues, inventory valuation, and channel health (${currentFy})`}
        badge={<StatusIndicator tone="info" label={orgName} />}
        actions={
          <>
            {canManageOrders && (
              <Link href="/orders/new">
                <Button size="sm">
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>New Order</span>
                </Button>
              </Link>
            )}
            {canPos && (
              <Link href="/pos">
                <Button size="sm" variant="outline">
                  <Store className="h-4 w-4" aria-hidden="true" />
                  <span>Open POS</span>
                </Button>
              </Link>
            )}
            {canFinance && (
              <Link href={buildDrilldownHref('/finance', { from: fromDate, to: toDate, channelCode: channelFilter, locationId: locationFilter })}>
                <Button size="sm" variant="outline">
                  <IndianRupee className="h-4 w-4" aria-hidden="true" />
                  <span>Finance &amp; GST</span>
                </Button>
              </Link>
            )}
          </>
        }
      />

      {/* Global Context Filters */}
      <Card className="p-4">
        {loading && (
          <div role="status" className="mb-3 flex items-center justify-between rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)] px-3 py-1.5 text-[12px] text-[var(--color-muted-foreground)]">
            <span>Updating metrics for selected filters...</span>
          </div>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label htmlFor="ov-from" className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-[var(--color-muted-foreground)]">
              From Date
            </label>
            <input id="ov-from" type="date" className={`${ctrlCls} w-full`} value={fromDate} onChange={(e) => updateFilters({ from: e.target.value })} />
          </div>
          <div>
            <label htmlFor="ov-to" className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-[var(--color-muted-foreground)]">
              To Date
            </label>
            <input id="ov-to" type="date" className={`${ctrlCls} w-full`} value={toDate} onChange={(e) => updateFilters({ to: e.target.value })} />
          </div>
          <div>
            <label htmlFor="ov-channel" className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-[var(--color-muted-foreground)]">
              Sales Channel
            </label>
            <select id="ov-channel" className={`${ctrlCls} w-full`} value={channelFilter} onChange={(e) => updateFilters({ channelCode: e.target.value })}>
              <option value="">All Channels</option>
              <option value="AMAZON">Amazon</option>
              <option value="FLIPKART">Flipkart</option>
              <option value="MEESHO">Meesho</option>
              <option value="LOCAL_SHOP">Local Shop (POS)</option>
              <option value="DIRECT">Direct</option>
              <option value="WHOLESALE">Wholesale</option>
            </select>
          </div>
          <div>
            <label htmlFor="ov-loc" className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-[var(--color-muted-foreground)]">
              Warehouse / Store
            </label>
            <select id="ov-loc" className={`${ctrlCls} w-full`} value={locationFilter} onChange={(e) => updateFilters({ locationId: e.target.value })}>
              <option value="">All Locations</option>
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.code} — {loc.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full justify-center"
              onClick={() => router.replace(pathname, { scroll: false })}
            >
              Reset Filters
            </Button>
          </div>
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
          return <ActiveFilterBar className="mt-3" items={items} onResetAll={() => router.replace(pathname, { scroll: false })} />;
        })()}
      </Card>

      {/* Primary KPI Strip */}
      {canFinance && financeOv && (
        <div
          aria-busy={loading}
          className={`grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6 transition-opacity duration-150 ${
            loading ? 'opacity-60' : 'opacity-100'
          }`}
        >
          <KpiCard
            label="Gross Sales (Incl. GST)"
            value={formatInrFromPaise(financeOv.summary.grossSalesPaise)}
            icon={IndianRupee}
            sparkline={revenueSpark}
            subtext={`Taxable ${formatInrFromPaise(financeOv.summary.taxableSalesPaise)}`}
            href={buildDrilldownHref('/finance', { from: fromDate, to: toDate, channelCode: channelFilter, locationId: locationFilter })}
            actionLabel="Open Finance & GST"
          />
          <KpiCard
            label="Net Sales (Excl. GST)"
            value={formatInrFromPaise(analytics?.summary.netSalesPaise)}
            icon={TrendingUp}
            subtext={`GST ${formatInrFromPaise(financeOv.summary.gstTaxPaise)}`}
            href={buildDrilldownHref('/analytics', { from: fromDate, to: toDate, channelCode: channelFilter, locationId: locationFilter })}
            actionLabel="Open Analytics"
          />
          <KpiCard
            label="Gross Profit"
            value={formatInrFromPaise(analytics?.summary.grossProfitPaise)}
            icon={CheckCircle2}
            tone="success"
            subtext="Net sales minus COGS"
            href={buildDrilldownHref('/analytics', { from: fromDate, to: toDate, channelCode: channelFilter, locationId: locationFilter })}
            actionLabel="Open Profit Analytics"
          />
          <KpiCard
            label="Total Orders"
            value={String(totalStatusCount || financeOv.summary.totalOrders)}
            icon={ShoppingCart}
            sparkline={orderSpark}
            subtext={`Return rate ${String(analytics?.summary.returnRatePct ?? 0)}%`}
            href={buildDrilldownHref('/orders', { from: fromDate, to: toDate, channelCode: channelFilter, locationId: locationFilter })}
            actionLabel="View Orders"
          />
          <KpiCard
            label="Inventory Valuation"
            value={formatInrFromPaise(analytics?.summary.inventoryValuationPaise)}
            icon={Boxes}
            tone="info"
            subtext={locationFilter ? 'Selected location' : 'Organization-wide weighted avg'}
            href={buildDrilldownHref('/inventory', { locationId: locationFilter })}
            actionLabel="Open Inventory"
          />
          <KpiCard
            label="Marketplace Receivables"
            value={formatInrFromPaise(financeOv.summary.estimatedUnsettledOrderReceivablesPaise ?? financeOv.summary.marketplaceSettlementReceivablesPaise)}
            icon={Wallet}
            tone="warning"
            subtext={`Confirmed ${formatInrFromPaise(financeOv.summary.confirmedSettlementReceivablesPaise)}`}
            href={buildDrilldownHref('/finance', { from: fromDate, to: toDate, channelCode: channelFilter, locationId: locationFilter })}
            actionLabel="View Receivables"
          />
        </div>
      )}

      {/* Interactive Analytics Row */}
      <div
        aria-busy={loading}
        className={`grid gap-6 xl:grid-cols-12 transition-opacity duration-150 ${loading ? 'opacity-60' : 'opacity-100'}`}
      >
        <Card className="min-w-0 xl:col-span-7">
          <CardHeader
            title="Revenue & Order Trend"
            description="Daily sales and order volume from live authorized orders"
            action={
              <Tabs
                ariaLabel="Trend metric"
                activeId={trendMode}
                onChange={(id) => setTrendMode(id as 'revenue' | 'orders')}
                tabs={[
                  { id: 'revenue', label: 'Revenue' },
                  { id: 'orders', label: 'Orders' },
                ]}
              />
            }
          />
          <AreaTrendChart
            data={trendChartData}
            primaryLabel={trendMode === 'revenue' ? 'Revenue (₹)' : 'Orders'}
            secondaryLabel={trendMode === 'revenue' ? 'Orders' : 'Revenue (₹)'}
            formatPrimary={(n) => (trendMode === 'revenue' ? `₹${n.toLocaleString('en-IN')}` : String(n))}
            formatSecondary={(n) =>
              trendMode === 'revenue'
                ? `${String(n)} ${n === 1 ? 'order' : 'orders'}`
                : `₹${n.toLocaleString('en-IN')}`
            }
          />
        </Card>

        <Card className="min-w-0 xl:col-span-5">
          <CardHeader
            title="Marketplace & Channel Distribution"
            description="Taxable sales share by channel (click segment or legend to filter Orders)"
            action={
              <Link
                href={buildDrilldownHref('/analytics', { from: fromDate, to: toDate, channelCode: channelFilter, locationId: locationFilter })}
                className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--color-primary)] hover:underline"
              >
                Analytics <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            }
          />
          <DonutChart
            segments={channelSegments}
            centerValue={formatInrFromPaise(analytics?.summary.netSalesPaise)}
            centerLabel="Net Sales"
            ariaLabel="Channel sales distribution"
          />
        </Card>
      </div>

      {/* Order Status, Returns/RTO, Inventory & Queues */}
      <div
        aria-busy={loading}
        className={`grid gap-6 lg:grid-cols-3 transition-opacity duration-150 ${loading ? 'opacity-60' : 'opacity-100'}`}
      >
        <Card className="min-w-0">
          <CardHeader
            title="Order Status Breakdown"
            description="Distribution across lifecycle states (click to drill down)"
            action={
              canOrders ? (
                <Link
                  href={buildDrilldownHref('/orders', { from: fromDate, to: toDate, channelCode: channelFilter, locationId: locationFilter })}
                  className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--color-primary)] hover:underline"
                >
                  Orders <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              ) : undefined
            }
          />
          <DonutChart
            segments={statusSegments}
            centerValue={String(totalStatusCount)}
            centerLabel="Total Orders"
            ariaLabel="Order status distribution"
          />
        </Card>

        <Card className="min-w-0">
          <CardHeader
            title="Returns, RTO & Stock Health"
            description="Return/RTO rates and inventory thresholds"
            action={
              <Link href="/orders/returns" className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--color-primary)] hover:underline">
                Returns <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            }
          />
          <BarComparisonChart
            items={[
              {
                label: 'Return Rate',
                value: analytics?.summary.returnRatePct ?? 0,
                formattedValue: `${String(analytics?.summary.returnRatePct ?? 0)}%`,
                sublabel: 'incl. partial',
              },
              {
                label: 'RTO Rate',
                value: analytics?.summary.rtoRatePct ?? 0,
                formattedValue: `${String(analytics?.summary.rtoRatePct ?? 0)}%`,
              },
              {
                label: 'Pending Return Requests',
                value: analytics?.summary.pendingReturnRequestsCount ?? 0,
                formattedValue: String(analytics?.summary.pendingReturnRequestsCount ?? 0),
              },
              {
                label: 'Low-Stock SKUs',
                value: analytics?.summary.lowStockCount ?? 0,
                formattedValue: String(analytics?.summary.lowStockCount ?? 0),
              },
            ]}
          />
        </Card>

        <Card className="min-w-0">
          <CardHeader
            title="Fulfilment & Warehouse Queues"
            description="Live WMS & purchasing exceptions"
            action={
              <Link href="/wms" className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--color-primary)] hover:underline">
                Open WMS <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            }
          />
          <div className="grid grid-cols-2 gap-2.5">
            <Link href="/wms" className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)]/60 p-3 hover:border-[var(--color-primary)]/40">
              <div className="flex items-center gap-1.5 text-[12px] text-[var(--color-muted-foreground)]">
                <PackageCheck className="h-3.5 w-3.5 text-[var(--color-primary)]" aria-hidden="true" />
                <span>Picking Queue</span>
              </div>
              <div className="mt-1 font-mono text-[20px] font-semibold tabular-nums">{wms?.pickingQueueOrders ?? 0}</div>
            </Link>
            <Link href="/wms" className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)]/60 p-3 hover:border-[var(--color-primary)]/40">
              <div className="flex items-center gap-1.5 text-[12px] text-[var(--color-muted-foreground)]">
                <Warehouse className="h-3.5 w-3.5 text-[var(--color-primary)]" aria-hidden="true" />
                <span>Open Pick Lists</span>
              </div>
              <div className="mt-1 font-mono text-[20px] font-semibold tabular-nums">{wms?.openPickLists ?? 0}</div>
            </Link>
            <Link href="/purchasing" className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)]/60 p-3 hover:border-[var(--color-primary)]/40">
              <div className="flex items-center gap-1.5 text-[12px] text-[var(--color-muted-foreground)]">
                <Truck className="h-3.5 w-3.5 text-[var(--color-warning)]" aria-hidden="true" />
                <span>QC Pending GRN</span>
              </div>
              <div className="mt-1 font-mono text-[20px] font-semibold tabular-nums">{wms?.qcPendingGrns ?? 0}</div>
            </Link>
            <Link href="/inventory" className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)]/60 p-3 hover:border-[var(--color-primary)]/40">
              <div className="flex items-center gap-1.5 text-[12px] text-[var(--color-muted-foreground)]">
                <AlertTriangle className="h-3.5 w-3.5 text-[var(--color-error)]" aria-hidden="true" />
                <span>Damaged Units</span>
              </div>
              <div className="mt-1 font-mono text-[20px] font-semibold tabular-nums">{wms?.damagedUnits ?? 0}</div>
            </Link>
          </div>
          {(unhealthyChannels.length > 0 || (analytics?.summary.pendingReturnRequestsCount ?? 0) > 0) && (
            <div className="mt-3 rounded-[8px] border border-[var(--color-warning)]/30 bg-[var(--color-warning-bg)] p-2.5 text-[12px] text-[var(--color-warning)]">
              <p className="font-semibold">Actionable Exceptions</p>
              <ul className="mt-1 space-y-0.5">
                {unhealthyChannels.map((c) => (
                  <li key={c.id}>
                    <Link href="/channels" className="underline">
                      {c.accountName} ({formatStatusLabel(c.platform)}) — {formatStatusLabel(c.status)}
                    </Link>
                  </li>
                ))}
                {(analytics?.summary.pendingReturnRequestsCount ?? 0) > 0 && (
                  <li>
                    <Link href="/orders/returns" className="inline-flex items-center gap-1 underline">
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      {analytics?.summary.pendingReturnRequestsCount}{' '}
                      {(analytics?.summary.pendingReturnRequestsCount ?? 0) === 1
                        ? 'pending return/refund request'
                        : 'pending return/refund requests'}
                    </Link>
                  </li>
                )}
              </ul>
            </div>
          )}
        </Card>
      </div>

      {/* Operational Section: Recent Orders & Marketplace Health */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="min-w-0 lg:col-span-2">
          <CardHeader
            title="Recent Orders"
            description="Latest authorized orders across all channels"
            action={
              canOrders ? (
                <Link
                  href={buildDrilldownHref('/orders', { channelCode: channelFilter, from: fromDate, to: toDate, locationId: locationFilter })}
                  className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--color-primary)] hover:underline"
                >
                  View all <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              ) : undefined
            }
          />
          {orders.length === 0 ? (
            <EmptyState
              title="No orders recorded yet"
              description="Create an order, record a POS sale, or synchronize a connected marketplace channel."
            />
          ) : (
            <DataTableWrapper label="Recent orders">
              <thead>
                <tr>
                  <TableHeadCell>Order #</TableHeadCell>
                  <TableHeadCell>Channel</TableHeadCell>
                  <TableHeadCell>Status</TableHeadCell>
                  <TableHeadCell numeric>Total</TableHeadCell>
                </tr>
              </thead>
              <tbody>
                {orders.slice(0, 6).map((o) => (
                  <tr key={o.id}>
                    <TableCell mono>
                      <Link href={`/orders/${o.id}`} className="font-medium text-[var(--color-primary)] hover:underline">
                        {o.orderNumber}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <PlatformBadge platform={o.channelCode} />
                    </TableCell>
                    <TableCell>
                      <StatusIndicator tone={getStatusTone(o.status)} label={formatStatusLabel(o.status)} />
                    </TableCell>
                    <TableCell numeric mono>
                      {formatInrFromPaise(o.totalPaise)}
                    </TableCell>
                  </tr>
                ))}
              </tbody>
            </DataTableWrapper>
          )}
        </Card>

        <Card className="min-w-0">
          <CardHeader
            title="Marketplace & Channel Health"
            description="Organization-wide account connectivity & sync status"
            action={
              canChannels ? (
                <Link
                  href="/channels"
                  className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--color-primary)] hover:underline"
                >
                  Manage <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              ) : undefined
            }
          />
          {channels.length === 0 ? (
            <EmptyState
              title="No channels connected"
              description="Connect Amazon, Flipkart, Shopify, WooCommerce, or use CSV/XLSX workflows in Channels."
            />
          ) : (
            <ul className="space-y-2.5">
              {channels.slice(0, 6).map((ch) => (
                <li
                  key={ch.id}
                  className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--color-border)] px-3 py-2.5"
                >
                  <div className="min-w-0 space-y-1">
                    <PlatformBadge platform={ch.platform} />
                    <p className="truncate text-[13px] font-medium text-[var(--color-foreground)]">{ch.accountName}</p>
                    <p className="text-[11px] text-[var(--color-muted-foreground)]">
                      {ch.integrationMode === 'FILE_BASED' ? 'File-Based (CSV/XLSX)' : 'API Integration'}
                    </p>
                  </div>
                  <StatusIndicator tone={getStatusTone(ch.status)} label={formatStatusLabel(ch.status)} />
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4 flex flex-wrap gap-3 border-t border-[var(--color-border)] pt-3 text-[13px]">
            <Link href="/catalogue" className="inline-flex items-center gap-1 text-[var(--color-primary)] hover:underline">
              <Boxes className="h-3.5 w-3.5" aria-hidden="true" /> Catalogue
            </Link>
            <Link href="/inventory" className="inline-flex items-center gap-1 text-[var(--color-primary)] hover:underline">
              <ShoppingCart className="h-3.5 w-3.5" aria-hidden="true" /> Inventory
            </Link>
            <Link href="/finance" className="inline-flex items-center gap-1 text-[var(--color-primary)] hover:underline">
              <IndianRupee className="h-3.5 w-3.5" aria-hidden="true" /> Finance
            </Link>
          </div>
        </Card>
      </div>
    </div>
  );
}

export default function OverviewPage() {
  return (
    <Suspense fallback={<LoadingSkeleton rows={6} />}>
      <OverviewContent />
    </Suspense>
  );
}
