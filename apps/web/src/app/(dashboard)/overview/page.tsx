'use client';

import { formatInrFromPaise, getIndianFinancialYear, hasPermission, type RoleCode } from '@sidomni/shared';
import { ArrowRight, Boxes, IndianRupee, Layers, ShoppingCart, Store } from 'lucide-react';
import Link from 'next/link';
import React, { useCallback, useEffect, useState } from 'react';
import { StatusIndicator } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch } from '@/lib/api-client';

interface SessionMe {
  role: RoleCode;
  activeOrganizationId: string;
  organizations: Array<{ id: string; name: string; slug: string; role: RoleCode }>;
}

interface OverviewFinance {
  summary: {
    totalOrders: number;
    grossSalesPaise: string;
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
}

function formatInr(paise: string | number | bigint | undefined): string {
  const n = Number(paise ?? 0);
  return formatInrFromPaise(Number.isFinite(n) ? n : 0);
}

function statusTone(status: string): 'success' | 'warning' | 'error' | 'info' | 'neutral' {
  if (status === 'DELIVERED' || status === 'CONNECTED' || status === 'RECONCILED') return 'success';
  if (status === 'CANCELLED' || status === 'AUTH_EXPIRED' || status === 'ERROR') return 'error';
  if (status === 'DRAFT' || status === 'PENDING_RECONCILIATION') return 'warning';
  return 'info';
}

export default function OverviewPage() {
  const currentFy = getIndianFinancialYear();
  const [role, setRole] = useState<RoleCode | null>(null);
  const [orgName, setOrgName] = useState<string>('SidOmni Workspace');
  const [financeOv, setFinanceOv] = useState<OverviewFinance | null>(null);
  const [analytics, setAnalytics] = useState<OverviewAnalytics | null>(null);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [channels, setChannels] = useState<ChannelAccountRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const me = await apiFetch<SessionMe>('/auth/me');
      setRole(me.role);
      const activeOrg = me.organizations.find((o) => o.id === me.activeOrganizationId) ?? me.organizations[0];
      if (activeOrg?.name) setOrgName(activeOrg.name);

      const tasks: Promise<void>[] = [];
      if (hasPermission(me.role, 'finance:read')) {
        tasks.push(
          apiFetch<OverviewFinance>('/finance/overview?page=1&limit=5').then((d) => {
            setFinanceOv(d);
            setOrders(d.salesRegister);
          }),
          apiFetch<OverviewAnalytics>('/finance/analytics').then(setAnalytics),
        );
      } else if (hasPermission(me.role, 'order:read')) {
        tasks.push(
          apiFetch<{ data?: OrderRow[] }>('/orders?page=1&limit=5').then((d) => {
            setOrders(d.data ?? []);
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
      await Promise.all(tasks);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workspace overview');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[28px] font-semibold leading-[1.2] text-[var(--color-foreground)]">
            {orgName} — Overview
          </h1>
          <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
            Live omnichannel operations, inventory valuation, and financial summary ({currentFy})
          </p>
        </div>
        <StatusIndicator tone="success" label="Live Operational Data" />
      </div>

      {canFinance && financeOv && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardHeader title="Gross Sales" description={`${String(financeOv.summary.totalOrders)} active orders`} />
            <div className="flex items-center justify-between">
              <IndianRupee className="h-5 w-5 text-[var(--color-primary)]" aria-hidden="true" />
              <span className="font-mono text-[24px] font-semibold tabular-nums">
                {formatInr(financeOv.summary.grossSalesPaise)}
              </span>
            </div>
          </Card>

          <Card>
            <CardHeader title="Gross Profit (Ex-Tax)" description="Historical COGS adjusted" />
            <div className="flex items-center justify-between">
              <ShoppingCart className="h-5 w-5 text-[var(--color-primary)]" aria-hidden="true" />
              <span className="font-mono text-[24px] font-semibold tabular-nums">
                {formatInr(analytics?.summary.grossProfitPaise)}
              </span>
            </div>
          </Card>

          <Card>
            <CardHeader title="Marketplace Receivables" description="Confirmed vs. estimated" />
            <div className="flex items-center justify-between">
              <Store className="h-5 w-5 text-[var(--color-primary)]" aria-hidden="true" />
              <span className="font-mono text-[24px] font-semibold tabular-nums">
                {formatInr(financeOv.summary.marketplaceSettlementReceivablesPaise)}
              </span>
            </div>
            <dl className="mt-2 space-y-0.5 border-t border-[var(--color-border)] pt-2 text-[12px]">
              <div className="flex justify-between">
                <dt className="text-[var(--color-muted-foreground)]">Confirmed settlements</dt>
                <dd className="font-mono tabular-nums">
                  {formatInr(financeOv.summary.confirmedSettlementReceivablesPaise)}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--color-muted-foreground)]">Estimated unsettled</dt>
                <dd className="font-mono tabular-nums">
                  {formatInr(financeOv.summary.estimatedUnsettledOrderReceivablesPaise)}
                </dd>
              </div>
            </dl>
          </Card>

          <Card>
            <CardHeader title="Inventory Valuation" description="Weighted average ledger" />
            <div className="flex items-center justify-between">
              <Boxes className="h-5 w-5 text-[var(--color-primary)]" aria-hidden="true" />
              <span className="font-mono text-[24px] font-semibold tabular-nums">
                {formatInr(analytics?.summary.inventoryValuationPaise)}
              </span>
            </div>
          </Card>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader
            title="Recent Orders"
            description="Latest authorized orders across channels"
            action={
              canOrders ? (
                <Link
                  href="/orders"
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
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-[var(--color-border)]">
                    <TableHeadCell>Order #</TableHeadCell>
                    <TableHeadCell>Channel</TableHeadCell>
                    <TableHeadCell>Status</TableHeadCell>
                    <TableHeadCell numeric>Total</TableHeadCell>
                  </tr>
                </thead>
                <tbody>
                  {orders.slice(0, 5).map((o) => (
                    <tr key={o.id} className="border-b border-[var(--color-border)] last:border-b-0">
                      <TableCell mono>
                        <Link href={`/orders/${o.id}`} className="text-[var(--color-primary)] hover:underline">
                          {o.orderNumber}
                        </Link>
                      </TableCell>
                      <TableCell>{o.channelCode}</TableCell>
                      <TableCell>
                        <StatusIndicator tone={statusTone(o.status)} label={o.status} />
                      </TableCell>
                      <TableCell numeric mono>
                        {formatInr(o.totalPaise)}
                      </TableCell>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableWrapper>
          )}
        </Card>

        <Card>
          <CardHeader
            title="Sales Channels"
            description="Connected marketplace & store accounts"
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
            <ul className="space-y-3">
              {channels.slice(0, 5).map((ch) => (
                <li
                  key={ch.id}
                  className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--color-border)] px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-medium text-[var(--color-foreground)]">{ch.accountName}</p>
                    <p className="text-[12px] text-[var(--color-muted-foreground)]">{ch.platform}</p>
                  </div>
                  <StatusIndicator tone={statusTone(ch.status)} label={ch.status} />
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4 flex flex-wrap gap-3 border-t border-[var(--color-border)] pt-3 text-[13px]">
            <Link href="/catalogue" className="inline-flex items-center gap-1 text-[var(--color-primary)] hover:underline">
              <Layers className="h-3.5 w-3.5" aria-hidden="true" /> Catalogue
            </Link>
            <Link href="/inventory" className="text-[var(--color-primary)] hover:underline">
              Inventory
            </Link>
            {canFinance && (
              <Link href="/finance" className="text-[var(--color-primary)] hover:underline">
                Finance & GST
              </Link>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
