'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { hasPermission, type RoleCode } from '@sidomni/shared';
import { AlertTriangle, Building2, FileText, PackagePlus, ShoppingBag } from 'lucide-react';
import { ActiveFilterBar, type ActiveFilterItem } from '@/components/ui/active-filter-bar';
import { apiFetch } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { StatusIndicator } from '@/components/ui/badge';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { buildFilterSearchParams, sanitizeUuidParam } from '@/lib/url-filters';

type PurchasingTab = 'orders' | 'suppliers' | 'reorder' | 'financials';

interface SupplierRecord {
  id: string;
  code: string;
  name: string;
  gstin?: string | null;
  paymentTermsDays: number;
  products?: Array<{ id: string }>;
}

interface PoItemRecord {
  id: string;
  variantId: string;
  skuSnapshot: string;
  orderedQty: number;
  receivedQty: number;
  unitCostPaise: string;
}

interface PurchaseOrderRecord {
  id: string;
  poNumber: string;
  locationId: string;
  status: string;
  totalPaise: string;
  supplier?: { name: string } | null;
  items: PoItemRecord[];
}

interface ReorderSuggestion {
  variantId: string;
  masterSku: string;
  productName: string;
  sellableQty: number;
  reorderLevel: number;
  suggestedOrderQty: number;
  preferredSupplier?: { supplierName: string; unitCostPaise: string } | null;
}

interface SupplierInvoiceRecord {
  id: string;
  supplierId: string;
  invoiceNumber: string;
  totalPaise: string;
  paidPaise: string;
  status: string;
}

interface OutstandingRow {
  supplierId: string;
  supplierName: string;
  totalInvoicedPaise: string;
  totalPaidPaise: string;
  outstandingPaise: string;
}

interface LocationOption {
  id: string;
  code: string;
  name: string;
}

interface VariantOption {
  id: string;
  masterSku: string;
  productName: string;
}

function formatInr(paise: string | number | bigint): string {
  return `₹${(Number(paise) / 100).toFixed(2)}`;
}

const ctrlCls =
  'min-h-[44px] sm:min-h-[38px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[14px]';

const VALID_PURCHASING_TABS = new Set<PurchasingTab>(['orders', 'suppliers', 'reorder', 'financials']);

function PurchasingContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const rawTab = searchParams.get('tab') as PurchasingTab | null;
  const tab: PurchasingTab = rawTab && VALID_PURCHASING_TABS.has(rawTab) ? rawTab : 'orders';
  const urlLocationId = useMemo(() => sanitizeUuidParam(searchParams.get('locationId')), [searchParams]);

  const [role, setRole] = useState<RoleCode | null>(null);

  const updatePurchasingParams = useCallback(
    (patch: Record<string, string | undefined | null>) => {
      const next = buildFilterSearchParams(new URLSearchParams(searchParams.toString()), patch);
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>([]);
  const [pos, setPos] = useState<PurchaseOrderRecord[]>([]);
  const [suggestions, setSuggestions] = useState<ReorderSuggestion[]>([]);
  const [financials, setFinancials] = useState<{
    invoices: SupplierInvoiceRecord[];
    payments: unknown[];
    outstandingBySupplier: OutstandingRow[];
  }>({
    invoices: [],
    payments: [],
    outstandingBySupplier: [],
  });
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [variants, setVariants] = useState<VariantOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [supCode, setSupCode] = useState('');
  const [supName, setSupName] = useState('');
  const [supGstin, setSupGstin] = useState('');
  const [supPhone, setSupPhone] = useState('');

  const [mapSupId, setMapSupId] = useState('');
  const [mapVarId, setMapVarId] = useState('');
  const [mapCostInr, setMapCostInr] = useState('100.00');
  const [mapPreferred, setMapPreferred] = useState(true);

  const [poSupId, setPoSupId] = useState('');
  const [poLocId, setPoLocId] = useState('');
  const [poVarId, setPoVarId] = useState('');
  const [poQty, setPoQty] = useState('10');
  const [poCostInr, setPoCostInr] = useState('100.00');

  const [invSupId, setInvSupId] = useState('');
  const [invNumber, setInvNumber] = useState('');
  const [invSubtotalInr, setInvSubtotalInr] = useState('1000.00');
  const [invTaxInr, setInvTaxInr] = useState('180.00');

  const [paySupId, setPaySupId] = useState('');
  const [payInvId, setPayInvId] = useState('');
  const [payAmtInr, setPayAmtInr] = useState('500.00');
  const [payMethod, setPayMethod] = useState<'BANK_TRANSFER' | 'UPI' | 'CASH' | 'CHEQUE'>('BANK_TRANSFER');
  const [payRef, setPayRef] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [me, supList, poList, reoList, fin, locs, prods] = await Promise.all([
        apiFetch<{ role: RoleCode | null }>('/auth/me').catch(() => ({ role: null })),
        apiFetch<SupplierRecord[]>('/purchasing/suppliers'),
        apiFetch<PurchaseOrderRecord[]>('/purchasing/purchase-orders'),
        apiFetch<ReorderSuggestion[]>('/purchasing/reorder-suggestions'),
        apiFetch<{ invoices: SupplierInvoiceRecord[]; payments: unknown[]; outstandingBySupplier: OutstandingRow[] }>(
          '/purchasing/financials',
        ),
        apiFetch<{ data: LocationOption[] }>('/locations'),
        apiFetch<{ data: Array<{ name: string; variants: Array<{ id: string; masterSku: string }> }> }>(
          '/catalogue/products?limit=100',
        ),
      ]);
      if (me.role) setRole(me.role);
      setSuppliers(supList);
      setPos(poList);
      setSuggestions(reoList);
      setFinancials(fin);
      setLocations(locs.data);

      const flat: VariantOption[] = [];
      for (const p of prods.data) {
        for (const v of p.variants) {
          flat.push({ id: v.id, masterSku: v.masterSku, productName: p.name });
        }
      }
      setVariants(flat);

      if (!poSupId && supList[0]?.id) setPoSupId(supList[0].id);
      if (!mapSupId && supList[0]?.id) setMapSupId(supList[0].id);
      if (!invSupId && supList[0]?.id) setInvSupId(supList[0].id);
      if (!paySupId && supList[0]?.id) setPaySupId(supList[0].id);
      if (!poLocId && locs.data[0]?.id) setPoLocId(locs.data[0].id);
      if (!poVarId && flat[0]?.id) setPoVarId(flat[0].id);
      if (!mapVarId && flat[0]?.id) setMapVarId(flat[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load purchasing');
    } finally {
      setLoading(false);
    }
  }, [poSupId, mapSupId, invSupId, paySupId, poLocId, poVarId, mapVarId]);

  useEffect(() => {
    void load();
  }, [load]);

  const runAction = async (key: string, fn: () => Promise<void>, successMsg: string) => {
    setBusyKey(key);
    setError(null);
    setStatusMsg(null);
    try {
      await fn();
      setStatusMsg(successMsg);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Purchasing action failed');
    } finally {
      setBusyKey(null);
    }
  };

  const canWrite = role ? hasPermission(role, 'purchasing:write') : false;
  const canApprove = role ? hasPermission(role, 'purchasing:approve') : false;
  const canReceive = role ? hasPermission(role, 'warehouse:operate') : false;

  if (loading && suppliers.length === 0 && pos.length === 0) return <LoadingSkeleton rows={6} />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Purchasing &amp; Suppliers</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Supplier directory, purchase orders &amp; approvals, partial/complete GRNs, supplier invoices, and reorder suggestions.
        </p>
      </div>

      {statusMsg && (
        <div role="status" className="rounded-[8px] border border-[var(--color-primary)] bg-[var(--color-surface)] px-4 py-3 text-[13px]">
          {statusMsg}
        </div>
      )}
      {error && <ErrorState message={error} onRetry={() => void load()} />}

      {urlLocationId && (() => {
        const loc = locations.find((l) => l.id === urlLocationId);
        const items: ActiveFilterItem[] = [
          {
            key: 'locationId',
            label: 'Location',
            value: loc ? `${loc.code} — ${loc.name}` : urlLocationId.slice(0, 8),
            onRemove: () => updatePurchasingParams({ locationId: '' }),
          },
        ];
        return <ActiveFilterBar items={items} onResetAll={() => updatePurchasingParams({ locationId: '' })} />;
      })()}

      <div className="flex flex-wrap gap-2 border-b border-[var(--color-border)] pb-3" role="tablist">
        {(
          [
            ['orders', 'Purchase Orders & GRNs', ShoppingBag],
            ['suppliers', 'Suppliers & Mapping', Building2],
            ['reorder', `Reorder Suggestions (${String(suggestions.length)})`, AlertTriangle],
            ['financials', 'Invoices & Payments', FileText],
          ] as const
        ).map(([key, label, Icon]) => (
          <Button
            key={key}
            type="button"
            variant={tab === key ? 'primary' : 'outline'}
            size="sm"
            onClick={() => updatePurchasingParams({ tab: key })}
            role="tab"
            aria-selected={tab === key}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
            <span>{label}</span>
          </Button>
        ))}
      </div>

      {tab === 'orders' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {canWrite && (
            <Card>
              <h2 className="text-[16px] font-semibold">Create Purchase Order</h2>
              <form
                className="mt-4 space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runAction(
                    'create-po',
                    async () => {
                      await apiFetch('/purchasing/purchase-orders', {
                        method: 'POST',
                        body: JSON.stringify({
                          supplierId: poSupId,
                          locationId: poLocId,
                          submitForApproval: true,
                          idempotencyKey: `po-${crypto.randomUUID()}`,
                          items: [
                            {
                              variantId: poVarId,
                              orderedQty: Number(poQty),
                              unitCostPaise: Math.round(Number(poCostInr) * 100),
                            },
                          ],
                        }),
                      });
                    },
                    'Purchase order created and submitted for approval.',
                  );
                }}
              >
                <select className={ctrlCls} aria-label="Supplier" value={poSupId} onChange={(e) => setPoSupId(e.target.value)} required>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} — {s.name}
                    </option>
                  ))}
                </select>
                <select className={ctrlCls} aria-label="Destination Location" value={poLocId} onChange={(e) => setPoLocId(e.target.value)} required>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.code} — {l.name}
                    </option>
                  ))}
                </select>
                <select className={ctrlCls} aria-label="Product Variant" value={poVarId} onChange={(e) => setPoVarId(e.target.value)} required>
                  {variants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.masterSku} — {v.productName}
                    </option>
                  ))}
                </select>
                <div className="grid grid-cols-2 gap-2">
                  <input className={ctrlCls} aria-label="Quantity" type="number" min={1} value={poQty} onChange={(e) => setPoQty(e.target.value)} placeholder="Qty" required />
                  <input className={ctrlCls} aria-label="Unit Cost INR" type="number" step="0.01" min={0} value={poCostInr} onChange={(e) => setPoCostInr(e.target.value)} placeholder="Cost ₹" required />
                </div>
                <Button type="submit" className="w-full" disabled={busyKey !== null || !poSupId || !poLocId || !poVarId}>
                  <PackagePlus className="h-4 w-4" aria-hidden="true" />
                  <span>Create &amp; Submit PO</span>
                </Button>
              </form>
            </Card>
          )}

          <Card className={canWrite ? 'lg:col-span-2' : 'lg:col-span-3'}>
            <h2 className="text-[16px] font-semibold">Purchase Orders ({pos.length})</h2>
            <div className="mt-3 space-y-3">
              {pos.length === 0 ? (
                <EmptyState title="No purchase orders" description="Create a purchase order to procure stock from a supplier." />
              ) : (
                pos.map((po) => (
                  <div key={po.id} className="rounded-[8px] border border-[var(--color-border)] p-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-mono text-[14px] font-semibold">{po.poNumber}</span>
                        <span className="ml-2 text-[13px] text-[var(--color-muted-foreground)]">
                          {po.supplier?.name}
                        </span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-mono text-[13px] font-semibold tabular-nums">{formatInr(po.totalPaise)}</span>
                        <StatusIndicator
                          tone={
                            po.status === 'RECEIVED'
                              ? 'success'
                              : po.status === 'CANCELLED'
                                ? 'error'
                                : po.status === 'APPROVED' || po.status === 'PARTIALLY_RECEIVED'
                                  ? 'info'
                                  : 'warning'
                          }
                          label={po.status}
                        />
                      </div>
                    </div>
                    <div className="text-[12px] text-[var(--color-muted-foreground)]">
                      {po.items.map((it) => (
                        <div key={it.id} className="flex justify-between">
                          <span className="font-mono">{it.skuSnapshot}</span>
                          <span className="tabular-nums">
                            Received {it.receivedQty} / {it.orderedQty} @ {formatInr(it.unitCostPaise)}
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {(po.status === 'DRAFT' || po.status === 'PENDING_APPROVAL') && canApprove && (
                        <Button
                          size="sm"
                          disabled={busyKey !== null}
                          onClick={() =>
                            void runAction(
                              `app-po-${po.id}`,
                              async () => {
                                await apiFetch(`/purchasing/purchase-orders/${po.id}/approve`, { method: 'POST', body: JSON.stringify({}) });
                              },
                              `PO ${po.poNumber} approved.`,
                            )
                          }
                        >
                          Approve PO
                        </Button>
                      )}
                      {(po.status === 'APPROVED' || po.status === 'PARTIALLY_RECEIVED') && canReceive && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busyKey !== null}
                          onClick={() =>
                            void runAction(
                              `grn-${po.id}`,
                              async () => {
                                const remItems = po.items
                                  .filter((it) => it.orderedQty > it.receivedQty)
                                  .map((it) => ({
                                    poItemId: it.id,
                                    variantId: it.variantId,
                                    receivedQty: it.orderedQty - it.receivedQty,
                                    unitCostPaise: Number(it.unitCostPaise),
                                  }));
                                await apiFetch('/purchasing/grns', {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    purchaseOrderId: po.id,
                                    locationId: po.locationId,
                                    idempotencyKey: `grn-${po.id}-${crypto.randomUUID()}`,
                                    items: remItems,
                                  }),
                                });
                              },
                              'GRN created (QC Pending in WMS).',
                            )
                          }
                        >
                          Receive Remaining (Create GRN)
                        </Button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      )}

      {tab === 'suppliers' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {canWrite && (
            <div className="space-y-6">
              <Card>
                <h2 className="text-[16px] font-semibold">Add Supplier</h2>
                <form
                  className="mt-4 space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runAction(
                      'create-sup',
                      async () => {
                        await apiFetch('/purchasing/suppliers', {
                          method: 'POST',
                          body: JSON.stringify({
                            code: supCode,
                            name: supName,
                            gstin: supGstin || undefined,
                            phone: supPhone || undefined,
                          }),
                        });
                        setSupCode('');
                        setSupName('');
                        setSupGstin('');
                        setSupPhone('');
                      },
                      'Supplier added.',
                    );
                  }}
                >
                  <input className={ctrlCls} aria-label="Supplier Code" placeholder="Supplier Code (e.g. SUP-01)" value={supCode} onChange={(e) => setSupCode(e.target.value)} required />
                  <input className={ctrlCls} aria-label="Supplier Name" placeholder="Supplier Name" value={supName} onChange={(e) => setSupName(e.target.value)} required />
                  <input className={ctrlCls} aria-label="Supplier GSTIN" placeholder="GSTIN (15 chars, optional)" value={supGstin} onChange={(e) => setSupGstin(e.target.value)} />
                  <input className={ctrlCls} aria-label="Supplier Phone" placeholder="Phone (optional)" value={supPhone} onChange={(e) => setSupPhone(e.target.value)} />
                  <Button type="submit" className="w-full" disabled={busyKey !== null}>
                    Create Supplier
                  </Button>
                </form>
              </Card>

              <Card>
                <h2 className="text-[16px] font-semibold">Map Supplier Product</h2>
                <form
                  className="mt-4 space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runAction(
                      'map-sup-prod',
                      async () => {
                        await apiFetch('/purchasing/supplier-products', {
                          method: 'POST',
                          body: JSON.stringify({
                            supplierId: mapSupId,
                            variantId: mapVarId,
                            unitCostPaise: Math.round(Number(mapCostInr) * 100),
                            isPreferred: mapPreferred,
                          }),
                        });
                      },
                      'Supplier product mapping saved.',
                    );
                  }}
                >
                  <select className={ctrlCls} aria-label="Supplier" value={mapSupId} onChange={(e) => setMapSupId(e.target.value)}>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>{s.code} — {s.name}</option>
                    ))}
                  </select>
                  <select className={ctrlCls} aria-label="Variant" value={mapVarId} onChange={(e) => setMapVarId(e.target.value)}>
                    {variants.map((v) => (
                      <option key={v.id} value={v.id}>{v.masterSku} — {v.productName}</option>
                    ))}
                  </select>
                  <input className={ctrlCls} aria-label="Supplier Unit Cost (INR)" type="number" step="0.01" min={0} value={mapCostInr} onChange={(e) => setMapCostInr(e.target.value)} placeholder="Cost ₹" />
                  <label className="flex items-center gap-2 text-[13px]">
                    <input type="checkbox" checked={mapPreferred} onChange={(e) => setMapPreferred(e.target.checked)} />
                    <span>Preferred supplier</span>
                  </label>
                  <Button type="submit" variant="secondary" className="w-full" disabled={busyKey !== null}>
                    Save Mapping
                  </Button>
                </form>
              </Card>
            </div>
          )}

          <Card className={canWrite ? 'lg:col-span-2' : 'lg:col-span-3'}>
            <h2 className="text-[16px] font-semibold">Supplier Master ({suppliers.length})</h2>
            <div className="mt-3">
              {suppliers.length === 0 ? (
                <EmptyState title="No suppliers" description="Add your first supplier to manage purchase orders." />
              ) : (
                <DataTableWrapper label="Suppliers">
                  <thead>
                    <tr>
                      <TableHeadCell>Code</TableHeadCell>
                      <TableHeadCell>Name</TableHeadCell>
                      <TableHeadCell>GSTIN</TableHeadCell>
                      <TableHeadCell numeric>Mapped SKUs</TableHeadCell>
                      <TableHeadCell numeric>Terms (Days)</TableHeadCell>
                    </tr>
                  </thead>
                  <tbody>
                    {suppliers.map((s) => (
                      <tr key={s.id}>
                        <TableCell mono>{s.code}</TableCell>
                        <TableCell>{s.name}</TableCell>
                        <TableCell mono>{s.gstin ?? '—'}</TableCell>
                        <TableCell numeric>{s.products?.length ?? 0}</TableCell>
                        <TableCell numeric>{s.paymentTermsDays}</TableCell>
                      </tr>
                    ))}
                  </tbody>
                </DataTableWrapper>
              )}
            </div>
          </Card>
        </div>
      )}

      {tab === 'reorder' && (
        <Card>
          <h2 className="text-[16px] font-semibold">Low-Stock &amp; Reorder Suggestions ({suggestions.length})</h2>
          <div className="mt-3">
            {suggestions.length === 0 ? (
              <EmptyState title="Stock levels healthy" description="No active SKUs are currently at or below their reorder level." />
            ) : (
              <DataTableWrapper label="Reorder suggestions">
                <thead>
                  <tr>
                    <TableHeadCell>SKU</TableHeadCell>
                    <TableHeadCell>Product</TableHeadCell>
                    <TableHeadCell numeric>Sellable</TableHeadCell>
                    <TableHeadCell numeric>Reorder Level</TableHeadCell>
                    <TableHeadCell numeric>Suggested Qty</TableHeadCell>
                    <TableHeadCell>Preferred Supplier</TableHeadCell>
                  </tr>
                </thead>
                <tbody>
                  {suggestions.map((s) => (
                    <tr key={s.variantId}>
                      <TableCell mono>{s.masterSku}</TableCell>
                      <TableCell>{s.productName}</TableCell>
                      <TableCell numeric>{s.sellableQty}</TableCell>
                      <TableCell numeric>{s.reorderLevel}</TableCell>
                      <TableCell numeric>{s.suggestedOrderQty}</TableCell>
                      <TableCell>
                        {s.preferredSupplier
                          ? `${s.preferredSupplier.supplierName} (${formatInr(s.preferredSupplier.unitCostPaise)})`
                          : 'Unassigned'}
                      </TableCell>
                    </tr>
                  ))}
                </tbody>
              </DataTableWrapper>
            )}
          </div>
        </Card>
      )}

      {tab === 'financials' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {canWrite && (
              <Card>
                <h2 className="text-[16px] font-semibold">Record Supplier Invoice</h2>
                <form
                  className="mt-4 space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runAction(
                      'create-inv',
                      async () => {
                        await apiFetch('/purchasing/invoices', {
                          method: 'POST',
                          body: JSON.stringify({
                            supplierId: invSupId,
                            invoiceNumber: invNumber,
                            invoiceDate: new Date().toISOString(),
                            subtotalPaise: Math.round(Number(invSubtotalInr) * 100),
                            taxPaise: Math.round(Number(invTaxInr) * 100),
                          }),
                        });
                        setInvNumber('');
                      },
                      'Supplier invoice recorded.',
                    );
                  }}
                >
                  <select className={ctrlCls} aria-label="Supplier" value={invSupId} onChange={(e) => setInvSupId(e.target.value)}>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>{s.code} — {s.name}</option>
                    ))}
                  </select>
                  <input className={ctrlCls} aria-label="Supplier Invoice Number" placeholder="Supplier Invoice #" value={invNumber} onChange={(e) => setInvNumber(e.target.value)} required />
                  <div className="grid grid-cols-2 gap-2">
                    <input className={ctrlCls} aria-label="Supplier Invoice Subtotal (INR)" type="number" step="0.01" min={0} value={invSubtotalInr} onChange={(e) => setInvSubtotalInr(e.target.value)} placeholder="Subtotal ₹" />
                    <input className={ctrlCls} aria-label="Supplier Invoice Tax (INR)" type="number" step="0.01" min={0} value={invTaxInr} onChange={(e) => setInvTaxInr(e.target.value)} placeholder="Tax ₹" />
                  </div>
                  <Button type="submit" disabled={busyKey !== null || !invSupId}>Save Invoice</Button>
                </form>
              </Card>
            )}

            {canApprove && (
              <Card>
                <h2 className="text-[16px] font-semibold">Record Supplier Payment</h2>
                <form
                  className="mt-4 space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runAction(
                      'rec-pay',
                      async () => {
                        await apiFetch('/purchasing/payments', {
                          method: 'POST',
                          body: JSON.stringify({
                            supplierId: paySupId,
                            supplierInvoiceId: payInvId || undefined,
                            amountPaise: Math.round(Number(payAmtInr) * 100),
                            paymentMethod: payMethod,
                            referenceNumber: payRef || undefined,
                            idempotencyKey: `spay-${crypto.randomUUID()}`,
                          }),
                        });
                        setPayRef('');
                      },
                      'Supplier payment recorded.',
                    );
                  }}
                >
                  <select className={ctrlCls} aria-label="Supplier" value={paySupId} onChange={(e) => setPaySupId(e.target.value)}>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>{s.code} — {s.name}</option>
                    ))}
                  </select>
                  <select className={ctrlCls} aria-label="Invoice (optional)" value={payInvId} onChange={(e) => setPayInvId(e.target.value)}>
                    <option value="">On-Account (No specific invoice)</option>
                    {financials.invoices
                      .filter((i) => i.supplierId === paySupId && i.status !== 'PAID')
                      .map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.invoiceNumber} (Due: {formatInr(BigInt(i.totalPaise) - BigInt(i.paidPaise))})
                        </option>
                      ))}
                  </select>
                  <div className="grid grid-cols-2 gap-2">
                    <input className={ctrlCls} aria-label="Supplier Payment Amount (INR)" type="number" step="0.01" min="0.01" value={payAmtInr} onChange={(e) => setPayAmtInr(e.target.value)} placeholder="Amount ₹" />
                    <select
                      className={ctrlCls}
                      aria-label="Payment Method"
                      value={payMethod}
                      onChange={(e) => setPayMethod(e.target.value as 'BANK_TRANSFER' | 'UPI' | 'CASH' | 'CHEQUE')}
                    >
                      <option value="BANK_TRANSFER">Bank Transfer</option>
                      <option value="UPI">UPI</option>
                      <option value="CASH">Cash</option>
                      <option value="CHEQUE">Cheque</option>
                    </select>
                  </div>
                  <input className={ctrlCls} aria-label="Payment Reference Number" placeholder="UTR / Cheque / Reference #" value={payRef} onChange={(e) => setPayRef(e.target.value)} />
                  <Button type="submit" disabled={busyKey !== null || !paySupId}>Record Payment</Button>
                </form>
              </Card>
            )}
          </div>

          <Card>
            <h2 className="text-[16px] font-semibold">Supplier Outstanding Balances</h2>
            <div className="mt-3">
              <DataTableWrapper label="Supplier outstanding balances">
                <thead>
                  <tr>
                    <TableHeadCell>Supplier</TableHeadCell>
                    <TableHeadCell numeric>Invoiced</TableHeadCell>
                    <TableHeadCell numeric>Paid</TableHeadCell>
                    <TableHeadCell numeric>Outstanding</TableHeadCell>
                  </tr>
                </thead>
                <tbody>
                  {financials.outstandingBySupplier.map((row) => (
                    <tr key={row.supplierId}>
                      <TableCell>{row.supplierName}</TableCell>
                      <TableCell numeric>{formatInr(row.totalInvoicedPaise)}</TableCell>
                      <TableCell numeric>{formatInr(row.totalPaidPaise)}</TableCell>
                      <TableCell numeric>{formatInr(row.outstandingPaise)}</TableCell>
                    </tr>
                  ))}
                </tbody>
              </DataTableWrapper>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

export default function PurchasingPage() {
  return (
    <Suspense fallback={<LoadingSkeleton rows={6} />}>
      <PurchasingContent />
    </Suspense>
  );
}
