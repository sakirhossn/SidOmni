'use client';

import { Plus, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/states';
import { apiFetch } from '@/lib/api-client';
import { formatInrFromPaise } from '@sidomni/shared';

interface VariantOption {
  id: string;
  masterSku: string;
  variantName: string;
  sellingPricePaise: string;
  productName: string;
}

interface CustomerOption {
  id: string;
  customerCode: string;
  fullName: string;
  addresses: Array<{ id: string; label: string; city: string; state: string }>;
}

interface DraftLine {
  variantId: string;
  quantity: number;
  unitPriceInr: string;
  discountInr: string;
}

export default function NewOrderPage() {
  const router = useRouter();
  const [variants, setVariants] = useState<VariantOption[]>([]);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [sourceType, setSourceType] = useState<'MANUAL' | 'LOCAL_SHOP' | 'WHOLESALE' | 'WEBSITE' | 'MARKETPLACE'>('MANUAL');
  const [channelCode, setChannelCode] = useState('DIRECT');
  const [externalOrderId, setExternalOrderId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [shippingAddressId, setShippingAddressId] = useState('');
  const [gstType, setGstType] = useState<'INTRA_STATE' | 'INTER_STATE'>('INTRA_STATE');
  const [shippingInr, setShippingInr] = useState('0.00');
  const [notes, setNotes] = useState('');
  const [confirmImmediately, setConfirmImmediately] = useState(true);
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `ui-ord-${crypto.randomUUID()}`
      : `ui-ord-${String(Date.now())}-${Math.random().toString(36).slice(2, 10)}`,
  );

  useEffect(() => {
    void (async () => {
      try {
        const [prodRes, custRes] = await Promise.all([
          apiFetch<{
            data: Array<{
              name: string;
              variants: Array<{ id: string; masterSku: string; variantName: string; sellingPricePaise: string }>;
            }>;
          }>('/catalogue/products?limit=100'),
          apiFetch<CustomerOption[]>('/orders/customers'),
        ]);
        const flat: VariantOption[] = [];
        for (const p of prodRes.data) {
          for (const v of p.variants) {
            flat.push({
              id: v.id,
              masterSku: v.masterSku,
              variantName: v.variantName,
              sellingPricePaise: v.sellingPricePaise,
              productName: p.name,
            });
          }
        }
        setVariants(flat);
        setCustomers(custRes);
        if (flat[0]) {
          setLines([
            {
              variantId: flat[0].id,
              quantity: 1,
              unitPriceInr: (Number(flat[0].sellingPricePaise) / 100).toFixed(2),
              discountInr: '0.00',
            },
          ]);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load catalogue/customers');
      }
    })();
  }, []);

  const selectedCustomer = customers.find((c) => c.id === customerId);

  const addLine = () => {
    const first = variants[0];
    if (!first) return;
    setLines((prev) => [
      ...prev,
      {
        variantId: first.id,
        quantity: 1,
        unitPriceInr: (Number(first.sellingPricePaise) / 100).toFixed(2),
        discountInr: '0.00',
      },
    ]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const items = lines.map((l) => ({
        variantId: l.variantId,
        quantity: l.quantity,
        unitPricePaise: Math.round(Number(l.unitPriceInr || 0) * 100),
        discountPaise: Math.round(Number(l.discountInr || 0) * 100),
      }));
      const res = await apiFetch<{ order: { id: string } }>('/orders', {
        method: 'POST',
        body: JSON.stringify({
          sourceType,
          channelCode,
          externalOrderId: externalOrderId.trim() || undefined,
          customerId: customerId || undefined,
          shippingAddressId: shippingAddressId || undefined,
          gstType,
          shippingPaise: Math.round(Number(shippingInr || 0) * 100),
          notes: notes.trim() || undefined,
          confirmImmediately,
          idempotencyKey,
          items,
        }),
      });
      setIdempotencyKey(`ui-ord-${String(Date.now())}-${Math.random().toString(36).slice(2, 10)}`);
      router.push(`/orders/${res.order.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create order');
    } finally {
      setSubmitting(false);
    }
  };

  const estTotalPaise =
    lines.reduce((s, l) => {
      const p = Math.round(Number(l.unitPriceInr || 0) * 100);
      const d = Math.round(Number(l.discountInr || 0) * 100);
      return s + Math.max(0, l.quantity * p - d);
    }, 0) + Math.round(Number(shippingInr || 0) * 100);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">New Order</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Create a manual, local shop, wholesale, website, or marketplace order with Indian GST calculation.
        </p>
      </div>

      {error && <ErrorState message={error} />}

      <form onSubmit={handleSubmit} className="space-y-6">
        <Card>
          <h2 className="mb-3 text-[16px] font-semibold">Order Source &amp; Customer</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="ord-source-type" className="mb-1 block text-[12px] font-medium">Source Type</label>
              <select id="ord-source-type" value={sourceType} onChange={(e) => setSourceType(e.target.value as typeof sourceType)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]">
                <option value="MANUAL">MANUAL</option>
                <option value="LOCAL_SHOP">LOCAL_SHOP</option>
                <option value="WHOLESALE">WHOLESALE</option>
                <option value="WEBSITE">WEBSITE</option>
                <option value="MARKETPLACE">MARKETPLACE</option>
              </select>
            </div>
            <div>
              <label htmlFor="ord-channel" className="mb-1 block text-[12px] font-medium">Channel</label>
              <select id="ord-channel" value={channelCode} onChange={(e) => setChannelCode(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]">
                {['DIRECT', 'LOCAL_SHOP', 'WHOLESALE', 'SHOPIFY', 'WOOCOMMERCE', 'CUSTOM_WEB', 'AMAZON', 'FLIPKART', 'MEESHO'].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="ord-ext-id" className="mb-1 block text-[12px] font-medium">External Order ID (Optional)</label>
              <input id="ord-ext-id" value={externalOrderId} onChange={(e) => setExternalOrderId(e.target.value)} placeholder="AMZ-..." className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[14px]" />
            </div>
            <div>
              <label htmlFor="ord-cust" className="mb-1 block text-[12px] font-medium">Customer</label>
              <select id="ord-cust" value={customerId} onChange={(e) => { setCustomerId(e.target.value); setShippingAddressId(''); }} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]">
                <option value="">Walk-in / Direct</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>{c.customerCode} — {c.fullName}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="ord-addr" className="mb-1 block text-[12px] font-medium">Shipping Address</label>
              <select id="ord-addr" value={shippingAddressId} onChange={(e) => setShippingAddressId(e.target.value)} disabled={!selectedCustomer} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]">
                <option value="">None / Walk-in</option>
                {(selectedCustomer?.addresses ?? []).map((a) => (
                  <option key={a.id} value={a.id}>{a.label}: {a.city}, {a.state}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="ord-gst" className="mb-1 block text-[12px] font-medium">GST Supply Type</label>
              <select id="ord-gst" value={gstType} onChange={(e) => setGstType(e.target.value as 'INTRA_STATE' | 'INTER_STATE')} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]">
                <option value="INTRA_STATE">Intra-State (CGST + SGST)</option>
                <option value="INTER_STATE">Inter-State (IGST)</option>
              </select>
            </div>
          </div>
        </Card>

        <Card>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-[16px] font-semibold">Line Items</h2>
            <Button type="button" variant="secondary" size="sm" onClick={addLine}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Add Item</span>
            </Button>
          </div>
          <div className="space-y-3">
            {lines.map((line, idx) => (
              <div key={idx} className="grid grid-cols-1 gap-2 rounded-[8px] border border-[var(--color-border)] p-3 sm:grid-cols-6 sm:items-end">
                <div className="sm:col-span-2">
                  <label htmlFor={`line-sku-${String(idx)}`} className="mb-1 block text-[12px] font-medium">SKU / Variant</label>
                  <select
                    id={`line-sku-${String(idx)}`}
                    value={line.variantId}
                    onChange={(e) => {
                      const v = variants.find((x) => x.id === e.target.value);
                      setLines((prev) =>
                        prev.map((row, i) =>
                          i === idx
                            ? {
                                ...row,
                                variantId: e.target.value,
                                unitPriceInr: v ? (Number(v.sellingPricePaise) / 100).toFixed(2) : row.unitPriceInr,
                              }
                            : row,
                        ),
                      );
                    }}
                    className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px]"
                  >
                    {variants.map((v) => (
                      <option key={v.id} value={v.id}>{v.masterSku} — {v.productName}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor={`line-qty-${String(idx)}`} className="mb-1 block text-[12px] font-medium">Qty</label>
                  <input
                    id={`line-qty-${String(idx)}`}
                    type="number"
                    min={1}
                    value={line.quantity}
                    onChange={(e) =>
                      setLines((prev) => prev.map((row, i) => (i === idx ? { ...row, quantity: Number(e.target.value) } : row)))
                    }
                    className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px] tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor={`line-price-${String(idx)}`} className="mb-1 block text-[12px] font-medium">Unit Price (INR)</label>
                  <input
                    id={`line-price-${String(idx)}`}
                    value={line.unitPriceInr}
                    onChange={(e) =>
                      setLines((prev) => prev.map((row, i) => (i === idx ? { ...row, unitPriceInr: e.target.value } : row)))
                    }
                    className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px] tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor={`line-disc-${String(idx)}`} className="mb-1 block text-[12px] font-medium">Discount (INR)</label>
                  <input
                    id={`line-disc-${String(idx)}`}
                    value={line.discountInr}
                    onChange={(e) =>
                      setLines((prev) => prev.map((row, i) => (i === idx ? { ...row, discountInr: e.target.value } : row)))
                    }
                    className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px] tabular-nums"
                  />
                </div>
                <div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={lines.length <= 1}
                    onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label="Remove item"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 border-t border-[var(--color-border)] pt-4 sm:grid-cols-3 sm:items-end">
            <div>
              <label htmlFor="ord-ship-inr" className="mb-1 block text-[12px] font-medium">Shipping Charge (INR)</label>
              <input id="ord-ship-inr" value={shippingInr} onChange={(e) => setShippingInr(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px] tabular-nums" />
            </div>
            <div>
              <label htmlFor="ord-notes" className="mb-1 block text-[12px] font-medium">Notes</label>
              <input id="ord-notes" value={notes} onChange={(e) => setNotes(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]" />
            </div>
            <label className="flex min-h-[40px] items-center gap-2 text-[13px]">
              <input type="checkbox" checked={confirmImmediately} onChange={(e) => setConfirmImmediately(e.target.checked)} />
              <span>Confirm order immediately</span>
            </label>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-[14px] text-[var(--color-muted-foreground)]">
              Estimated Pre-Tax + Shipping: <strong className="tabular-nums text-[var(--color-foreground)]">{formatInrFromPaise(estTotalPaise)}</strong> (GST computed server-side)
            </p>
            <Button type="submit" disabled={submitting || lines.length === 0}>
              {submitting ? 'Creating...' : 'Create Order'}
            </Button>
          </div>
        </Card>
      </form>
    </div>
  );
}
