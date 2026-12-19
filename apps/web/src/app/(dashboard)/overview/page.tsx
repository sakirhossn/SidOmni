'use client';

import { getIndianFinancialYear, hasPermission, type RoleCode } from '@sidomni/shared';
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  IndianRupee,
  PackageCheck,
  Plus,
  ShoppingCart,
  Store,
  TrendingUp,
  Truck,
  Warehouse,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { ActiveFilterBar, type ActiveFilterItem } from '@/components/ui/active-filter-bar';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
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
    pendingReturnRequestsCount?: number;
    lowStockCount?: number;
  };
  channelBreakdown: Array<{ channelCode: string; orderCount: number; salesPaise: string }>;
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
          apiFetch<OverviewFinance>(`/finance/overview?page=1&limit=6${querySuffix}`).then((d) => {
            setFinanceOv(d);
            setOrders(d.salesRegister);
          }),
          apiFetch<OverviewAnalytics>(`/finance/analytics?${qs.toString()}`).then(setAnalytics),
        );
      }
      if (hasPermission(me.role, 'order:read')) {
        const ordQs = new URLSearchParams({ page: '1', limit: '6' });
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

  const channelTotalPaise = (analytics?.channelBreakdown ?? []).reduce(
    (acc, ch) => acc + Math.max(0, Number(ch.salesPaise)),
    0,
  );
  const statusEntries = Object.entries(orderSummary).filter(([, count]) => count > 0);
  const totalStatusCount = statusEntries.reduce((acc, [, c]) => acc + c, 0);

  return (
    <div className="space-y-6">
      {/* Executive Header & Quick Actions */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-[28px] font-semibold leading-[1.2] text-[var(--color-foreground)]">
            {orgName} — Command Centre
          </h1>
          <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
            Live omnichannel sales, fulfilment queues, inventory valuation, and channel health ({currentFy})
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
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
            <Link href="/finance">
              <Button size="sm" variant="outline">
                <IndianRupee className="h-4 w-4" aria-hidden="true" />
                <span>Finance &amp; GST</span>
              </Button>
            </Link>
          )}
        </div>
      </div>

      {/* Filters Bar */}
      <Card className="p-4">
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
              className="w-full"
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

      {/* Primary KPI Cards */}
      {canFinance && financeOv && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          <Link href={buildDrilldownHref('/finance', { from: fromDate, to: toDate, channelCode: channelFilter, locationId: locationFilter })} className="block rounded-[12px] transition-shadow hover:shadow-sm">
            <Card className="h-full">
              <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Gross Sales (Incl. GST)</p>
              <p className="mt-2 font-mono text-[22px] font-semibold tabular-nums">
                {formatInrFromPaise(financeOv.summary.grossSalesPaise)}
              </p>
              <p className="mt-1 text-[11px] text-[var(--color-muted-foreground)]">
                Taxable: {formatInrFromPaise(financeOv.summary.taxableSalesPaise)} · GST: {formatInrFromPaise(financeOv.summary.gstTaxPaise)}
              </p>
            </Card>
          </Link>

          <Link href={buildDrilldownHref('/analytics', { from: fromDate, to: toDate, channelCode: channelFilter, locationId: locationFilter })} className="block rounded-[12px] transition-shadow hover:shadow-sm">
            <Card className="h-full">
              <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Gross Profit (Excl. GST)</p>
              <p className="mt-2 font-mono text-[22px] font-semibold tabular-nums">
                {formatInrFromPaise(analytics?.summary.grossProfitPaise)}
              </p>
              <p className="mt-1 text-[11px] text-[var(--color-muted-foreground)]">
                Net Sales: {formatInrFromPaise(analytics?.summary.netSalesPaise)} · COGS adj.
              </p>
            </Card>
          </Link>

          <Link href={buildDrilldownHref('/orders', { from: fromDate, to: toDate, channelCode: channelFilter, locationId: locationFilter })} className="block rounded-[12px] transition-shadow hover:shadow-sm">
            <Card className="h-full">
              <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Order Volume</p>
              <p className="mt-2 font-mono text-[22px] font-semibold tabular-nums">
                {totalStatusCount || financeOv.summary.totalOrders}
              </p>
              <p className="mt-1 text-[11px] text-[var(--color-muted-foreground)]">
                Return rate {analytics?.summary.returnRatePct ?? 0}% (returns ÷ active orders, incl. partial)
              </p>
            </Card>
          </Link>

          <Link href={buildDrilldownHref('/inventory', { locationId: locationFilter })} className="block rounded-[12px] transition-shadow hover:shadow-sm">
            <Card className="h-full">
              <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Inventory Valuation</p>
              <p className="mt-2 font-mono text-[22px] font-semibold tabular-nums">
                {formatInrFromPaise(analytics?.summary.inventoryValuationPaise)}
              </p>
              <p className="mt-1 text-[11px] text-[var(--color-muted-foreground)]">
                {locationFilter ? 'Location weighted avg (not channel-filtered)' : 'Org-wide weighted avg (not channel-filtered)'}
              </p>
            </Card>
          </Link>

          <Link href={buildDrilldownHref('/finance', { from: fromDate, to: toDate, channelCode: channelFilter, locationId: locationFilter })} className="block rounded-[12px] transition-shadow hover:shadow-sm">
            <Card className="h-full">
              <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Est. Unsettled Receivables</p>
              <p className="mt-2 font-mono text-[22px] font-semibold tabular-nums">
                {formatInrFromPaise(financeOv.summary.estimatedUnsettledOrderReceivablesPaise ?? financeOv.summary.marketplaceSettlementReceivablesPaise)}
              </p>
              <p className="mt-1 text-[11px] text-[var(--color-muted-foreground)]">
                Confirmed settlements: {formatInrFromPaise(financeOv.summary.confirmedSettlementReceivablesPaise)}
              </p>
            </Card>
          </Link>

          <Link href={buildDrilldownHref('/purchasing', { locationId: locationFilter })} className="block rounded-[12px] transition-shadow hover:shadow-sm">
            <Card className="h-full">
              <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Supplier Payables</p>
              <p className="mt-2 font-mono text-[22px] font-semibold tabular-nums">
                {formatInrFromPaise(financeOv.summary.supplierPayablesPaise)}
              </p>
              <p className="mt-1 text-[11px] text-[var(--color-muted-foreground)]">
                {locationFilter ? 'Location open vendor balances' : 'Org-wide open vendor balances (not channel-filtered)'}
              </p>
            </Card>
          </Link>
        </div>
      )}

      {/* Charts & Distribution Row */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader
            title="Channel-Wise Taxable Sales (Excl. GST)"
            description="Taxable revenue before GST & returns from authorized orders — click a channel to filter Orders"
            action={
              <Link href={buildDrilldownHref('/analytics', { from: fromDate, to: toDate, channelCode: channelFilter, locationId: locationFilter })} className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--color-primary)] hover:underline">
                Analytics <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            }
          />
          {(analytics?.channelBreakdown ?? []).length === 0 ? (
            <EmptyState title="No channel sales in range" description="Adjust filters or record orders to view channel breakdown." />
          ) : (
            <div className="space-y-3">
              {(analytics?.channelBreakdown ?? []).map((ch) => {
                const val = Math.max(0, Number(ch.salesPaise));
                const pct = channelTotalPaise > 0 ? Math.round((val / channelTotalPaise) * 100) : 0;
                return (
                  <Link
                    key={ch.channelCode}
                    href={buildDrilldownHref('/orders', { channelCode: ch.channelCode, from: fromDate, to: toDate, locationId: locationFilter })}
                    className="block rounded-[8px] p-1.5 transition-colors hover:bg-[var(--color-surface-secondary)]"
                  >
                    <div className="flex items-center justify-between text-[13px]">
                      <span className="font-medium">
                        {formatStatusLabel(ch.channelCode)} ({ch.orderCount} order{ch.orderCount === 1 ? '' : 's'})
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatInrFromPaise(ch.salesPaise)} · {pct}%
                      </span>
                    </div>
                    <div className="mt-1.5 h-2.5 w-full overflow-hidden rounded-[6px] bg-[var(--color-surface-secondary)]">
                      <div className="h-full rounded-[6px] bg-[var(--color-primary)]" style={{ width: `${String(pct)}%` }} />
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </Card>

        <Card className="min-w-0">
          <CardHeader
            title="Order Fulfilment & Warehouse Queues"
            description="Live order status breakdown and active WMS tasks"
            action={
              <Link href="/wms" className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--color-primary)] hover:underline">
                Open WMS <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            }
          />
          <div className="space-y-4">
            {statusEntries.length > 0 && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {statusEntries.map(([st, cnt]) => (
                  <Link
                    key={st}
                    href={buildDrilldownHref('/orders', { status: st, channelCode: channelFilter, from: fromDate, to: toDate, locationId: locationFilter })}
                    className="flex items-center justify-between rounded-[8px] border border-[var(--color-border)] px-3 py-2 text-[12px] hover:bg-[var(--color-surface-secondary)]"
                  >
                    <span className="truncate font-medium">{formatStatusLabel(st)}</span>
                    <span className="font-mono font-semibold tabular-nums">{cnt}</span>
                  </Link>
                ))}
              </div>
            )}

            {wms && (
              <div className="grid grid-cols-2 gap-2 border-t border-[var(--color-border)] pt-3 sm:grid-cols-4">
                <Link href="/wms" className="rounded-[8px] bg-[var(--color-surface-secondary)] p-2.5 hover:opacity-90">
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--color-muted-foreground)]">
                    <PackageCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Picking Queue</span>
                  </div>
                  <div className="mt-1 font-mono text-[18px] font-semibold tabular-nums">{wms.pickingQueueOrders}</div>
                </Link>
                <Link href="/wms" className="rounded-[8px] bg-[var(--color-surface-secondary)] p-2.5 hover:opacity-90">
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--color-muted-foreground)]">
                    <Warehouse className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Pick Lists</span>
                  </div>
                  <div className="mt-1 font-mono text-[18px] font-semibold tabular-nums">{wms.openPickLists}</div>
                </Link>
                <Link href="/purchasing" className="rounded-[8px] bg-[var(--color-surface-secondary)] p-2.5 hover:opacity-90">
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--color-muted-foreground)]">
                    <Truck className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>QC Pending GRN</span>
                  </div>
                  <div className="mt-1 font-mono text-[18px] font-semibold tabular-nums">{wms.qcPendingGrns}</div>
                </Link>
                <Link href="/inventory" className="rounded-[8px] bg-[var(--color-surface-secondary)] p-2.5 hover:opacity-90">
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--color-muted-foreground)]">
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Low-Stock SKUs</span>
                  </div>
                  <div className="mt-1 font-mono text-[18px] font-semibold tabular-nums">{analytics?.summary.lowStockCount ?? 0}</div>
                </Link>
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* Recent Orders & Sales Channels */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="min-w-0 lg:col-span-2">
          <CardHeader
            title="Recent Orders"
            description="Latest authorized orders across channels"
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
                      <Link href={`/orders/${o.id}`} className="text-[var(--color-primary)] hover:underline">
                        {o.orderNumber}
                      </Link>
                    </TableCell>
                    <TableCell>{formatStatusLabel(o.channelCode)}</TableCell>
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
            description="Live account connectivity & sync status"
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
              description="Connect Amazon, Flipkart, Shopify, WooCommerce, or use CSV workflows in Channels."
            />
          ) : (
            <ul className="space-y-2.5">
              {channels.slice(0, 6).map((ch) => (
                <li
                  key={ch.id}
                  className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--color-border)] px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-medium text-[var(--color-foreground)]">{ch.accountName}</p>
                    <p className="text-[12px] text-[var(--color-muted-foreground)]">
                      {formatStatusLabel(ch.platform)}
                      {ch.integrationMode === 'FILE_BASED' ? ' · CSV/XLSX' : ''}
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
            <Link href="/analytics" className="inline-flex items-center gap-1 text-[var(--color-primary)] hover:underline">
              <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" /> Analytics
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
