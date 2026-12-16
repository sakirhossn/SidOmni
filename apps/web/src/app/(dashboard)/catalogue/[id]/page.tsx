'use client';

import { Archive, ArrowLeft, Barcode, ImagePlus, Save } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import React, { useCallback, useEffect, useState } from 'react';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { InputField } from '@/components/ui/input';
import { ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch, formatInrFromPaise, getApiUrl } from '@/lib/api-client';

interface ProductDetail {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  productType: 'SIMPLE' | 'VARIABLE' | 'BUNDLE';
  bundleMode: 'VIRTUAL_KIT' | 'PHYSICAL_KIT' | null;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  unitOfMeasurement: string;
  hsnCode: string | null;
  gstRateBps: number;
  images: Array<{ id: string; fileName: string; mimeType: string; isPrimary: boolean }>;
  variants: Array<{
    id: string;
    masterSku: string;
    variantName: string;
    mrpPaise: number;
    sellingPricePaise: number;
    avgCostPaise?: number;
    reorderLevel: number;
    safetyStock: number;
    status: string;
    barcodes: Array<{ id: string; barcodeValue: string; barcodeType: string; isInternal: boolean; allowShared: boolean }>;
    bundleComponents: Array<{
      id: string;
      componentVariantId: string;
      quantity: number;
      componentVariant: { id: string; masterSku: string; variantName: string };
    }>;
  }>;
}

export default function ProductDetailPage() {
  const params = useParams<{ id: string }>();
  const [product, setProduct] = useState<ProductDetail | null>(null);
  const [name, setName] = useState('');
  const [hsnCode, setHsnCode] = useState('');
  const [gstPct, setGstPct] = useState('0');
  const [status, setStatus] = useState<'ACTIVE' | 'INACTIVE'>('ACTIVE');
  const [bundleAvail, setBundleAvail] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<ProductDetail>(`/catalogue/products/${params.id}`);
      setProduct(data);
      setName(data.name);
      setHsnCode(data.hsnCode ?? '');
      setGstPct(String(data.gstRateBps / 100));
      setStatus(data.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE');

      if (data.productType === 'BUNDLE' && data.variants[0]) {
        const avail = await apiFetch<{ availableQty: number }>(
          `/catalogue/variants/${data.variants[0].id}/bundle-availability`,
        );
        setBundleAvail(avail.availableQty);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load product');
    } finally {
      setLoading(false);
    }
  }, [params.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/catalogue/products/${params.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name,
          hsnCode: hsnCode || null,
          gstRateBps: Math.round(Number(gstPct || 0) * 100),
          status,
        }),
      });
      setMessage('Product updated');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setSaving(false);
    }
  };

  const handleGenerateBarcode = async (variantId: string) => {
    setError(null);
    const existingCount =
      product?.variants.find((v) => v.id === variantId)?.barcodes.filter((b) => b.isInternal).length ?? 0;
    try {
      await apiFetch(`/catalogue/variants/${variantId}/barcodes`, {
        method: 'POST',
        body: JSON.stringify({
          barcodeType: 'INTERNAL_CODE128',
          generateInternal: true,
          ...(existingCount > 0 ? { barcodeValue: String(existingCount + 1) } : {}),
          isPrimary: existingCount === 0,
        }),
      });
      setMessage('Internal Code 128 barcode generated');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Barcode generation failed');
    }
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await apiFetch(`/catalogue/products/${params.id}/images`, {
          method: 'POST',
          body: JSON.stringify({
            fileName: file.name,
            base64Data: typeof reader.result === 'string' ? reader.result : '',
            isPrimary: true,
          }),
        });
        setMessage('Image uploaded');
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Image upload failed');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleArchive = async () => {
    setArchiveOpen(false);
    try {
      await apiFetch(`/catalogue/products/${params.id}/archive`, { method: 'POST', body: JSON.stringify({}) });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Archive failed');
    }
  };

  if (loading) return <LoadingSkeleton rows={6} />;
  if (!product) return <ErrorState message={error ?? 'Product not found'} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href="/catalogue"
            className="inline-flex h-9 items-center gap-1 rounded-[8px] border border-[var(--color-border)] px-3 text-[13px] font-medium"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Products</span>
          </Link>
          <div>
            <h1 className="text-[24px] font-semibold text-[var(--color-foreground)]">{product.name}</h1>
            <p className="font-mono text-[12px] text-[var(--color-muted-foreground)]">{product.slug}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <StatusIndicator
            tone={product.status === 'ACTIVE' ? 'success' : product.status === 'INACTIVE' ? 'warning' : 'neutral'}
            label={product.status}
          />
          {product.status !== 'ARCHIVED' && (
            <Button variant="destructive" onClick={() => setArchiveOpen(true)}>
              <Archive className="h-4 w-4" aria-hidden="true" />
              <span>Archive</span>
            </Button>
          )}
        </div>
      </div>

      {error && <ErrorState message={error} />}
      {message && (
        <div role="status" className="rounded-[8px] border border-[var(--color-success)] bg-[var(--color-success-bg)] px-4 py-2 text-[13px] text-[var(--color-success)]">
          {message}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <h2 className="mb-4 text-[16px] font-semibold">Edit Product Details</h2>
          <form onSubmit={handleSave} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <InputField
              label="Product Name"
              required
              disabled={product.status === 'ARCHIVED'}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <InputField
              label="HSN Code"
              disabled={product.status === 'ARCHIVED'}
              value={hsnCode}
              inputMode="numeric"
              onChange={(e) => setHsnCode(e.target.value)}
            />
            <InputField
              label="GST Rate (%)"
              disabled={product.status === 'ARCHIVED'}
              value={gstPct}
              inputMode="decimal"
              onChange={(e) => setGstPct(e.target.value)}
            />
            <div className="flex flex-col gap-1.5">
              <label htmlFor="detail-status" className="text-[12px] font-medium">Status</label>
              <select
                id="detail-status"
                disabled={product.status === 'ARCHIVED'}
                value={status}
                onChange={(e) => setStatus(e.target.value as 'ACTIVE' | 'INACTIVE')}
                className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              >
                <option value="ACTIVE">ACTIVE</option>
                <option value="INACTIVE">INACTIVE</option>
              </select>
            </div>
            {product.status !== 'ARCHIVED' && (
              <div className="sm:col-span-2 flex justify-end">
                <Button type="submit" disabled={saving}>
                  <Save className="h-4 w-4" aria-hidden="true" />
                  <span>{saving ? 'Saving...' : 'Save Changes'}</span>
                </Button>
              </div>
            )}
          </form>
        </Card>

        <Card>
          <h2 className="mb-3 text-[16px] font-semibold">Product Images</h2>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-[8px] border border-[var(--color-border)] px-3 py-2 text-[13px] font-medium hover:bg-[var(--color-surface-secondary)]">
            <ImagePlus className="h-4 w-4" aria-hidden="true" />
            <span>Upload PNG / JPEG / WebP</span>
            <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={handleImageUpload} />
          </label>
          <div className="mt-4 grid grid-cols-2 gap-2">
            {product.images.map((img) => (
              <div key={img.id} className="overflow-hidden rounded-[8px] border border-[var(--color-border)] p-1">
                <img
                  src={`${getApiUrl()}/api/v1/catalogue/images/${img.id}`}
                  alt={img.fileName}
                  className="h-24 w-full object-cover rounded-[6px]"
                />
              </div>
            ))}
          </div>
        </Card>
      </div>

      {product.productType === 'BUNDLE' && (
        <Card>
          <div className="flex items-center justify-between">
            <h2 className="text-[16px] font-semibold">
              Bundle Composition ({product.bundleMode === 'VIRTUAL_KIT' ? 'Virtual Kit' : 'Physical Kit'})
            </h2>
            {bundleAvail !== null && (
              <StatusIndicator tone="info" label={`Available Kits: ${String(bundleAvail)}`} />
            )}
          </div>
          <div className="mt-3 space-y-2 text-[13px]">
            {product.variants[0]?.bundleComponents.length ? (
              product.variants[0].bundleComponents.map((c) => (
                <div key={c.id} className="flex items-center justify-between rounded-[6px] border border-[var(--color-border)] px-3 py-2">
                  <span className="font-mono">{c.componentVariant.masterSku}</span>
                  <span>{c.componentVariant.variantName}</span>
                  <span className="font-semibold">Qty: {c.quantity}</span>
                </div>
              ))
            ) : (
              <p className="text-[var(--color-muted-foreground)]">No bundle components configured yet.</p>
            )}
          </div>
        </Card>
      )}

      <Card>
        <h2 className="mb-4 text-[16px] font-semibold">Variants & Barcodes</h2>
        <DataTableWrapper label="Product variants">
          <thead>
            <tr>
              <TableHeadCell>Master SKU</TableHeadCell>
              <TableHeadCell>Variant Name</TableHeadCell>
              <TableHeadCell numeric>MRP</TableHeadCell>
              <TableHeadCell numeric>Selling Price</TableHeadCell>
              <TableHeadCell numeric>Avg Cost</TableHeadCell>
              <TableHeadCell>Barcodes</TableHeadCell>
              <TableHeadCell>Actions</TableHeadCell>
            </tr>
          </thead>
          <tbody>
            {product.variants.map((v) => (
              <tr key={v.id}>
                <TableCell mono>{v.masterSku}</TableCell>
                <TableCell>{v.variantName}</TableCell>
                <TableCell numeric>{formatInrFromPaise(v.mrpPaise)}</TableCell>
                <TableCell numeric>{formatInrFromPaise(v.sellingPricePaise)}</TableCell>
                <TableCell numeric>{v.avgCostPaise !== undefined ? formatInrFromPaise(v.avgCostPaise) : 'Restricted'}</TableCell>
                <TableCell mono>
                  {v.barcodes.length > 0
                    ? v.barcodes.map((b) => `${b.barcodeValue} (${b.isInternal ? 'Internal' : b.barcodeType})`).join(', ')
                    : 'None'}
                </TableCell>
                <TableCell>
                  <Button variant="secondary" onClick={() => handleGenerateBarcode(v.id)}>
                    <Barcode className="h-4 w-4" aria-hidden="true" />
                    <span>Gen Code 128</span>
                  </Button>
                </TableCell>
              </tr>
            ))}
          </tbody>
        </DataTableWrapper>
      </Card>

      <Dialog open={archiveOpen} onClose={() => setArchiveOpen(false)} title="Archive Product">
        <p className="text-[14px] text-[var(--color-muted-foreground)]">
          Archive &ldquo;{product.name}&rdquo;? Historical inventory movements remain intact.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setArchiveOpen(false)}>Cancel</Button>
          <Button variant="destructive" onClick={handleArchive}>Confirm Archive</Button>
        </div>
      </Dialog>
    </div>
  );
}
