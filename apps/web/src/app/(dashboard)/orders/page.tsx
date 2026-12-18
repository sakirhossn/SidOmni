'use client';

import { Plus, Upload } from 'lucide-react';
import Link from 'next/link';
import React, { useCallback, useEffect, useState } from 'react';
import { StatusIndicator, type StatusTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch } from '@/lib/api-client';
import { formatStatusLabel } from '@/lib/presentation';
import { formatInrFromPaise } from '@sidomni/shared';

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

export default function OrdersDashboardPage() {
  const [orders, setOrders] = useState<OrderSummaryRow[]>([]);
  const [summary, setSummary] = useState<Record<string, number>>({});
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        limit: '25',
        ...(q.trim() ? { q: q.trim() } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(sourceFilter ? { sourceType: sourceFilter } : {}),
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
  }, [page, q, statusFilter, sourceFilter]);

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
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 sm:items-end">
            <div className="sm:col-span-2">
              <label htmlFor="ord-search" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                Search Order #, External ID, or Customer
              </label>
              <input
                id="ord-search"
                type="search"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setPage(1);
                }}
                placeholder="ORD-... or customer name"
                className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              />
            </div>
            <div>
              <label htmlFor="ord-status" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                Status
              </label>
              <select
                id="ord-status"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              >
                <option value="">All Statuses</option>
                {['DRAFT', 'CONFIRMED', 'ALLOCATED', 'PARTIALLY_SHIPPED', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'RETURN_REQUESTED', 'RETURNED'].map(
                  (s) => (
                    <option key={s} value={s}>{s}</option>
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
                value={sourceFilter}
                onChange={(e) => {
                  setSourceFilter(e.target.value);
                  setPage(1);
                }}
                className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              >
                <option value="">All Sources</option>
                {['MANUAL', 'LOCAL_SHOP', 'WHOLESALE', 'WEBSITE', 'MARKETPLACE', 'BULK_IMPORT'].map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
          </div>
        </search>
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
            <span>Page {page} of {totalPages}</span>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <Button variant="secondary" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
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
