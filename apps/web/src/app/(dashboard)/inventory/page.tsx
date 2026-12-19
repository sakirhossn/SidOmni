'use client';

import { CheckCircle2, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { ActiveFilterBar, type ActiveFilterItem } from '@/components/ui/active-filter-bar';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch, formatInrFromPaise } from '@/lib/api-client';
import { buildFilterSearchParams, parseSharedFilters } from '@/lib/url-filters';

interface BalanceRow {
  id: string;
  physicalQty: number;
  sellableQty: number;
  reservedQty: number;
  damagedQty: number;
  inTransitQty: number;
  safetyStock: number;
  availableToSellQty: number;
  avgCostPaise?: number;
  totalValuePaise?: number;
  variant?: { masterSku: string; variantName: string; reorderLevel: number; product?: { id: string; name: string } };
  location?: { id: string; code: string; name: string };
}

function InventoryOverviewContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const filters = useMemo(() => parseSharedFilters(searchParams), [searchParams]);
  const lowStockOnly = searchParams.get('lowStockOnly') === 'true';

  const [balances, setBalances] = useState<BalanceRow[]>([]);
  const [locations, setLocations] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [searchDraft, setSearchDraft] = useState(filters.q);
  const [totalPages, setTotalPages] = useState(1);
  const [summary, setSummary] = useState<{
    totalPhysicalQty: number;
    totalAvailableToSellQty: number;
    totalInTransitQty: number;
    totalValuePaise: string | null;
  } | null>(null);
  const [reconcileResult, setReconcileResult] = useState<{ balanced: boolean; checkedBalances: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSearchDraft(filters.q);
  }, [filters.q]);

  const updateFilters = useCallback(
    (patch: Record<string, string | number | undefined | null>, resetPage = true) => {
      const next = buildFilterSearchParams(new URLSearchParams(searchParams.toString()), patch, { resetPage });
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page: String(filters.page), limit: '25' });
      if (filters.locationId) params.set('locationId', filters.locationId);
      if (filters.q) params.set('q', filters.q);
      if (lowStockOnly) params.set('lowStockOnly', 'true');

      const [balRes, locRes] = await Promise.all([
        apiFetch<{
          data: BalanceRow[];
          meta: { totalPages: number };
          summary?: {
            totalPhysicalQty: number;
            totalAvailableToSellQty: number;
            totalInTransitQty: number;
            totalValuePaise: string | null;
          };
        }>(`/inventory/balances?${params.toString()}`),
        apiFetch<{ data: Array<{ id: string; code: string; name: string }> }>('/locations'),
      ]);
      setBalances(balRes.data);
      setTotalPages(balRes.meta.totalPages);
      setSummary(balRes.summary ?? null);
      setLocations(locRes.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load inventory');
    } finally {
      setLoading(false);
    }
  }, [filters.page, filters.locationId, filters.q, lowStockOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleReconcile = async () => {
    setError(null);
    try {
      const res = await apiFetch<{ balanced: boolean; checkedBalances: number }>('/inventory/reconcile');
      setReconcileResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reconciliation failed');
    }
  };

  const totalPhysical = summary?.totalPhysicalQty ?? balances.reduce((s, b) => s + b.physicalQty, 0);
  const totalAvailable = summary?.totalAvailableToSellQty ?? balances.reduce((s, b) => s + b.availableToSellQty, 0);
  const totalInTransit = summary?.totalInTransitQty ?? balances.reduce((s, b) => s + b.inTransitQty, 0);
  const hasCost = summary ? summary.totalValuePaise !== null : balances.some((b) => b.totalValuePaise !== undefined);
  const totalValPaise = summary?.totalValuePaise !== null && summary?.totalValuePaise !== undefined
    ? Number(summary.totalValuePaise)
    : balances.reduce((s, b) => s + (b.totalValuePaise ?? 0), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Inventory Overview</h1>
          <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
            Transactional stock balances per SKU and location with non-overlapping quantities.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={handleReconcile}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            <span>Reconcile Ledger</span>
          </Button>
          <Link
            href="/inventory/adjustments"
            className="inline-flex min-h-[40px] items-center rounded-[8px] bg-[var(--color-primary)] px-4 text-[14px] font-medium text-[var(--color-primary-foreground)]"
          >
            New Adjustment
          </Link>
        </div>
      </div>

      {reconcileResult && (
        <div role="status" className="flex items-center gap-2 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-[13px]">
          <CheckCircle2 className="h-4 w-4 text-[var(--color-success)]" aria-hidden="true" />
          <span>
            Ledger Reconciliation ({reconcileResult.checkedBalances} balance rows):{' '}
            <strong>{reconcileResult.balanced ? 'BALANCED (0 mismatches)' : 'MISMATCH DETECTED'}</strong>
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Physical On-Hand (Total)</p>
          <p className="mt-1 text-[28px] font-semibold tabular-nums">{totalPhysical}</p>
          <p className="mt-1 text-[12px] text-[var(--color-muted-foreground)]">Sellable + Reserved + Damaged</p>
        </Card>
        <Card>
          <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Available-to-Sell (Total)</p>
          <p className="mt-1 text-[28px] font-semibold tabular-nums">{totalAvailable}</p>
          <p className="mt-1 text-[12px] text-[var(--color-muted-foreground)]">max(0, Physical - Reserved - Damaged - Safety)</p>
        </Card>
        <Card>
          <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">In-Transit (Total)</p>
          <p className="mt-1 text-[28px] font-semibold tabular-nums">{totalInTransit}</p>
          <p className="mt-1 text-[12px] text-[var(--color-muted-foreground)]">Dispatched transfers awaiting receipt</p>
        </Card>
        <Card>
          <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Stock Valuation (Total)</p>
          <p className="mt-1 text-[28px] font-semibold tabular-nums">{hasCost ? formatInrFromPaise(totalValPaise) : 'Restricted'}</p>
          <p className="mt-1 text-[12px] text-[var(--color-muted-foreground)]">{hasCost ? 'Weighted average cost' : 'Requires inventory:cost:read'}</p>
        </Card>
      </div>

      <Card>
        <search>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 sm:items-end">
            <div className="sm:col-span-2">
              <label htmlFor="inv-search" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                Search SKU or Product
              </label>
              <input
                id="inv-search"
                type="search"
                value={searchDraft}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchDraft(val);
                  updateFilters({ q: val });
                }}
                placeholder="Search SKU..."
                className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              />
            </div>
            <div>
              <label htmlFor="inv-loc" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
                Location
              </label>
              <select
                id="inv-loc"
                value={filters.locationId}
                onChange={(e) => updateFilters({ locationId: e.target.value })}
                className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              >
                <option value="">All Authorized Locations</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} — {l.name}
                  </option>
                ))}
              </select>
            </div>
            <label className="flex min-h-[40px] items-center gap-2 text-[13px]">
              <input
                type="checkbox"
                checked={lowStockOnly}
                onChange={(e) => updateFilters({ lowStockOnly: e.target.checked ? 'true' : '' })}
              />
              <span>Low stock only</span>
            </label>
          </div>
        </search>
        {(() => {
          const items: ActiveFilterItem[] = [];
          if (filters.locationId) {
            const loc = locations.find((l) => l.id === filters.locationId);
            items.push({ key: 'locationId', label: 'Location', value: loc ? `${loc.code} — ${loc.name}` : filters.locationId.slice(0, 8), onRemove: () => updateFilters({ locationId: '' }) });
          }
          if (filters.q) items.push({ key: 'q', label: 'Search', value: filters.q, onRemove: () => { setSearchDraft(''); updateFilters({ q: '' }); } });
          if (lowStockOnly) items.push({ key: 'lowStockOnly', label: 'Stock', value: 'Low stock only', onRemove: () => updateFilters({ lowStockOnly: '' }) });
          return (
            <ActiveFilterBar
              className="mt-3"
              items={items}
              onResetAll={() => {
                setSearchDraft('');
                router.replace(pathname, { scroll: false });
              }}
            />
          );
        })()}
      </Card>

      {error && <ErrorState message={error} />}

      {loading ? (
        <LoadingSkeleton rows={6} />
      ) : balances.length === 0 ? (
        <EmptyState title="No inventory balances" description="Record opening stock or import an opening stock sheet." />
      ) : (
        <Card>
          {/* Mobile card layout for narrow viewports */}
          <div className="space-y-3 md:hidden">
            {balances.map((b) => {
              const isLow = b.availableToSellQty <= (b.variant?.reorderLevel ?? 0);
              return (
                <div key={b.id} className="rounded-[8px] border border-[var(--color-border)] p-3 text-[13px]">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono text-[12px] font-semibold">{b.variant?.masterSku ?? '—'}</p>
                      <p className="text-[var(--color-muted-foreground)]">{b.variant?.product?.name ?? b.variant?.variantName ?? '—'}</p>
                    </div>
                    <StatusIndicator tone={isLow ? 'warning' : 'success'} label={isLow ? 'Low Stock' : 'Healthy'} />
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-2 border-t border-[var(--color-border)] pt-2 text-[12px]">
                    <div><span className="text-[var(--color-muted-foreground)]">Loc:</span> <span className="font-mono">{b.location?.code ?? '—'}</span></div>
                    <div><span className="text-[var(--color-muted-foreground)]">Phys:</span> <span className="tabular-nums font-medium">{b.physicalQty}</span></div>
                    <div><span className="text-[var(--color-muted-foreground)]">ATS:</span> <span className="tabular-nums font-semibold">{b.availableToSellQty}</span></div>
                    <div><span className="text-[var(--color-muted-foreground)]">Res:</span> <span className="tabular-nums">{b.reservedQty}</span></div>
                    <div><span className="text-[var(--color-muted-foreground)]">Dmg:</span> <span className="tabular-nums">{b.damagedQty}</span></div>
                    <div><span className="text-[var(--color-muted-foreground)]">InTr:</span> <span className="tabular-nums">{b.inTransitQty}</span></div>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="hidden md:block">
            <DataTableWrapper label="Inventory balances">
            <thead>
              <tr>
                <TableHeadCell>SKU</TableHeadCell>
                <TableHeadCell>Product / Variant</TableHeadCell>
                <TableHeadCell>Location</TableHeadCell>
                <TableHeadCell numeric>Physical</TableHeadCell>
                <TableHeadCell numeric>Sellable</TableHeadCell>
                <TableHeadCell numeric>Reserved</TableHeadCell>
                <TableHeadCell numeric>Damaged</TableHeadCell>
                <TableHeadCell numeric>In-Transit</TableHeadCell>
                <TableHeadCell numeric>Safety</TableHeadCell>
                <TableHeadCell numeric>ATS</TableHeadCell>
                {hasCost && <TableHeadCell numeric>Avg Cost</TableHeadCell>}
                <TableHeadCell>Health</TableHeadCell>
              </tr>
            </thead>
            <tbody>
              {balances.map((b) => {
                const isLow = b.availableToSellQty <= (b.variant?.reorderLevel ?? 0);
                return (
                  <tr key={b.id}>
                    <TableCell mono>{b.variant?.masterSku ?? '—'}</TableCell>
                    <TableCell>{b.variant?.product?.name ?? b.variant?.variantName ?? '—'}</TableCell>
                    <TableCell mono>{b.location?.code ?? '—'}</TableCell>
                    <TableCell numeric>{b.physicalQty}</TableCell>
                    <TableCell numeric>{b.sellableQty}</TableCell>
                    <TableCell numeric>{b.reservedQty}</TableCell>
                    <TableCell numeric>{b.damagedQty}</TableCell>
                    <TableCell numeric>{b.inTransitQty}</TableCell>
                    <TableCell numeric>{b.safetyStock}</TableCell>
                    <TableCell numeric>{b.availableToSellQty}</TableCell>
                    {hasCost && <TableCell numeric>{formatInrFromPaise(b.avgCostPaise)}</TableCell>}
                    <TableCell>
                      <StatusIndicator tone={isLow ? 'warning' : 'success'} label={isLow ? 'Low Stock' : 'Healthy'} />
                    </TableCell>
                  </tr>
                );
              })}
            </tbody>
          </DataTableWrapper>
          </div>
          <div className="mt-4 flex items-center justify-between text-[13px] text-[var(--color-muted-foreground)]">
            <span>Page {filters.page} of {totalPages}</span>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={filters.page <= 1} onClick={() => updateFilters({ page: filters.page - 1 }, false)}>Previous</Button>
              <Button variant="secondary" disabled={filters.page >= totalPages} onClick={() => updateFilters({ page: filters.page + 1 }, false)}>Next</Button>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}

export default function InventoryOverviewPage() {
  return (
    <Suspense fallback={<LoadingSkeleton rows={6} />}>
      <InventoryOverviewContent />
    </Suspense>
  );
}
