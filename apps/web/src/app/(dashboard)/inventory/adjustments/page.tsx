'use client';

import { Check } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InputField } from '@/components/ui/input';
import { ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { apiFetch } from '@/lib/api-client';

interface VariantOption {
  id: string;
  masterSku: string;
  variantName: string;
  productName: string;
}

export default function StockAdjustmentsPage() {
  const [variants, setVariants] = useState<VariantOption[]>([]);
  const [locations, setLocations] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [variantId, setVariantId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [movementType, setMovementType] = useState('OPENING_STOCK');
  const [quantity, setQuantity] = useState('10');
  const [unitCostInr, setUnitCostInr] = useState('250.00');
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    void Promise.all([
      apiFetch<{ data: Array<{ id: string; name: string; variants: Array<{ id: string; masterSku: string; variantName: string }> }> }>(
        '/catalogue/products?limit=100',
      ).then((r) => {
        const opts: VariantOption[] = [];
        for (const p of r.data) {
          for (const v of p.variants) {
            opts.push({ id: v.id, masterSku: v.masterSku, variantName: v.variantName, productName: p.name });
          }
        }
        setVariants(opts);
        if (opts[0]) setVariantId(opts[0].id);
      }),
      apiFetch<{ data: Array<{ id: string; code: string; name: string }> }>('/locations?includeInactive=false').then((r) => {
        setLocations(r.data);
        if (r.data[0]) setLocationId(r.data[0].id);
      }),
    ])
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Failed to load options'))
      .finally(() => setLoading(false));
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      const needsCost = ['OPENING_STOCK', 'STOCK_RECEIPT', 'POSITIVE_ADJUSTMENT'].includes(movementType);
      const unitCostPaise = needsCost ? Math.round(Number(unitCostInr || 0) * 100) : undefined;
      const res = await apiFetch<{ movement: { id: string } }>('/inventory/movements', {
        method: 'POST',
        body: JSON.stringify({
          variantId,
          locationId,
          movementType,
          quantity: Number(quantity),
          unitCostPaise,
          reason,
          idempotencyKey: `ui-adj-${variantId}-${locationId}-${String(Date.now())}`,
        }),
      });
      setSuccess(`Recorded ${movementType} ledger entry (${res.movement.id.slice(0, 8)}...)`);
      setReason('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stock mutation failed');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return <LoadingSkeleton rows={5} />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Stock Adjustments & Receipts</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Record opening stock, receipts, issues, cycle-count adjustments, and damage classification.
        </p>
      </div>

      {error && <ErrorState message={error} />}
      {success && (
        <div role="status" className="rounded-[8px] border border-[var(--color-success)] bg-[var(--color-success-bg)] px-4 py-2.5 text-[13px] text-[var(--color-success)]">
          {success}
        </div>
      )}

      <Card>
        <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="adj-var" className="text-[12px] font-medium">SKU / Variant</label>
            <select
              id="adj-var"
              required
              value={variantId}
              onChange={(e) => setVariantId(e.target.value)}
              className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
            >
              {variants.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.masterSku} — {v.productName} ({v.variantName})
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="adj-loc" className="text-[12px] font-medium">Location</label>
            <select
              id="adj-loc"
              required
              value={locationId}
              onChange={(e) => setLocationId(e.target.value)}
              className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
            >
              {locations.map((l) => (
                <option key={l.id} value={l.id}>{l.code} — {l.name}</option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="adj-type" className="text-[12px] font-medium">Movement Type</label>
            <select
              id="adj-type"
              value={movementType}
              onChange={(e) => setMovementType(e.target.value)}
              className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
            >
              <option value="OPENING_STOCK">Opening Stock (+)</option>
              <option value="STOCK_RECEIPT">Stock Receipt (+)</option>
              <option value="POSITIVE_ADJUSTMENT">Positive Adjustment (+)</option>
              <option value="STOCK_ISSUE">Stock Issue (-)</option>
              <option value="NEGATIVE_ADJUSTMENT">Negative Adjustment (-)</option>
              <option value="DAMAGE_MARK">Mark Damaged / Quarantine</option>
              <option value="DAMAGE_RECOVER">Recover from Damaged</option>
            </select>
          </div>

          <InputField
            label="Quantity"
            required
            inputMode="numeric"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
          />

          {['OPENING_STOCK', 'STOCK_RECEIPT', 'POSITIVE_ADJUSTMENT'].includes(movementType) && (
            <InputField
              label="Unit Cost (INR)"
              inputMode="decimal"
              value={unitCostInr}
              onChange={(e) => setUnitCostInr(e.target.value)}
              hint="Used to recalculate weighted average cost."
            />
          )}

          <div className="sm:col-span-2">
            <InputField
              label="Reason / Reference"
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Initial stock count / GRN-001"
            />
          </div>

          <div className="sm:col-span-2 flex justify-end">
            <Button type="submit" disabled={submitting}>
              <Check className="h-4 w-4" aria-hidden="true" />
              <span>{submitting ? 'Submitting...' : 'Post Stock Movement'}</span>
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
