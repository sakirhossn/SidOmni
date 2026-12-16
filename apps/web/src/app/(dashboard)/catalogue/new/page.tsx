'use client';

import { ArrowLeft, Plus, Save, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InputField } from '@/components/ui/input';
import { ErrorState } from '@/components/ui/states';
import { apiFetch } from '@/lib/api-client';

interface VariantDraft {
  masterSku: string;
  variantName: string;
  mrpInr: string;
  sellingPriceInr: string;
  weightGrams: string;
  reorderLevel: string;
  safetyStock: string;
  generateInternalBarcode: boolean;
}

export default function NewProductPage() {
  const router = useRouter();
  const [categories, setCategories] = useState<Array<{ id: string; name: string }>>([]);
  const [brands, setBrands] = useState<Array<{ id: string; name: string }>>([]);

  const [name, setName] = useState('');
  const [productType, setProductType] = useState<'SIMPLE' | 'VARIABLE' | 'BUNDLE'>('SIMPLE');
  const [bundleMode, setBundleMode] = useState<'VIRTUAL_KIT' | 'PHYSICAL_KIT'>('VIRTUAL_KIT');
  const [categoryId, setCategoryId] = useState('');
  const [brandId, setBrandId] = useState('');
  const [hsnCode, setHsnCode] = useState('');
  const [gstRatePct, setGstRatePct] = useState('18');
  const [uom, setUom] = useState('PCS');
  const [description, setDescription] = useState('');
  const [variants, setVariants] = useState<VariantDraft[]>([
    {
      masterSku: '',
      variantName: 'Default',
      mrpInr: '999.00',
      sellingPriceInr: '799.00',
      weightGrams: '',
      reorderLevel: '5',
      safetyStock: '2',
      generateInternalBarcode: true,
    },
  ]);

  const [dirty, setDirty] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void Promise.all([
      apiFetch<{ data: Array<{ id: string; name: string }> }>('/catalogue/categories').then((r) => setCategories(r.data)),
      apiFetch<{ data: Array<{ id: string; name: string }> }>('/catalogue/brands').then((r) => setBrands(r.data)),
    ]).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const toPaise = (inr: string): number => Math.round(Number(inr) * 100);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const created = await apiFetch<{ id: string }>('/catalogue/products', {
        method: 'POST',
        body: JSON.stringify({
          name,
          description: description || undefined,
          categoryId: categoryId || null,
          brandId: brandId || null,
          productType,
          bundleMode: productType === 'BUNDLE' ? bundleMode : null,
          unitOfMeasurement: uom,
          hsnCode: hsnCode || undefined,
          gstRateBps: Math.round(Number(gstRatePct || 0) * 100),
          variants: variants.map((v) => ({
            masterSku: v.masterSku,
            variantName: v.variantName || name,
            mrpPaise: toPaise(v.mrpInr),
            sellingPricePaise: toPaise(v.sellingPriceInr),
            weightGrams: v.weightGrams ? Number(v.weightGrams) : undefined,
            reorderLevel: Number(v.reorderLevel || 0),
            safetyStock: Number(v.safetyStock || 0),
            generateInternalBarcode: v.generateInternalBarcode,
          })),
        }),
      });
      setDirty(false);
      router.push(`/catalogue/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create product');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link
          href="/catalogue"
          className="inline-flex h-9 items-center gap-1 rounded-[8px] border border-[var(--color-border)] px-3 text-[13px] font-medium hover:bg-[var(--color-surface-secondary)]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back</span>
        </Link>
        <h1 className="text-[24px] font-semibold text-[var(--color-foreground)]">Create Master Product</h1>
      </div>

      {error && <ErrorState message={error} />}

      <form
        onSubmit={handleSubmit}
        onChange={() => setDirty(true)}
        className="space-y-6"
      >
        <Card>
          <h2 className="mb-4 text-[16px] font-semibold text-[var(--color-foreground)]">Product Identity & Tax</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <InputField
              label="Product Name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Organic Cotton T-Shirt"
            />
            <div className="flex flex-col gap-1.5">
              <label htmlFor="prod-type" className="text-[12px] font-medium text-[var(--color-foreground)]">
                Product Type
              </label>
              <select
                id="prod-type"
                value={productType}
                onChange={(e) => {
                  const next = e.target.value as 'SIMPLE' | 'VARIABLE' | 'BUNDLE';
                  setProductType(next);
                  if (next !== 'VARIABLE' && variants.length > 1 && variants[0]) {
                    setVariants([variants[0]]);
                  }
                }}
                className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              >
                <option value="SIMPLE">Simple Product (1 SKU)</option>
                <option value="VARIABLE">Variable Product (Multiple Variants)</option>
                <option value="BUNDLE">Bundle / Kit</option>
              </select>
            </div>

            {productType === 'BUNDLE' && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="bundle-mode" className="text-[12px] font-medium text-[var(--color-foreground)]">
                  Bundle Fulfillment Mode
                </label>
                <select
                  id="bundle-mode"
                  value={bundleMode}
                  onChange={(e) => setBundleMode(e.target.value as 'VIRTUAL_KIT' | 'PHYSICAL_KIT')}
                  className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
                >
                  <option value="VIRTUAL_KIT">Virtual Kit (Derives stock from components)</option>
                  <option value="PHYSICAL_KIT">Physical Kit (Pre-assembled stock)</option>
                </select>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label htmlFor="cat-select" className="text-[12px] font-medium text-[var(--color-foreground)]">
                Category
              </label>
              <select
                id="cat-select"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              >
                <option value="">Uncategorized</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="brand-select" className="text-[12px] font-medium text-[var(--color-foreground)]">
                Brand
              </label>
              <select
                id="brand-select"
                value={brandId}
                onChange={(e) => setBrandId(e.target.value)}
                className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              >
                <option value="">No Brand</option>
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <InputField
              label="HSN Code"
              value={hsnCode}
              inputMode="numeric"
              onChange={(e) => setHsnCode(e.target.value)}
              placeholder="61091000"
            />
            <InputField
              label="GST Rate (%)"
              value={gstRatePct}
              inputMode="decimal"
              onChange={(e) => setGstRatePct(e.target.value)}
            />
            <InputField
              label="Unit of Measurement"
              value={uom}
              onChange={(e) => setUom(e.target.value)}
              placeholder="PCS"
            />
          </div>
          <div className="mt-4">
            <label htmlFor="prod-desc" className="mb-1.5 block text-[12px] font-medium text-[var(--color-foreground)]">
              Description
            </label>
            <textarea
              id="prod-desc"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-[14px]"
            />
          </div>
        </Card>

        <Card>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-[16px] font-semibold text-[var(--color-foreground)]">Variants & SKUs</h2>
            {productType === 'VARIABLE' && (
              <Button
                type="button"
                variant="secondary"
                onClick={() =>
                  setVariants((prev) => [
                    ...prev,
                    {
                      masterSku: '',
                      variantName: '',
                      mrpInr: '999.00',
                      sellingPriceInr: '799.00',
                      weightGrams: '',
                      reorderLevel: '5',
                      safetyStock: '2',
                      generateInternalBarcode: true,
                    },
                  ])
                }
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Add Variant</span>
              </Button>
            )}
          </div>

          <div className="space-y-4">
            {variants.map((v, idx) => (
              <div key={idx} className="rounded-[8px] border border-[var(--color-border)] p-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <InputField
                    label="Master SKU"
                    required
                    value={v.masterSku}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    onChange={(e) =>
                      setVariants((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, masterSku: e.target.value } : item)),
                      )
                    }
                    placeholder="SKU-001"
                  />
                  <InputField
                    label="Variant Name"
                    required
                    value={v.variantName}
                    onChange={(e) =>
                      setVariants((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, variantName: e.target.value } : item)),
                      )
                    }
                  />
                  <InputField
                    label="MRP (INR)"
                    required
                    inputMode="decimal"
                    value={v.mrpInr}
                    onChange={(e) =>
                      setVariants((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, mrpInr: e.target.value } : item)),
                      )
                    }
                  />
                  <InputField
                    label="Selling Price (INR)"
                    required
                    inputMode="decimal"
                    value={v.sellingPriceInr}
                    onChange={(e) =>
                      setVariants((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, sellingPriceInr: e.target.value } : item)),
                      )
                    }
                  />
                  <InputField
                    label="Reorder Level"
                    inputMode="numeric"
                    value={v.reorderLevel}
                    onChange={(e) =>
                      setVariants((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, reorderLevel: e.target.value } : item)),
                      )
                    }
                  />
                  <InputField
                    label="Safety Stock Buffer"
                    inputMode="numeric"
                    value={v.safetyStock}
                    onChange={(e) =>
                      setVariants((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, safetyStock: e.target.value } : item)),
                      )
                    }
                  />
                </div>
                <div className="mt-3 flex items-center justify-between">
                  <label className="flex items-center gap-2 text-[13px]">
                    <input
                      type="checkbox"
                      checked={v.generateInternalBarcode}
                      onChange={(e) =>
                        setVariants((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, generateInternalBarcode: e.target.checked } : item,
                          ),
                        )
                      }
                    />
                    <span>Generate internal Code 128 barcode (non-GS1)</span>
                  </label>
                  {variants.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setVariants((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                      <span>Remove</span>
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>

        <div className="flex justify-end gap-3">
          <Link
            href="/catalogue"
            className="inline-flex min-h-[40px] items-center rounded-[8px] border border-[var(--color-border)] px-4 text-[14px] font-medium"
          >
            Cancel
          </Link>
          <Button type="submit" disabled={submitting}>
            <Save className="h-4 w-4" aria-hidden="true" />
            <span>{submitting ? 'Saving...' : 'Create Product'}</span>
          </Button>
        </div>
      </form>
    </div>
  );
}
