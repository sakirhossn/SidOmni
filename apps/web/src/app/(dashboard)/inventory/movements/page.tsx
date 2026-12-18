'use client';

import { RotateCcw } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { InputField } from '@/components/ui/input';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch, formatInrFromPaise } from '@/lib/api-client';
import { formatStatusLabel, getStatusTone } from '@/lib/presentation';

interface MovementRow {
  id: string;
  movementType: string;
  quantityDelta: number;
  reservedDelta: number;
  damagedDelta: number;
  unitCostPaise?: number;
  totalCostPaise?: number;
  balanceAfterPhysical: number;
  reason: string;
  createdAt: string;
  variant?: { masterSku: string; variantName: string };
  location?: { code: string; name: string };
}

export default function StockMovementsPage() {
  const [movements, setMovements] = useState<MovementRow[]>([]);
  const [movementType, setMovementType] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reverseTarget, setReverseTarget] = useState<MovementRow | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page: String(page), limit: '25' });
      if (movementType) params.set('movementType', movementType);
      const res = await apiFetch<{ data: MovementRow[]; meta: { totalPages: number } }>(
        `/inventory/movements?${params.toString()}`,
      );
      setMovements(res.data);
      setTotalPages(res.meta.totalPages);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load movements');
    } finally {
      setLoading(false);
    }
  }, [page, movementType]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleReverse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseTarget) return;
    setError(null);
    try {
      await apiFetch(`/inventory/movements/${reverseTarget.id}/reverse`, {
        method: 'POST',
        body: JSON.stringify({
          reason: reverseReason,
          idempotencyKey: `rev-${reverseTarget.id}-${String(Date.now())}`,
        }),
      });
      setReverseTarget(null);
      setReverseReason('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reversal failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Stock Movement Ledger</h1>
          <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
            Append-only audit trail of every stock mutation. Corrections are recorded via authorized reversal entries.
          </p>
        </div>
        <select
          aria-label="Filter by movement type"
          value={movementType}
          onChange={(e) => {
            setMovementType(e.target.value);
            setPage(1);
          }}
          className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
        >
          <option value="">All Movement Types</option>
          <option value="OPENING_STOCK">Opening Stock</option>
          <option value="STOCK_RECEIPT">Stock Receipt</option>
          <option value="STOCK_ISSUE">Stock Issue</option>
          <option value="POSITIVE_ADJUSTMENT">Positive Adjustment</option>
          <option value="NEGATIVE_ADJUSTMENT">Negative Adjustment</option>
          <option value="DAMAGE_MARK">Damaged Stock</option>
          <option value="DAMAGE_RECOVER">Damaged Recovery</option>
          <option value="TRANSFER_DISPATCH">Transfer Dispatch</option>
          <option value="TRANSFER_RECEIPT">Transfer Receipt</option>
          <option value="RESERVE">Order Reservation</option>
          <option value="RELEASE">Reservation Release</option>
          <option value="REVERSAL">Reversal</option>
        </select>
      </div>

      {error && <ErrorState message={error} />}

      {loading ? (
        <LoadingSkeleton rows={6} />
      ) : movements.length === 0 ? (
        <EmptyState title="No stock movements" description="Stock movements will appear here as stock is received, adjusted, or transferred." />
      ) : (
        <Card>
          <DataTableWrapper label="Inventory movement ledger">
            <thead>
              <tr>
                <TableHeadCell>Timestamp</TableHeadCell>
                <TableHeadCell>Type</TableHeadCell>
                <TableHeadCell>SKU</TableHeadCell>
                <TableHeadCell>Location</TableHeadCell>
                <TableHeadCell numeric>Physical Delta</TableHeadCell>
                <TableHeadCell numeric>Reserved Delta</TableHeadCell>
                <TableHeadCell numeric>After Physical</TableHeadCell>
                <TableHeadCell numeric>Total Cost</TableHeadCell>
                <TableHeadCell>Reason</TableHeadCell>
                <TableHeadCell>Action</TableHeadCell>
              </tr>
            </thead>
            <tbody>
              {movements.map((m) => (
                <tr key={m.id}>
                  <TableCell>{new Date(m.createdAt).toLocaleString('en-IN')}</TableCell>
                  <TableCell>
                    <StatusIndicator
                      tone={m.movementType === 'REVERSAL' ? 'warning' : getStatusTone(m.movementType)}
                      label={formatStatusLabel(m.movementType)}
                    />
                  </TableCell>
                  <TableCell mono>{m.variant?.masterSku ?? '—'}</TableCell>
                  <TableCell mono>{m.location?.code ?? '—'}</TableCell>
                  <TableCell numeric>{m.quantityDelta > 0 ? `+${String(m.quantityDelta)}` : m.quantityDelta}</TableCell>
                  <TableCell numeric>{m.reservedDelta > 0 ? `+${String(m.reservedDelta)}` : m.reservedDelta}</TableCell>
                  <TableCell numeric>{m.balanceAfterPhysical}</TableCell>
                  <TableCell numeric>{m.totalCostPaise !== undefined ? formatInrFromPaise(m.totalCostPaise) : '—'}</TableCell>
                  <TableCell>{m.reason}</TableCell>
                  <TableCell>
                    {m.movementType !== 'REVERSAL' && (
                      <Button variant="ghost" onClick={() => setReverseTarget(m)}>
                        <RotateCcw className="h-4 w-4" aria-hidden="true" />
                        <span>Reverse</span>
                      </Button>
                    )}
                  </TableCell>
                </tr>
              ))}
            </tbody>
          </DataTableWrapper>
          <div className="mt-4 flex items-center justify-between text-[13px] text-[var(--color-muted-foreground)]">
            <span>Page {page} of {totalPages}</span>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <Button variant="secondary" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          </div>
        </Card>
      )}

      <Dialog open={reverseTarget !== null} onClose={() => setReverseTarget(null)} title="Append Reversal Entry">
        <form onSubmit={handleReverse} className="space-y-4">
          <p className="text-[13px] text-[var(--color-muted-foreground)]">
            This will append a compensating REVERSAL ledger entry for {reverseTarget?.movementType} on SKU{' '}
            <span className="font-mono">{reverseTarget?.variant?.masterSku}</span>.
          </p>
          <InputField
            label="Reversal Reason"
            required
            value={reverseReason}
            onChange={(e) => setReverseReason(e.target.value)}
            placeholder="Entered wrong quantity on receipt"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setReverseTarget(null)}>Cancel</Button>
            <Button type="submit" variant="destructive">Confirm Reversal</Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
