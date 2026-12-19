'use client';

import { Archive, Columns3, LayoutGrid, List, Package, Plus, Search } from 'lucide-react';
import Link from 'next/link';
import React, { useCallback, useEffect, useState } from 'react';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { PageHeader } from '@/components/ui/page-header';
import { ProductCard } from '@/components/ui/product-card';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch, formatInrFromPaise } from '@/lib/api-client';

interface ProductVariantRow {
  id: string;
  masterSku: string;
  variantName: string;
  mrpPaise: number;
  sellingPricePaise: number;
}

interface ProductRow {
  id: string;
  name: string;
  productType: 'SIMPLE' | 'VARIABLE' | 'BUNDLE';
  bundleMode?: 'VIRTUAL_KIT' | 'PHYSICAL_KIT' | null;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  hsnCode: string | null;
  gstRateBps: number;
  unitOfMeasurement: string;
  category?: { id: string; name: string } | null;
  brand?: { id: string; name: string } | null;
  images?: Array<{ id: string }>;
  variants: ProductVariantRow[];
}

export default function CataloguePage() {
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [productType, setProductType] = useState('');
  const [sortBy, setSortBy] = useState<'createdAt' | 'name'>('createdAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmArchiveOpen, setConfirmArchiveOpen] = useState(false);
  const [showColsMenu, setShowColsMenu] = useState(false);
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('table');
  const [visibleCols, setVisibleCols] = useState({
    category: true,
    brand: true,
    hsn: true,
    gst: true,
    price: true,
  });

  const loadProducts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: '20',
        sortBy,
        sortDir,
      });
      if (q.trim()) params.set('q', q.trim());
      if (status) params.set('status', status);
      if (productType) params.set('productType', productType);

      const res = await apiFetch<{
        data: ProductRow[];
        meta: { page: number; totalPages: number; total: number };
      }>(`/catalogue/products?${params.toString()}`);
      setProducts(res.data);
      setTotalPages(res.meta.totalPages);
      setTotal(res.meta.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load products');
    } finally {
      setLoading(false);
    }
  }, [page, q, status, productType, sortBy, sortDir]);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  const handleBulkArchive = async () => {
    setConfirmArchiveOpen(false);
    try {
      for (const id of selectedIds) {
        await apiFetch(`/catalogue/products/${id}/archive`, { method: 'POST', body: JSON.stringify({}) });
      }
      setSelectedIds([]);
      await loadProducts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk archive failed');
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Master Product Catalogue"
        subtitle={`Centralized PIM for simple products, variants, bundles, HSN/GST, and internal SKUs (${String(total)} total).`}
        actions={
          <>
            {selectedIds.length > 0 && (
              <Button variant="secondary" size="sm" onClick={() => setConfirmArchiveOpen(true)}>
                <Archive className="h-4 w-4" aria-hidden="true" />
                <span>Archive ({selectedIds.length})</span>
              </Button>
            )}
            <div className="inline-flex rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] p-0.5">
              <button
                type="button"
                aria-label="Table view"
                onClick={() => setViewMode('table')}
                className={`flex h-8 w-8 items-center justify-center rounded-[6px] cursor-pointer ${
                  viewMode === 'table' ? 'bg-[var(--color-selected-bg)] text-[var(--color-primary)]' : 'text-[var(--color-muted-foreground)]'
                }`}
              >
                <List className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Grid view"
                onClick={() => setViewMode('grid')}
                className={`flex h-8 w-8 items-center justify-center rounded-[6px] cursor-pointer ${
                  viewMode === 'grid' ? 'bg-[var(--color-selected-bg)] text-[var(--color-primary)]' : 'text-[var(--color-muted-foreground)]'
                }`}
              >
                <LayoutGrid className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="relative">
              <Button variant="secondary" size="sm" onClick={() => setShowColsMenu((v) => !v)}>
                <Columns3 className="h-4 w-4" aria-hidden="true" />
                <span>Columns</span>
              </Button>
              {showColsMenu && (
                <div className="absolute right-0 z-20 mt-1 w-48 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] p-2 shadow-sm">
                  {Object.entries(visibleCols).map(([k, val]) => (
                    <label key={k} className="flex cursor-pointer items-center gap-2 px-2 py-1.5 text-[13px] capitalize">
                      <input
                        type="checkbox"
                        checked={val}
                        onChange={() =>
                          setVisibleCols((prev) => ({ ...prev, [k]: !prev[k as keyof typeof prev] }))
                        }
                      />
                      <span>{k}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
            <Link href="/catalogue/new">
              <Button size="sm">
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>New Product</span>
              </Button>
            </Link>
          </>
        }
      />

      <Card>
        <search>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              void loadProducts();
            }}
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5"
          >
            <div className="lg:col-span-2">
              <label htmlFor="cat-search" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                Search Name, SKU, Barcode, or HSN
              </label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--color-muted-foreground)]" aria-hidden="true" />
                <input
                  id="cat-search"
                  type="search"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search SKU or product..."
                  className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] pl-9 pr-3 text-[14px]"
                />
              </div>
            </div>
            <div>
              <label htmlFor="cat-status" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                Status
              </label>
              <select
                id="cat-status"
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value);
                  setPage(1);
                }}
                className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              >
                <option value="">All Statuses</option>
                <option value="ACTIVE">Active</option>
                <option value="INACTIVE">Inactive</option>
                <option value="ARCHIVED">Archived</option>
              </select>
            </div>
            <div>
              <label htmlFor="cat-type" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                Type
              </label>
              <select
                id="cat-type"
                value={productType}
                onChange={(e) => {
                  setProductType(e.target.value);
                  setPage(1);
                }}
                className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              >
                <option value="">All Types</option>
                <option value="SIMPLE">Simple</option>
                <option value="VARIABLE">Variable</option>
                <option value="BUNDLE">Bundle / Kit</option>
              </select>
            </div>
            <div>
              <label htmlFor="cat-sort" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                Sort By
              </label>
              <select
                id="cat-sort"
                value={`${sortBy}:${sortDir}`}
                onChange={(e) => {
                  const [sb, sd] = e.target.value.split(':') as ['createdAt' | 'name', 'asc' | 'desc'];
                  setSortBy(sb);
                  setSortDir(sd);
                }}
                className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              >
                <option value="createdAt:desc">Newest First</option>
                <option value="name:asc">Name (A–Z)</option>
                <option value="name:desc">Name (Z–A)</option>
              </select>
            </div>
          </form>
        </search>
      </Card>

      {error && <ErrorState message={error} />}

      {loading ? (
        <LoadingSkeleton rows={6} />
      ) : products.length === 0 ? (
        <EmptyState
          title="No products found"
          description="Create your first master product or import a CSV/XLSX catalogue."
        />
      ) : viewMode === 'grid' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {products.map((p) => {
              const firstVar = p.variants[0];
              const imgId = p.images?.[0]?.id;
              return (
                <ProductCard
                  key={p.id}
                  name={p.name}
                  sku={firstVar ? firstVar.masterSku : '—'}
                  pricePaise={firstVar?.sellingPricePaise ?? 0}
                  categoryName={p.category?.name ?? p.brand?.name ?? p.productType}
                  imageUrl={imgId ? `/api/v1/catalogue/images/${imgId}` : null}
                  footer={
                    <Link
                      href={`/catalogue/${p.id}`}
                      className="text-[12px] font-medium text-[var(--color-primary)] hover:underline"
                    >
                      Edit Product →
                    </Link>
                  }
                />
              );
            })}
          </div>
        </div>
      ) : (
        <Card>
          <DataTableWrapper label="Master product catalogue">
            <thead>
              <tr>
                <TableHeadCell>
                  <span className="sr-only">Select</span>
                </TableHeadCell>
                <TableHeadCell>Product</TableHeadCell>
                <TableHeadCell>Master SKU(s)</TableHeadCell>
                <TableHeadCell>Type</TableHeadCell>
                {visibleCols.category && <TableHeadCell>Category</TableHeadCell>}
                {visibleCols.brand && <TableHeadCell>Brand</TableHeadCell>}
                {visibleCols.hsn && <TableHeadCell>HSN</TableHeadCell>}
                {visibleCols.gst && <TableHeadCell numeric>GST %</TableHeadCell>}
                {visibleCols.price && <TableHeadCell numeric>Selling Price</TableHeadCell>}
                <TableHeadCell>Status</TableHeadCell>
              </tr>
            </thead>
            <tbody>
              {products.map((p) => {
                const firstVar = p.variants[0];
                return (
                  <tr key={p.id} className="hover:bg-[var(--color-surface-secondary)]">
                    <TableCell>
                      <input
                        type="checkbox"
                        aria-label={`Select ${p.name}`}
                        checked={selectedIds.includes(p.id)}
                        onChange={() => toggleSelect(p.id)}
                      />
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)]">
                          {p.images?.[0]?.id ? (
                            <img src={`/api/v1/catalogue/images/${p.images[0].id}`} alt={p.name} className="h-full w-full object-cover" />
                          ) : (
                            <Package className="h-4 w-4 text-[var(--color-muted-foreground)]" aria-hidden="true" />
                          )}
                        </div>
                        <Link
                          href={`/catalogue/${p.id}`}
                          className="font-medium text-[var(--color-primary)] hover:underline"
                        >
                          {p.name}
                        </Link>
                      </div>
                    </TableCell>
                    <TableCell mono>
                      {firstVar ? firstVar.masterSku : '—'}
                      {p.variants.length > 1 && ` (+${String(p.variants.length - 1)})`}
                    </TableCell>
                    <TableCell>
                      {p.productType}
                      {p.bundleMode ? ` (${p.bundleMode === 'VIRTUAL_KIT' ? 'Virtual' : 'Physical'})` : ''}
                    </TableCell>
                    {visibleCols.category && <TableCell>{p.category?.name ?? '—'}</TableCell>}
                    {visibleCols.brand && <TableCell>{p.brand?.name ?? '—'}</TableCell>}
                    {visibleCols.hsn && <TableCell mono>{p.hsnCode ?? '—'}</TableCell>}
                    {visibleCols.gst && <TableCell numeric>{(p.gstRateBps / 100).toFixed(2)}%</TableCell>}
                    {visibleCols.price && (
                      <TableCell numeric>{formatInrFromPaise(firstVar?.sellingPricePaise)}</TableCell>
                    )}
                    <TableCell>
                      <StatusIndicator
                        tone={p.status === 'ACTIVE' ? 'success' : p.status === 'INACTIVE' ? 'warning' : 'neutral'}
                        label={p.status}
                      />
                    </TableCell>
                  </tr>
                );
              })}
            </tbody>
          </DataTableWrapper>

          <div className="mt-4 flex items-center justify-between text-[13px] text-[var(--color-muted-foreground)]">
            <span>
              Page {page} of {totalPages}
            </span>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                Previous
              </Button>
              <Button variant="secondary" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          </div>
        </Card>
      )}

      <Dialog
        open={confirmArchiveOpen}
        onClose={() => setConfirmArchiveOpen(false)}
        title="Archive Selected Products"
      >
        <p className="text-[14px] text-[var(--color-muted-foreground)]">
          Archiving marks {selectedIds.length} product(s) and their variants as ARCHIVED while preserving historical inventory movements. Continue?
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirmArchiveOpen(false)}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={handleBulkArchive}>
            Confirm Archive
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
