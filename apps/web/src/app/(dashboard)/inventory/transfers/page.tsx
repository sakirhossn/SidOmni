'use client';

import { ArrowLeftRight, CheckCircle, Truck } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InputField } from '@/components/ui/input';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch } from '@/lib/api-client';

interface TransferRow {
  id: string;
  transferNumber: string;
  status: 'DRAFT' | 'DISPATCHED' | 'RECEIVED' | 'CANCELLED';
  sourceLocation: { code: string; name: string };
  destinationLocation: { code: string; name: string };
  items: Array<{ id: string; quantity: number; variant: { masterSku: string; variantName: string } }>;
  createdAt: string;
}

export default function StockTransfersPage() {
  const [transfers, setTransfers] = useState<TransferRow[]>([]);
  const [locations, setLocations] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [variants, setVariants] = useState<Array<{ id: string; masterSku: string; variantName: string }>>([]);
  const [sourceLocationId, setSourceLocationId] = useState('');
  const [destinationLocationId, setDestinationLocationId] = useState('');
  const [variantId, setVariantId] = useState('');
  const [quantity, setQuantity] = useState('5');
  const [immediate, setImmediate] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [trRes, locRes, prodRes] = await Promise.all([
        apiFetch<{ data: TransferRow[] }>('/inventory/transfers'),
        apiFetch<{ data: Array<{ id: string; code: string; name: string }> }>('/locations?includeInactive=false'),
        apiFetch<{ data: Array<{ variants: Array<{ id: string; masterSku: string; variantName: string }> }> }>('/catalogue/products?limit=100'),
      ]);
      setTransfers(trRes.data);
      setLocations(locRes.data);
      const firstLoc = locRes.data[0];
      const secondLoc = locRes.data[1];
      if (firstLoc) setSourceLocationId((prev) => prev || firstLoc.id);
      if (secondLoc) setDestinationLocationId((prev) => prev || secondLoc.id);
      const flatVars = prodRes.data.flatMap((p) => p.variants);
      setVariants(flatVars);
      const firstVar = flatVars[0];
      if (firstVar) setVariantId((prev) => prev || firstVar.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load transfers');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/inventory/transfers', {
        method: 'POST',
        body: JSON.stringify({
          sourceLocationId,
          destinationLocationId,
          immediate,
          idempotencyKey: `trf-${String(Date.now())}`,
          items: [{ variantId, quantity: Number(quantity) }],
        }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Transfer creation failed');
    }
  };

  const handleAction = async (id: string, action: 'dispatch' | 'receive') => {
    setError(null);
    try {
      await apiFetch(`/inventory/transfers/${id}/${action}`, {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: `${action}-${id}-${String(Date.now())}` }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Transfer ${action} failed`);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Stock Transfers</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Move stock between warehouses and retail stores with explicit in-transit tracking.
        </p>
      </div>

      {error && <ErrorState message={error} />}

      <Card>
        <form onSubmit={handleCreate} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 sm:items-end">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="trf-src" className="text-[12px] font-medium">Source Location</label>
            <select
              id="trf-src"
              value={sourceLocationId}
              onChange={(e) => setSourceLocationId(e.target.value)}
              className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
            >
              {locations.map((l) => <option key={l.id} value={l.id}>{l.code} — {l.name}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="trf-dst" className="text-[12px] font-medium">Destination Location</label>
            <select
              id="trf-dst"
              value={destinationLocationId}
              onChange={(e) => setDestinationLocationId(e.target.value)}
              className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
            >
              {locations.map((l) => <option key={l.id} value={l.id}>{l.code} — {l.name}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="trf-var" className="text-[12px] font-medium">SKU</label>
            <select
              id="trf-var"
              value={variantId}
              onChange={(e) => setVariantId(e.target.value)}
              className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
            >
              {variants.map((v) => <option key={v.id} value={v.id}>{v.masterSku}</option>)}
            </select>
          </div>
          <InputField label="Quantity" inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          <label className="flex items-center gap-2 text-[13px] lg:col-span-3">
            <input type="checkbox" checked={immediate} onChange={(e) => setImmediate(e.target.checked)} />
            <span>Execute as immediate atomic transfer (skip in-transit state)</span>
          </label>
          <Button type="submit">
            <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
            <span>Create Transfer</span>
          </Button>
        </form>
      </Card>

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : transfers.length === 0 ? (
        <EmptyState title="No transfers" description="Create a stock transfer between two locations above." />
      ) : (
        <Card>
          <DataTableWrapper label="Stock transfers">
            <thead>
              <tr>
                <TableHeadCell>Transfer #</TableHeadCell>
                <TableHeadCell>Route</TableHeadCell>
                <TableHeadCell>Items</TableHeadCell>
                <TableHeadCell>Status</TableHeadCell>
                <TableHeadCell>Action</TableHeadCell>
              </tr>
            </thead>
            <tbody>
              {transfers.map((t) => (
                <tr key={t.id}>
                  <TableCell mono>{t.transferNumber}</TableCell>
                  <TableCell mono>{t.sourceLocation.code} → {t.destinationLocation.code}</TableCell>
                  <TableCell mono>
                    {t.items.map((it) => `${it.variant.masterSku} × ${String(it.quantity)}`).join(', ')}
                  </TableCell>
                  <TableCell>
                    <StatusIndicator
                      tone={t.status === 'RECEIVED' ? 'success' : t.status === 'DISPATCHED' ? 'info' : 'neutral'}
                      label={t.status}
                    />
                  </TableCell>
                  <TableCell>
                    {t.status === 'DRAFT' && (
                      <Button variant="secondary" onClick={() => handleAction(t.id, 'dispatch')}>
                        <Truck className="h-4 w-4" aria-hidden="true" />
                        <span>Dispatch</span>
                      </Button>
                    )}
                    {t.status === 'DISPATCHED' && (
                      <Button onClick={() => handleAction(t.id, 'receive')}>
                        <CheckCircle className="h-4 w-4" aria-hidden="true" />
                        <span>Receive</span>
                      </Button>
                    )}
                  </TableCell>
                </tr>
              ))}
            </tbody>
          </DataTableWrapper>
        </Card>
      )}
    </div>
  );
}
