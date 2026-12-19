'use client';

import { formatInrFromPaise } from '@sidomni/shared';
import { Plus, Upload } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { ActiveFilterBar, type ActiveFilterItem } from '@/components/ui/active-filter-bar';
import { StatusIndicator, type StatusTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch } from '@/lib/api-client';
import { formatStatusLabel } from '@/lib/presentation';
import { buildFilterSearchParams, ORDER_CHANNEL_CODES, parseSharedFilters } from '@/lib/url-filters';

interface OrderSummaryRow {
  id: string;
  orderNumber: string;
  externalOrderId: string | null;
  sourceType: string;
  channelCode: string;
  status: string;
  totalPaise: string;
  createdAt: string;
  customer: { id: string; customerCode: string; fullName: string; customerType: string } | null;
  _count: { items: number; shipments: number; returns: number; invoices: number };
}

function statusTone(status: string): StatusTone {
  switch (status) {
    case 'DELIVERED':
    case 'SHIPPED':
      return 'success';
    case 'ALLOCATED':
    case 'PARTIALLY_SHIPPED':
    case 'CONFIRMED':
      return 'info';
    case 'CANCELLED':
    case 'RETURNED':
      return 'error';
    case 'RETURN_REQUESTED':
      return 'warning';
    default:
      return 'neutral';
  }
}

function OrdersDashboardContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const filters = useMemo(() => parseSharedFilters(searchParams), [searchParams]);

  const [orders, setOrders] = useState<OrderSummaryRow[]>([]);
  const [summary, setSummary] = useState<Record<string, number>>({});
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [searchDraft, setSearchDraft] = useState(filters.q);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  useEffect(() => {
    setSearchDraft(filters.q);
  }, [filters.q]);

  const updateFilters = useCallback(
    (patch: Record<string, string | number | undefined | null>, resetPage = true) => {
      const next = buildFilterSearchParams(new URLSearchParams(searchParams.toString()), patch, { resetPage });
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(filters.page),
        limit: '25',
        ...(filters.q ? { q: filters.q } : {}),
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.sourceType ? { sourceType: filters.sourceType } : {}),
        ...(filters.channelCode ? { channelCode: filters.channelCode } : {}),
        ...(filters.from ? { from: filters.from } : {}),
        ...(filters.to ? { to: filters.to } : {}),
        ...(filters.locationId ? { locationId: filters.locationId } : {}),
      });
      const res = await apiFetch<{
        data: OrderSummaryRow[];
        meta: { total: number; totalPages: number };
        summary: Record<string, number>;
      }>(`/orders?${qs.toString()}`);
      setOrders(res.data);
      setTotal(res.meta.total);
      setTotalPages(res.meta.totalPages);
      setSummary(res.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load orders');
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBulkConfirm = async () => {
    setError(null);
    setStatusMsg(null);
    let confirmed = 0;
    for (const id of selectedIds) {
      try {
        await apiFetch(`/orders/${id}/confirm`, { method: 'POST', body: JSON.stringify({}) });
        confirmed++;
      } catch {
        // Ignore non-draft orders
      }
    }
    setBulkConfirmOpen(false);
    setSelectedIds(new Set());
    setStatusMsg(`Confirmed ${String(confirmed)} draft order(s).`);
    await load();
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setStatusMsg(null);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (const b of bytes) bin += String.fromCharCode(b);
      const base64Data = btoa(bin);
      const res = await apiFetch<{ importedCount: number; errorCount: number }>('/orders/bulk-import', {
        method: 'POST',
        body: JSON.stringify({ base64Data, idempotencyKey: `ui-ord-imp-${String(Date.now())}` }),
      });
      setImportOpen(false);
      setStatusMsg(`Bulk order import: ${String(res.importedCount)} imported, ${String(res.errorCount)} error(s).`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk order import failed');
    }
  };

  const pendingCount = (summary.DRAFT ?? 0) + (summary.CONFIRMED ?? 0);
  const activeFulfilment = (summary.ALLOCATED ?? 0) + (summary.PARTIALLY_SHIPPED ?? 0);
  const completedCount = (summary.SHIPPED ?? 0) + (summary.DELIVERED ?? 0);

  const activeFilterItems: ActiveFilterItem[] = [];
  if (filters.channelCode) {
    activeFilterItems.push({
      key: 'channelCode',
      label: 'Channel',
      value: formatStatusLabel(filters.channelCode),
      onRemove: () => updateFilters({ channelCode: '' }),
    });
  }
  if (filters.status) {
    activeFilterItems.push({
      key: 'status',
      label: 'Status',
      value: formatStatusLabel(filters.status),
      onRemove: () => updateFilters({ status: '' }),
    });
  }
  if (filters.sourceType) {
    activeFilterItems.push({
      key: 'sourceType',
      label: 'Source',
      value: formatStatusLabel(filters.sourceType),
      onRemove: () => updateFilters({ sourceType: '' }),
    });
  }
  if (filters.from) {
    activeFilterItems.push({
      key: 'from',
      label: 'From',
      value: filters.from,
      onRemove: () => updateFilters({ from: '' }),
    });
  }
  if (filters.to) {
    activeFilterItems.push({
      key: 'to',
      label: 'To',
      value: filters.to,
      onRemove: () => updateFilters({ to: '' }),
    });
  }
  if (filters.locationId) {
    activeFilterItems.push({
      key: 'locationId',
      label: 'Location',
      value: filters.locationId.slice(0, 8),
      onRemove: () => updateFilters({ locationId: '' }),
    });
  }
  if (filters.q) {
    activeFilterItems.push({
      key: 'q',
      label: 'Search',
      value: filters.q,
      onRemove: () => {
        setSearchDraft('');
        updateFilters({ q: '' });
      },
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Orders</h1>
          <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
            Unified order management across manual, retail, wholesale, website, and marketplace channels.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setImportOpen(true)}>
            <Upload className="h-4 w-4" aria-hidden="true" />
            <span>Bulk Import CSV</span>
          </Button>
          <Link
            href="/orders/new"
            className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] bg-[var(--color-primary)] px-4 text-[14px] font-medium text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)]"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>New Order</span>
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Total Orders</p>
          <p className="mt-1 text-[28px] font-semibold tabular-nums">{total}</p>
          <p className="mt-1 text-[12px] text-[var(--color-muted-foreground)]">Matching current filter</p>
        </Card>
        <Card>
          <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Draft &amp; Confirmed</p>
          <p className="mt-1 text-[28px] font-semibold tabular-nums">{pendingCount}</p>
          <p className="mt-1 text-[12px] text-[var(--color-muted-foreground)]">Awaiting warehouse allocation</p>
        </Card>
        <Card>
          <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Allocated &amp; Partial</p>
          <p className="mt-1 text-[28px] font-semibold tabular-nums">{activeFulfilment}</p>
          <p className="mt-1 text-[12px] text-[var(--color-muted-foreground)]">Stock reserved for dispatch</p>
        </Card>
        <Card>
          <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Shipped &amp; Delivered</p>
          <p className="mt-1 text-[28px] font-semibold tabular-nums">{completedCount}</p>
          <p className="mt-1 text-[12px] text-[var(--color-muted-foreground)]">Fulfilled orders</p>
        </Card>
      </div>

      <Card>
        <search>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5 sm:items-end">
            <div className="lg:col-span-2">
              <label htmlFor="ord-search" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                Search Order #, External ID, or Customer
              </label>
              <input
                id="ord-search"
                type="search"
                value={searchDraft}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchDraft(val);
                  updateFilters({ q: val });
                }}
                placeholder="ORD-... or customer name"
                className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              />
            </div>
            <div>
              <label htmlFor="ord-channel" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                Channel
              </label>
              <select
                id="ord-channel"
                value={filters.channelCode}
                onChange={(e) => updateFilters({ channelCode: e.target.value })}
                className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              >
                <option value="">All Channels</option>
                {ORDER_CHANNEL_CODES.map((c) => (
                  <option key={c} value={c}>{formatStatusLabel(c)}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="ord-status" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                Status
              </label>
              <select
                id="ord-status"
                value={filters.status}
                onChange={(e) => updateFilters({ status: e.target.value })}
                className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              >
                <option value="">All Statuses</option>
                {['DRAFT', 'CONFIRMED', 'ALLOCATED', 'PARTIALLY_SHIPPED', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'RETURN_REQUESTED', 'RETURNED'].map(
                  (s) => (
                    <option key={s} value={s}>{formatStatusLabel(s)}</option>
                  ),
                )}
              </select>
            </div>
            <div>
              <label htmlFor="ord-source" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                Source
              </label>
              <select
                id="ord-source"
                value={filters.sourceType}
                onChange={(e) => updateFilters({ sourceType: e.target.value })}
                className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              >
                <option value="">All Sources</option>
                {['MANUAL', 'LOCAL_SHOP', 'WHOLESALE', 'WEBSITE', 'MARKETPLACE', 'BULK_IMPORT'].map((s) => (
                  <option key={s} value={s}>{formatStatusLabel(s)}</option>
                ))}
              </select>
            </div>
          </div>
        </search>
        <ActiveFilterBar
          className="mt-3"
          items={activeFilterItems}
          onResetAll={() => {
            setSearchDraft('');
            router.replace(pathname, { scroll: false });
          }}
        />
        {selectedIds.size > 0 && (
          <div className="mt-3 flex items-center justify-between rounded-[8px] bg-[var(--color-secondary-surface)] px-3 py-2 text-[13px]">
            <span>{selectedIds.size} order(s) selected</span>
            <Button size="sm" onClick={() => setBulkConfirmOpen(true)}>
              Bulk Confirm Drafts
            </Button>
          </div>
        )}
      </Card>

      {statusMsg && (
        <div role="status" className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-[13px]">
          {statusMsg}
        </div>
      )}
      {error && <ErrorState message={error} />}

      {loading ? (
        <LoadingSkeleton rows={6} />
      ) : orders.length === 0 ? (
        <EmptyState
          title="No orders found"
          description="Create a manual, retail, or wholesale order, or import orders via CSV."
        />
      ) : (
        <Card>
          <div className="space-y-3 md:hidden">
            {orders.map((o) => (
              <Link
                key={o.id}
                href={`/orders/${o.id}`}
                className="block rounded-[8px] border border-[var(--color-border)] p-3 text-[13px]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono text-[12px] font-semibold">{o.orderNumber}</p>
                    <p className="text-[var(--color-muted-foreground)]">{o.customer?.fullName ?? 'Walk-in / Direct'}</p>
                  </div>
                  <StatusIndicator tone={statusTone(o.status)} label={formatStatusLabel(o.status)} />
                </div>
                <div className="mt-2 flex items-center justify-between border-t border-[var(--color-border)] pt-2 text-[12px]">
                  <span>{formatStatusLabel(o.channelCode)} · {o._count.items} item(s)</span>
                  <span className="font-semibold tabular-nums">{formatInrFromPaise(Number(o.totalPaise))}</span>
                </div>
              </Link>
            ))}
          </div>

          <div className="hidden md:block">
            <DataTableWrapper label="Orders list">
              <thead>
                <tr>
                  <TableHeadCell>Select</TableHeadCell>
                  <TableHeadCell>Order #</TableHeadCell>
                  <TableHeadCell>Source / Channel</TableHeadCell>
                  <TableHeadCell>Customer</TableHeadCell>
                  <TableHeadCell numeric>Items</TableHeadCell>
                  <TableHeadCell numeric>Total</TableHeadCell>
                  <TableHeadCell>Status</TableHeadCell>
                  <TableHeadCell>Actions</TableHeadCell>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id}>
                    <TableCell>
                      <input
                        type="checkbox"
                        aria-label={`Select order ${o.orderNumber}`}
                        checked={selectedIds.has(o.id)}
                        onChange={() => toggleSelect(o.id)}
                      />
                    </TableCell>
                    <TableCell mono>
                      <Link href={`/orders/${o.id}`} className="font-medium text-[var(--color-primary)] hover:underline">
                        {o.orderNumber}
                      </Link>
                    </TableCell>
                    <TableCell>{formatStatusLabel(o.sourceType)} / {formatStatusLabel(o.channelCode)}</TableCell>
                    <TableCell>{o.customer?.fullName ?? 'Walk-in / Direct'}</TableCell>
                    <TableCell numeric>{o._count.items}</TableCell>
                    <TableCell numeric>{formatInrFromPaise(Number(o.totalPaise))}</TableCell>
                    <TableCell>
                      <StatusIndicator tone={statusTone(o.status)} label={formatStatusLabel(o.status)} />
                    </TableCell>
                    <TableCell>
                      <Link href={`/orders/${o.id}`} className="text-[12px] font-medium text-[var(--color-primary)] hover:underline">
                        Manage
                      </Link>
                    </TableCell>
                  </tr>
                ))}
              </tbody>
            </DataTableWrapper>
          </div>

          <div className="mt-4 flex items-center justify-between text-[13px] text-[var(--color-muted-foreground)]">
            <span>Page {filters.page} of {totalPages}</span>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={filters.page <= 1} onClick={() => updateFilters({ page: filters.page - 1 }, false)}>Previous</Button>
              <Button variant="secondary" disabled={filters.page >= totalPages} onClick={() => updateFilters({ page: filters.page + 1 }, false)}>Next</Button>
            </div>
          </div>
        </Card>
      )}

      <Dialog
        open={bulkConfirmOpen}
        onClose={() => setBulkConfirmOpen(false)}
        title="Confirm Selected Draft Orders"
      >
        <p className="text-[14px] text-[var(--color-muted-foreground)]">
          Confirm {selectedIds.size} selected order(s)? Only DRAFT orders will be transitioned to CONFIRMED.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setBulkConfirmOpen(false)}>Cancel</Button>
          <Button onClick={handleBulkConfirm}>Confirm Orders</Button>
        </div>
      </Dialog>

      <Dialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="Bulk Order CSV Import"
      >
        <p className="text-[13px] text-[var(--color-muted-foreground)]">
          Upload a CSV with headers: <code className="font-mono">external_order_id,channel_code,master_sku,quantity,unit_price_inr,discount_inr,gst_type</code>.
        </p>
        <div className="mt-4">
          <label htmlFor="ord-csv-upload" className="mb-1 block text-[12px] font-medium">Select CSV File</label>
          <input id="ord-csv-upload" type="file" accept=".csv" onChange={handleCsvUpload} className="text-[13px]" />
        </div>
      </Dialog>
    </div>
  );
}

export default function OrdersDashboardPage() {
  return (
    <Suspense fallback={<LoadingSkeleton rows={6} />}>
      <OrdersDashboardContent />
    </Suspense>
  );
}
