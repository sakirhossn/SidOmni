'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { hasPermission, type RoleCode } from '@sidomni/shared';
import { RotateCcw } from 'lucide-react';
import { apiFetch } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { StatusIndicator } from '@/components/ui/badge';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';

interface ReturnItemRow {
  id: string;
  variantId: string;
  quantity: number;
  restockQty: number;
  damagedQty: number;
  rejectedQty: number;
  condition: string;
}

interface OrderReturnRow {
  id: string;
  returnNumber: string;
  returnType: string;
  status: string;
  disposition: string;
  reason: string;
  refundAmountPaise: string;
  refundReference: string | null;
  order: { id: string; orderNumber: string; channelCode: string };
  items: ReturnItemRow[];
}

function formatInr(paise: string | number | bigint): string {
  return `₹${(Number(paise) / 100).toFixed(2)}`;
}

const ctrlCls =
  'min-h-[44px] sm:min-h-[38px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[14px]';

export default function ReturnsPage() {
  const [role, setRole] = useState<RoleCode | null>(null);
  const [returns, setReturns] = useState<OrderReturnRow[]>([]);
  const [filterType, setFilterType] = useState<string>('ALL');
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [refundRefs, setRefundRefs] = useState<Record<string, string>>({});
  const [inspInputs, setInspInputs] = useState<Record<string, { restock: string; damaged: string; rejected: string }>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [me, list] = await Promise.all([
        apiFetch<{ role: RoleCode | null }>('/auth/me').catch(() => ({ role: null })),
        apiFetch<OrderReturnRow[]>('/orders/returns'),
      ]);
      if (me.role) setRole(me.role);
      setReturns(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load returns');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runAction = async (key: string, fn: () => Promise<void>, msg: string) => {
    setBusyKey(key);
    setError(null);
    setStatusMsg(null);
    try {
      await fn();
      setStatusMsg(msg);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Return action failed');
    } finally {
      setBusyKey(null);
    }
  };

  const canApproveRefund = role ? hasPermission(role, 'refund:approve') : false;
  const filtered = filterType === 'ALL' ? returns : returns.filter((r) => r.returnType === filterType);

  if (loading && returns.length === 0) return <LoadingSkeleton rows={5} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Returns &amp; RTO Management</h1>
          <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
            Inspect marketplace, website, manual, and POS returns/RTOs, split restock/damaged/rejected units, and approve refunds.
          </p>
        </div>
        <div className="w-full sm:w-56">
          <select aria-label="Filter return type" className={ctrlCls} value={filterType} onChange={(e) => setFilterType(e.target.value)}>
            <option value="ALL">All Types ({returns.length})</option>
            <option value="CUSTOMER_RETURN">Customer Returns</option>
            <option value="RTO">Return to Origin (RTO)</option>
          </select>
        </div>
      </div>

      {statusMsg && (
        <div role="status" className="rounded-[8px] border border-[var(--color-primary)] bg-[var(--color-surface)] px-4 py-3 text-[13px]">
          {statusMsg}
        </div>
      )}
      {error && <ErrorState message={error} onRetry={() => void load()} />}

      <Card>
        <div className="flex items-center gap-2 pb-3">
          <RotateCcw className="h-4 w-4 text-[var(--color-muted-foreground)]" aria-hidden="true" />
          <h2 className="text-[16px] font-semibold">Return &amp; RTO Queue ({filtered.length})</h2>
        </div>
        {filtered.length === 0 ? (
          <EmptyState title="No returns found" description="Customer returns and RTO shipments will appear here." />
        ) : (
          <div className="space-y-4">
            {filtered.map((ret) => (
              <div key={ret.id} className="rounded-[8px] border border-[var(--color-border)] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-mono text-[14px] font-semibold">{ret.returnNumber}</span>
                    <span className="ml-2 text-[12px] text-[var(--color-muted-foreground)]">
                      Order {ret.order.orderNumber} ({ret.order.channelCode}) · {ret.returnType}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[13px] font-semibold tabular-nums">{formatInr(ret.refundAmountPaise)}</span>
                    <StatusIndicator
                      tone={ret.status === 'REFUNDED' || ret.status === 'RECEIVED' ? 'success' : ret.status === 'REJECTED' ? 'error' : 'warning'}
                      label={ret.status}
                    />
                  </div>
                </div>
                <p className="text-[12px] text-[var(--color-muted-foreground)]">Reason: {ret.reason}</p>

                <div className="space-y-2">
                  {ret.items.map((it) => {
                    const vals = inspInputs[it.id] ?? {
                      restock: ret.disposition === 'RESTOCK' ? String(it.quantity) : '0',
                      damaged: ret.disposition === 'DAMAGED' ? String(it.quantity) : '0',
                      rejected: '0',
                    };
                    return (
                      <div key={it.id} className="flex flex-col gap-2 rounded-[6px] border border-[var(--color-border)] p-2.5 sm:flex-row sm:items-center sm:justify-between">
                        <div className="text-[12px]">
                          <span className="font-mono">{it.variantId.slice(0, 8)}</span> · Qty: <strong className="tabular-nums">{it.quantity}</strong>
                          {ret.status !== 'REQUESTED' && (
                            <span className="ml-2 text-[var(--color-muted-foreground)]">
                              (Restock: {it.restockQty}, Damaged: {it.damagedQty}, Rejected: {it.rejectedQty})
                            </span>
                          )}
                        </div>
                        {(ret.status === 'REQUESTED' || ret.status === 'APPROVED') && canApproveRefund && (
                          <div className="flex items-center gap-2">
                            <input
                              aria-label="Restock qty"
                              className="min-h-[38px] w-20 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[13px]"
                              type="number"
                              min={0}
                              value={vals.restock}
                              onChange={(e) => setInspInputs((p) => ({ ...p, [it.id]: { ...vals, restock: e.target.value } }))}
                            />
                            <input
                              aria-label="Damaged qty"
                              className="min-h-[38px] w-20 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[13px]"
                              type="number"
                              min={0}
                              value={vals.damaged}
                              onChange={(e) => setInspInputs((p) => ({ ...p, [it.id]: { ...vals, damaged: e.target.value } }))}
                            />
                            <input
                              aria-label="Rejected qty"
                              className="min-h-[38px] w-20 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[13px]"
                              type="number"
                              min={0}
                              value={vals.rejected}
                              onChange={(e) => setInspInputs((p) => ({ ...p, [it.id]: { ...vals, rejected: e.target.value } }))}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {(ret.status === 'REQUESTED' || ret.status === 'APPROVED') && canApproveRefund && (
                  <Button
                    size="sm"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void runAction(
                        `recv-${ret.id}`,
                        async () => {
                          await apiFetch(`/orders/returns/${ret.id}/receive`, {
                            method: 'POST',
                            body: JSON.stringify({
                              items: ret.items.map((it) => {
                                const vals = inspInputs[it.id] ?? {
                                  restock: ret.disposition === 'RESTOCK' ? String(it.quantity) : '0',
                                  damaged: ret.disposition === 'DAMAGED' ? String(it.quantity) : '0',
                                  rejected: '0',
                                };
                                return {
                                  returnItemId: it.id,
                                  restockQty: Number(vals.restock || 0),
                                  damagedQty: Number(vals.damaged || 0),
                                  rejectedQty: Number(vals.rejected || 0),
                                };
                              }),
                            }),
                          });
                        },
                        `Return ${ret.returnNumber} inspected & received.`,
                      )
                    }
                  >
                    Approve &amp; Receive Return
                  </Button>
                )}

                {ret.status === 'RECEIVED' && !ret.refundReference && canApproveRefund && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      aria-label={`Refund reference for ${ret.returnNumber}`}
                      className="min-h-[38px] w-64 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px]"
                      placeholder="Refund UTR / Reference #"
                      value={refundRefs[ret.id] ?? ''}
                      onChange={(e) => setRefundRefs((p) => ({ ...p, [ret.id]: e.target.value }))}
                    />
                    <Button
                      size="sm"
                      disabled={busyKey !== null || !(refundRefs[ret.id] ?? '').trim()}
                      onClick={() =>
                        void runAction(
                          `ref-${ret.id}`,
                          async () => {
                            await apiFetch(`/orders/returns/${ret.id}/refund`, {
                              method: 'POST',
                              body: JSON.stringify({
                                refundReference: (refundRefs[ret.id] ?? '').trim(),
                                idempotencyKey: `ref-${ret.id}`,
                              }),
                            });
                          },
                          `Refund recorded for ${ret.returnNumber}.`,
                        )
                      }
                    >
                      Record Refund
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
