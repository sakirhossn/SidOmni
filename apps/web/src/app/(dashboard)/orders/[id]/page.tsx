'use client';

import { Download, FileText, PackageCheck, RotateCcw, Truck, XCircle } from 'lucide-react';
import { useParams } from 'next/navigation';
import React, { useCallback, useEffect, useState } from 'react';
import { StatusIndicator, type StatusTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch, getApiUrl } from '@/lib/api-client';
import { formatInrFromPaise, hasPermission, type RoleCode } from '@sidomni/shared';

interface OrderDetail {
  id: string;
  orderNumber: string;
  externalOrderId: string | null;
  sourceType: string;
  channelCode: string;
  status: string;
  returnStatus?: string;
  refundStatus?: string;
  gstType: string;
  allocatedLocationId: string | null;
  subtotalPaise: string;
  discountPaise: string;
  taxPaise: string;
  shippingPaise: string;
  totalPaise: string;
  notes: string | null;
  customer: { fullName: string; customerCode: string; phone: string | null; gstin: string | null } | null;
  items: Array<{
    id: string;
    skuSnapshot: string;
    productNameSnapshot: string;
    hsnCodeSnapshot: string | null;
    gstRateBps: number;
    quantity: number;
    reservedQty: number;
    shippedQty: number;
    cancelledQty: number;
    returnedQty: number;
    lineTotalPaise: string;
  }>;
  shipments: Array<{ id: string; shipmentNumber: string; status: string; carrierName: string | null; trackingNumber: string | null }>;
  returns: Array<{ id: string; returnNumber: string; status: string; disposition: string; refundAmountPaise: string; refundReference?: string | null }>;
  invoices: Array<{ id: string; invoiceNumber: string; documentType?: string; status: string; totalPaise: string }>;
  events: Array<{ id: string; eventType: string; summary: string; createdAt: string }>;
}

interface LocationOption {
  id: string;
  code: string;
  name: string;
}

function makeKey(prefix: string): string {
  const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${String(Date.now())}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

function badgeTone(status: string): StatusTone {
  switch (status) {
    case 'DELIVERED':
    case 'SHIPPED':
    case 'RETURNED':
    case 'REFUNDED':
      return 'success';
    case 'CANCELLED':
      return 'error';
    case 'PARTIAL_REQUESTED':
    case 'REQUESTED':
    case 'PARTIAL_RETURNED':
    case 'PENDING':
    case 'PARTIALLY_REFUNDED':
      return 'warning';
    case 'NONE':
      return 'neutral';
    default:
      return 'info';
  }
}

export default function OrderDetailPage() {
  const params = useParams<{ id: string }>();
  const orderId = params.id;
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [role, setRole] = useState<RoleCode | null>(null);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [allocLocationId, setAllocLocationId] = useState('');
  const [carrier, setCarrier] = useState('');
  const [tracking, setTracking] = useState('');
  const [shipQtys, setShipQtys] = useState<Record<string, number>>({});
  const [retQtys, setRetQtys] = useState<Record<string, number>>({});
  const [cancelReason, setCancelReason] = useState('');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [retDisposition, setRetDisposition] = useState<'RESTOCK' | 'DAMAGED'>('RESTOCK');
  const [retReason, setRetReason] = useState('');
  const [refundRefs, setRefundRefs] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Stable retry keys per action; rotated only on success or input change
  const [retryKeys, setRetryKeys] = useState<Record<string, string>>(() => ({
    alloc: makeKey('ui-alloc'),
    ship: makeKey('ui-ship'),
    cancel: makeKey('ui-cancel'),
    ret: makeKey('ui-ret'),
    invoice: makeKey('ui-inv'),
  }));

  const rotateKey = (slot: string) => {
    setRetryKeys((prev) => ({ ...prev, [slot]: makeKey(`ui-${slot}`) }));
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ord, locs, me] = await Promise.all([
        apiFetch<OrderDetail>(`/orders/${orderId}`),
        apiFetch<{ data: LocationOption[] }>('/locations'),
        apiFetch<{ role: RoleCode }>('/auth/me').catch(() => ({ role: null })),
      ]);
      setOrder(ord);
      setLocations(locs.data);
      if (me.role) setRole(me.role);
      if (!allocLocationId && (ord.allocatedLocationId || locs.data[0]?.id)) {
        setAllocLocationId(ord.allocatedLocationId ?? locs.data[0]?.id ?? '');
      }
      const initialShip: Record<string, number> = {};
      const initialRet: Record<string, number> = {};
      for (const it of ord.items) {
        const rem = it.quantity - it.shippedQty - it.cancelledQty;
        if (rem > 0) initialShip[it.id] = rem;
        const retRem = it.shippedQty - it.returnedQty;
        if (retRem > 0) initialRet[it.id] = retRem;
      }
      setShipQtys(initialShip);
      setRetQtys(initialRet);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load order');
    } finally {
      setLoading(false);
    }
  }, [orderId, allocLocationId]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (actionKey: string, retrySlot: string | null, path: string, body: unknown, msg: string) => {
    setError(null);
    setStatusMsg(null);
    setPendingAction(actionKey);
    try {
      await apiFetch(path, { method: 'POST', body: JSON.stringify(body) });
      if (retrySlot) rotateKey(retrySlot);
      setStatusMsg(msg);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operation failed. You can safely retry with the same inputs.');
    } finally {
      setPendingAction(null);
    }
  };

  if (loading) return <LoadingSkeleton rows={6} />;
  if (!order) return <ErrorState message={error ?? 'Order not found'} />;

  const apiUrl = getApiUrl();
  const canManageOrders = role ? hasPermission(role, 'order:manage') : true;
  const canOperateWarehouse = role ? hasPermission(role, 'warehouse:operate') : true;
  const canApproveRefund = role ? hasPermission(role, 'refund:approve') : true;

  const shippableItems = order.items.filter((it) => it.quantity - it.shippedQty - it.cancelledQty > 0);
  const returnableItems = order.items.filter((it) => it.shippedQty - it.returnedQty > 0);
  const totalActiveUnits = order.items.reduce((acc, it) => acc + Math.max(0, it.quantity - it.cancelledQty), 0);
  const totalShippedUnits = order.items.reduce((acc, it) => acc + it.shippedQty, 0);
  const shipmentPct = totalActiveUnits > 0 ? Math.min(100, Math.round((totalShippedUnits / totalActiveUnits) * 100)) : 0;
  const isBusy = pendingAction !== null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-mono text-[24px] font-semibold text-[var(--color-foreground)]">{order.orderNumber}</h1>
            <StatusIndicator tone={badgeTone(order.status)} label={`Fulfilment: ${order.status}`} />
            {order.returnStatus && order.returnStatus !== 'NONE' && (
              <StatusIndicator tone={badgeTone(order.returnStatus)} label={`Return: ${order.returnStatus}`} />
            )}
            {order.refundStatus && order.refundStatus !== 'NONE' && (
              <StatusIndicator tone={badgeTone(order.refundStatus)} label={`Refund: ${order.refundStatus}`} />
            )}
          </div>
          <p className="mt-1 text-[13px] text-[var(--color-muted-foreground)]">
            {order.sourceType} / {order.channelCode} · Customer: {order.customer?.fullName ?? 'Walk-in / Direct'} · GST: {order.gstType}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {order.status === 'DRAFT' && canManageOrders && (
            <Button
              disabled={isBusy}
              onClick={() => void act('confirm', null, `/orders/${order.id}/confirm`, {}, 'Order confirmed.')}
            >
              {pendingAction === 'confirm' ? 'Confirming...' : 'Confirm Order'}
            </Button>
          )}
          {order.status !== 'DRAFT' &&
            order.status !== 'CANCELLED' &&
            !order.invoices.some((i) => i.status === 'ISSUED' && i.documentType !== 'CREDIT_NOTE') &&
            canManageOrders && (
              <Button
                variant="secondary"
                disabled={isBusy}
                onClick={() =>
                  void act('invoice', 'invoice', `/orders/${order.id}/invoice`, { idempotencyKey: retryKeys.invoice }, 'Tax invoice issued.')
                }
              >
                <FileText className="h-4 w-4" aria-hidden="true" />
                <span>{pendingAction === 'invoice' ? 'Issuing...' : 'Issue Invoice'}</span>
              </Button>
            )}
          {!['DELIVERED', 'CANCELLED', 'RETURNED'].includes(order.status) && canManageOrders && (
            <Button variant="destructive" disabled={isBusy} onClick={() => setCancelOpen(true)}>
              <XCircle className="h-4 w-4" aria-hidden="true" />
              <span>Cancel Unfulfilled</span>
            </Button>
          )}
        </div>
      </div>

      {statusMsg && (
        <div role="status" className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-[13px]">
          {statusMsg}
        </div>
      )}
      {error && <ErrorState message={error} />}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-6">
        <Card><p className="text-[12px] text-[var(--color-muted-foreground)]">Subtotal</p><p className="mt-1 text-[18px] font-semibold tabular-nums">{formatInrFromPaise(Number(order.subtotalPaise))}</p></Card>
        <Card><p className="text-[12px] text-[var(--color-muted-foreground)]">Discount</p><p className="mt-1 text-[18px] font-semibold tabular-nums">{formatInrFromPaise(Number(order.discountPaise))}</p></Card>
        <Card><p className="text-[12px] text-[var(--color-muted-foreground)]">GST Tax</p><p className="mt-1 text-[18px] font-semibold tabular-nums">{formatInrFromPaise(Number(order.taxPaise))}</p></Card>
        <Card><p className="text-[12px] text-[var(--color-muted-foreground)]">Shipping</p><p className="mt-1 text-[18px] font-semibold tabular-nums">{formatInrFromPaise(Number(order.shippingPaise))}</p></Card>
        <Card><p className="text-[12px] text-[var(--color-muted-foreground)]">Grand Total</p><p className="mt-1 text-[20px] font-semibold tabular-nums">{formatInrFromPaise(Number(order.totalPaise))}</p></Card>
        <Card>
          <p className="text-[12px] text-[var(--color-muted-foreground)]">Shipment Progress</p>
          <p className="mt-1 text-[16px] font-semibold tabular-nums">
            {totalShippedUnits} / {totalActiveUnits} ({shipmentPct}%)
          </p>
          <div
            role="progressbar"
            aria-valuenow={shipmentPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`Shipment progress ${String(shipmentPct)}%`}
            className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[var(--color-secondary-surface)]"
          >
            <div className="h-full bg-[var(--color-primary)] transition-all" style={{ width: `${String(shipmentPct)}%` }} />
          </div>
        </Card>
      </div>

      <Card>
        <h2 className="mb-3 text-[16px] font-semibold">Order Items</h2>
        <DataTableWrapper label="Order items">
          <thead>
            <tr>
              <TableHeadCell>SKU</TableHeadCell>
              <TableHeadCell>Product</TableHeadCell>
              <TableHeadCell>HSN</TableHeadCell>
              <TableHeadCell numeric>Qty</TableHeadCell>
              <TableHeadCell numeric>Reserved</TableHeadCell>
              <TableHeadCell numeric>Shipped</TableHeadCell>
              <TableHeadCell numeric>Cancelled</TableHeadCell>
              <TableHeadCell numeric>Returned</TableHeadCell>
              <TableHeadCell numeric>Line Total</TableHeadCell>
            </tr>
          </thead>
          <tbody>
            {order.items.map((it) => (
              <tr key={it.id}>
                <TableCell mono>{it.skuSnapshot}</TableCell>
                <TableCell>{it.productNameSnapshot}</TableCell>
                <TableCell mono>{it.hsnCodeSnapshot ?? '—'}</TableCell>
                <TableCell numeric>{it.quantity}</TableCell>
                <TableCell numeric>{it.reservedQty}</TableCell>
                <TableCell numeric>{it.shippedQty}</TableCell>
                <TableCell numeric>{it.cancelledQty}</TableCell>
                <TableCell numeric>{it.returnedQty}</TableCell>
                <TableCell numeric>{formatInrFromPaise(Number(it.lineTotalPaise))}</TableCell>
              </tr>
            ))}
          </tbody>
        </DataTableWrapper>
      </Card>

      {shippableItems.length > 0 && !['CANCELLED', 'DELIVERED', 'RETURNED'].includes(order.status) && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {canManageOrders && (
            <Card>
              <h2 className="mb-3 text-[16px] font-semibold">1. Warehouse Allocation &amp; Stock Reservation</h2>
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-[220px] flex-1">
                  <label htmlFor="alloc-loc" className="mb-1 block text-[12px] font-medium">Fulfilment Warehouse</label>
                  <select
                    id="alloc-loc"
                    value={allocLocationId}
                    onChange={(e) => {
                      setAllocLocationId(e.target.value);
                      rotateKey('alloc');
                    }}
                    className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
                  >
                    {locations.map((l) => (
                      <option key={l.id} value={l.id}>{l.code} — {l.name}</option>
                    ))}
                  </select>
                </div>
                <Button
                  disabled={isBusy || !allocLocationId}
                  onClick={() =>
                    void act(
                      'alloc',
                      'alloc',
                      `/orders/${order.id}/allocate`,
                      { locationId: allocLocationId, idempotencyKey: retryKeys.alloc },
                      'Stock reserved for order.',
                    )
                  }
                >
                  <PackageCheck className="h-4 w-4" aria-hidden="true" />
                  <span>{pendingAction === 'alloc' ? 'Reserving...' : 'Reserve Stock'}</span>
                </Button>
              </div>
            </Card>
          )}

          {(canManageOrders || canOperateWarehouse) && (
            <Card>
              <h2 className="mb-3 text-[16px] font-semibold">2. Partial / Full Shipment Dispatch</h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="ship-carrier" className="mb-1 block text-[12px] font-medium">Carrier Name</label>
                  <input
                    id="ship-carrier"
                    placeholder="e.g. Delhivery"
                    value={carrier}
                    onChange={(e) => {
                      setCarrier(e.target.value);
                      rotateKey('ship');
                    }}
                    className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
                  />
                </div>
                <div>
                  <label htmlFor="ship-tracking" className="mb-1 block text-[12px] font-medium">Tracking Number</label>
                  <input
                    id="ship-tracking"
                    placeholder="Tracking #"
                    value={tracking}
                    onChange={(e) => {
                      setTracking(e.target.value);
                      rotateKey('ship');
                    }}
                    className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[14px]"
                  />
                </div>
              </div>
              <div className="mt-3 space-y-2">
                {shippableItems.map((it) => {
                  const maxRem = Math.min(it.quantity - it.shippedQty - it.cancelledQty, it.reservedQty);
                  return (
                    <div key={it.id} className="flex items-center justify-between gap-2 text-[13px]">
                      <label htmlFor={`ship-qty-${it.id}`} className="font-mono">
                        {it.skuSnapshot}{' '}
                        <span className="text-[12px] text-[var(--color-muted-foreground)]">
                          (reserved {it.reservedQty} / rem {it.quantity - it.shippedQty - it.cancelledQty})
                        </span>
                      </label>
                      <input
                        id={`ship-qty-${it.id}`}
                        type="number"
                        min={0}
                        max={maxRem}
                        disabled={maxRem === 0}
                        value={Math.min(shipQtys[it.id] ?? 0, maxRem)}
                        onChange={(e) => {
                          setShipQtys((prev) => ({ ...prev, [it.id]: Number(e.target.value) }));
                          rotateKey('ship');
                        }}
                        className="min-h-[36px] w-24 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-right tabular-nums disabled:opacity-50"
                      />
                    </div>
                  );
                })}
              </div>
              {shippableItems.every((it) => it.reservedQty <= 0) && (
                <p role="status" className="mt-2 text-[12px] text-[var(--color-warning)]">
                  No active stock reservation. Reserve stock in step 1 before dispatching.
                </p>
              )}
              <div className="mt-3">
                <Button
                  disabled={isBusy || shippableItems.every((it) => it.reservedQty <= 0)}
                  onClick={() => {
                    const items = shippableItems
                      .map((it) => ({
                        orderItemId: it.id,
                        quantity: Math.min(shipQtys[it.id] ?? 0, it.reservedQty, it.quantity - it.shippedQty - it.cancelledQty),
                      }))
                      .filter((x) => x.quantity > 0);
                    if (items.length === 0) {
                      setError('Enter a positive reserved shipment quantity for at least one item.');
                      return;
                    }
                    void act(
                      'ship',
                      'ship',
                      `/orders/${order.id}/shipments`,
                      {
                        locationId: allocLocationId || undefined,
                        carrierName: carrier || undefined,
                        trackingNumber: tracking || undefined,
                        idempotencyKey: retryKeys.ship,
                        items,
                      },
                      'Shipment dispatched and physical stock consumed.',
                    );
                  }}
                >
                  <Truck className="h-4 w-4" aria-hidden="true" />
                  <span>{pendingAction === 'ship' ? 'Dispatching...' : 'Dispatch Shipment'}</span>
                </Button>
              </div>
            </Card>
          )}
        </div>
      )}

      {(order.shipments.length > 0 || order.invoices.length > 0 || order.returns.length > 0 || returnableItems.length > 0) && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <Card>
            <h2 className="mb-2 text-[15px] font-semibold">Shipments ({order.shipments.length})</h2>
            <ul className="space-y-2 text-[13px]">
              {order.shipments.map((s) => (
                <li key={s.id} className="space-y-1 border-b border-[var(--color-border)] pb-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="font-mono font-medium">{s.shipmentNumber}</p>
                      <p className="text-[12px] text-[var(--color-muted-foreground)]">{s.carrierName ?? 'Direct'} · {s.status}</p>
                    </div>
                    {s.status === 'DISPATCHED' && (canManageOrders || canOperateWarehouse) && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={isBusy}
                        onClick={() =>
                          void act(`deliver-${s.id}`, null, `/orders/shipments/${s.id}/deliver`, {}, 'Shipment marked delivered.')
                        }
                      >
                        {pendingAction === `deliver-${s.id}` ? 'Updating...' : 'Deliver'}
                      </Button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-3 text-[12px]">
                    <a
                      href={`${apiUrl}/api/v1/orders/shipments/${s.id}/packing-slip/html`}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium text-[var(--color-primary)] hover:underline"
                    >
                      Packing Slip HTML
                    </a>
                    <a
                      href={`${apiUrl}/api/v1/orders/shipments/${s.id}/packing-slip/pdf`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-[var(--color-primary)] hover:underline"
                    >
                      <Download className="h-3 w-3" aria-hidden="true" />
                      Packing Slip PDF
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          </Card>

          <Card>
            <h2 className="mb-2 text-[15px] font-semibold">Invoices &amp; Credit Notes ({order.invoices.length})</h2>
            <ul className="space-y-2 text-[13px]">
              {order.invoices.map((inv) => (
                <li key={inv.id} className="flex items-center justify-between gap-2 border-b border-[var(--color-border)] pb-2">
                  <div>
                    <p className="font-mono font-medium">{inv.invoiceNumber}</p>
                    <p className="text-[12px] text-[var(--color-muted-foreground)]">
                      {inv.documentType ?? 'TAX_INVOICE'} · {inv.status} · {formatInrFromPaise(Number(inv.totalPaise))}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1 text-[12px]">
                    <a
                      href={`${apiUrl}/api/v1/orders/invoices/${inv.id}/html`}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium text-[var(--color-primary)] hover:underline"
                    >
                      View HTML
                    </a>
                    <a
                      href={`${apiUrl}/api/v1/orders/invoices/${inv.id}/pdf`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-[var(--color-primary)] hover:underline"
                    >
                      <Download className="h-3 w-3" aria-hidden="true" />
                      Download PDF
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          </Card>

          <Card>
            <h2 className="mb-2 text-[15px] font-semibold">Returns &amp; Manual Refund Records ({order.returns.length})</h2>
            <ul className="space-y-2 text-[13px]">
              {order.returns.map((r) => (
                <li key={r.id} className="space-y-1 border-b border-[var(--color-border)] pb-2">
                  <p className="font-mono font-medium">{r.returnNumber} ({r.disposition})</p>
                  <p className="text-[12px] text-[var(--color-muted-foreground)]">
                    {r.status} · {formatInrFromPaise(Number(r.refundAmountPaise))}
                    {r.refundReference ? ` · Ref: ${r.refundReference}` : ''}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {r.status === 'REQUESTED' && canApproveRefund && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={isBusy}
                        onClick={() =>
                          void act(`receive-${r.id}`, null, `/orders/returns/${r.id}/receive`, {}, 'Return received into inventory.')
                        }
                      >
                        {pendingAction === `receive-${r.id}` ? 'Receiving...' : 'Receive & Restock'}
                      </Button>
                    )}
                    {r.status === 'RECEIVED' && canApproveRefund && (
                      <div className="flex flex-wrap items-center gap-1">
                        <label htmlFor={`refund-ref-${r.id}`} className="sr-only">External Refund Reference</label>
                        <input
                          id={`refund-ref-${r.id}`}
                          placeholder="UTR / Bank Ref"
                          value={refundRefs[r.id] ?? ''}
                          onChange={(e) => setRefundRefs((prev) => ({ ...prev, [r.id]: e.target.value }))}
                          className="min-h-[32px] w-32 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[12px]"
                        />
                        <Button
                          size="sm"
                          disabled={isBusy}
                          onClick={() => {
                            const ref = (refundRefs[r.id] ?? '').trim();
                            if (ref.length < 4) {
                              setError('Enter a valid external refund reference (at least 4 characters).');
                              return;
                            }
                            void act(
                              `refund-${r.id}`,
                              null,
                              `/orders/returns/${r.id}/refund`,
                              { refundReference: ref },
                              'Manual refund record saved (no payment gateway transfer executed).',
                            );
                          }}
                        >
                          {pendingAction === `refund-${r.id}` ? 'Saving...' : 'Record Refund'}
                        </Button>
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {returnableItems.length > 0 && canManageOrders && (
              <div className="mt-3 space-y-2 border-t border-[var(--color-border)] pt-3">
                <p className="text-[12px] font-medium">Request Partial or Full Return</p>
                <div className="space-y-2">
                  {returnableItems.map((it) => {
                    const maxRet = it.shippedQty - it.returnedQty;
                    return (
                      <div key={it.id} className="flex items-center justify-between gap-2 text-[12px]">
                        <label htmlFor={`ret-qty-${it.id}`} className="font-mono">
                          {it.skuSnapshot} (max {maxRet})
                        </label>
                        <input
                          id={`ret-qty-${it.id}`}
                          type="number"
                          min={0}
                          max={maxRet}
                          value={retQtys[it.id] ?? 0}
                          onChange={(e) => {
                            setRetQtys((prev) => ({ ...prev, [it.id]: Number(e.target.value) }));
                            rotateKey('ret');
                          }}
                          className="min-h-[32px] w-20 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-right tabular-nums"
                        />
                      </div>
                    );
                  })}
                </div>
                <div className="flex flex-wrap gap-2">
                  <label htmlFor="ret-disposition" className="sr-only">Return disposition</label>
                  <select
                    id="ret-disposition"
                    value={retDisposition}
                    onChange={(e) => {
                      setRetDisposition(e.target.value as 'RESTOCK' | 'DAMAGED');
                      rotateKey('ret');
                    }}
                    className="min-h-[36px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[12px]"
                  >
                    <option value="RESTOCK">RESTOCK</option>
                    <option value="DAMAGED">DAMAGED</option>
                  </select>
                  <label htmlFor="ret-reason" className="sr-only">Return reason</label>
                  <input
                    id="ret-reason"
                    placeholder="Return reason"
                    value={retReason}
                    onChange={(e) => {
                      setRetReason(e.target.value);
                      rotateKey('ret');
                    }}
                    className="min-h-[36px] flex-1 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[12px]"
                  />
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isBusy}
                  onClick={() => {
                    const items = returnableItems
                      .map((it) => ({ orderItemId: it.id, quantity: retQtys[it.id] ?? 0 }))
                      .filter((x) => x.quantity > 0);
                    if (items.length === 0) {
                      setError('Enter a positive return quantity for at least one item.');
                      return;
                    }
                    void act(
                      'ret',
                      'ret',
                      `/orders/${order.id}/returns`,
                      {
                        locationId: allocLocationId || order.allocatedLocationId,
                        disposition: retDisposition,
                        reason: retReason.trim() || 'Customer return',
                        idempotencyKey: retryKeys.ret,
                        items,
                      },
                      'Return requested.',
                    );
                  }}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{pendingAction === 'ret' ? 'Creating...' : 'Create Return'}</span>
                </Button>
              </div>
            )}
          </Card>
        </div>
      )}

      <Card>
        <h2 className="mb-3 text-[16px] font-semibold">Order Activity Timeline</h2>
        <ul className="space-y-2 text-[13px]">
          {order.events.map((ev) => (
            <li key={ev.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] pb-2">
              <div>
                <span className="font-mono text-[11px] font-semibold text-[var(--color-primary)]">{ev.eventType}</span>{' '}
                <span>{ev.summary}</span>
              </div>
              <span className="text-[12px] text-[var(--color-muted-foreground)]">{new Date(ev.createdAt).toLocaleString('en-IN')}</span>
            </li>
          ))}
        </ul>
      </Card>

      <Dialog open={cancelOpen} onClose={() => setCancelOpen(false)} title="Cancel Unfulfilled Quantities">
        <p className="text-[13px] text-[var(--color-muted-foreground)]">
          This will cancel any unshipped units and release their reserved stock back to Available-to-Sell.
        </p>
        <label htmlFor="cancel-reason-input" className="mt-3 block text-[12px] font-medium">
          Cancellation Reason
        </label>
        <input
          id="cancel-reason-input"
          placeholder="Cancellation reason"
          value={cancelReason}
          onChange={(e) => {
            setCancelReason(e.target.value);
            rotateKey('cancel');
          }}
          className="mt-1 min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
        />
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" disabled={isBusy} onClick={() => setCancelOpen(false)}>Keep Order</Button>
          <Button
            variant="destructive"
            disabled={isBusy}
            onClick={() => {
              setCancelOpen(false);
              void act(
                'cancel',
                'cancel',
                `/orders/${order.id}/cancel`,
                { reason: cancelReason.trim() || 'Cancelled by operator', idempotencyKey: retryKeys.cancel },
                'Unfulfilled quantities cancelled and reservations released.',
              );
            }}
          >
            {pendingAction === 'cancel' ? 'Cancelling...' : 'Confirm Cancellation'}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
