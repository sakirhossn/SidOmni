'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { hasPermission, type RoleCode } from '@sidomni/shared';
import { Barcode, Boxes, ClipboardCheck, PackageCheck, ScanLine, ShieldAlert } from 'lucide-react';
import { ActiveFilterBar, type ActiveFilterItem } from '@/components/ui/active-filter-bar';
import { apiFetch } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { StatusIndicator } from '@/components/ui/badge';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { buildFilterSearchParams, sanitizeUuidParam } from '@/lib/url-filters';

type WmsTab = 'scanner' | 'picking' | 'grn' | 'cycle' | 'damaged';

interface LocationOpt {
  id: string;
  code: string;
  name: string;
  locationType: string;
}

interface DashboardData {
  openPickLists: number;
  pickingQueueOrders: number;
  qcPendingGrns: number;
  openCycleCounts: number;
  damagedSkuCount: number;
  damagedUnits: number;
  recentMovements: Array<{
    id: string;
    movementType: string;
    quantityDelta: number;
    reservedDelta?: number;
    damagedDelta?: number;
    inTransitDelta?: number;
    reason: string;
    createdAt: string;
    variant: { masterSku: string; variantName: string; product: { name: string } };
    location: { code: string; name: string };
  }>;
}

interface ScanResult {
  code: string;
  disambiguationRequired: boolean;
  variants: Array<{
    id: string;
    masterSku: string;
    variantName: string;
    sellingPricePaise: string;
    product: { name: string; hsnCode?: string | null; gstRateBps: number };
    barcodes: Array<{ barcodeValue: string; barcodeType: string }>;
    balances: Array<{
      id: string;
      physicalQty: number;
      reservedQty: number;
      damagedQty: number;
      location: { code: string; name: string };
      bin?: { code: string } | null;
    }>;
  }>;
}

interface QueueOrder {
  id: string;
  orderNumber: string;
  status: string;
  items: Array<{ id: string }>;
}

interface PickListRecord {
  id: string;
  pickListNumber: string;
  status: string;
  items: Array<{
    id: string;
    variantId: string;
    requiredQty: number;
    pickedQty: number;
    packedQty: number;
    variant?: { masterSku: string } | null;
  }>;
}

interface GrnRecord {
  id: string;
  grnNumber: string;
  status: string;
  purchaseOrder?: { poNumber: string; supplier?: { name: string } | null } | null;
  items: Array<{
    id: string;
    variantId: string;
    receivedQty: number;
    acceptedQty: number;
    damagedQty: number;
    rejectedQty: number;
  }>;
}

interface CycleCountRecord {
  id: string;
  countNumber: string;
  status: string;
  lines: Array<{
    id: string;
    variantId: string;
    expectedQty: number;
    countedQty: number | null;
    varianceQty: number;
    discrepancyReason: string | null;
    variant?: { masterSku: string } | null;
  }>;
}

interface DamagedBalanceRecord {
  id: string;
  variantId: string;
  locationId: string;
  binId: string | null;
  damagedQty: number;
  variant: { masterSku: string };
  location: { code: string };
}

const ctrlCls =
  'min-h-[44px] sm:min-h-[38px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[14px]';

const VALID_WMS_TABS = new Set<WmsTab>(['scanner', 'picking', 'grn', 'cycle', 'damaged']);

function WmsContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const rawTab = searchParams.get('tab') as WmsTab | null;
  const tab: WmsTab = rawTab && VALID_WMS_TABS.has(rawTab) ? rawTab : 'scanner';
  const urlLocationId = useMemo(() => sanitizeUuidParam(searchParams.get('locationId')), [searchParams]);

  const [role, setRole] = useState<RoleCode | null>(null);
  const [locations, setLocations] = useState<LocationOpt[]>([]);
  const [locationId, setLocationId] = useState<string>(urlLocationId);

  useEffect(() => {
    setLocationId(urlLocationId);
  }, [urlLocationId]);

  const updateWmsParams = useCallback(
    (patch: Record<string, string | undefined | null>) => {
      const next = buildFilterSearchParams(new URLSearchParams(searchParams.toString()), patch);
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [queueOrders, setQueueOrders] = useState<QueueOrder[]>([]);
  const [pickLists, setPickLists] = useState<PickListRecord[]>([]);
  const [grns, setGrns] = useState<GrnRecord[]>([]);
  const [cycleCounts, setCycleCounts] = useState<CycleCountRecord[]>([]);
  const [damaged, setDamaged] = useState<DamagedBalanceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [scanCode, setScanCode] = useState('');
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);

  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [pickScanCode, setPickScanCode] = useState<Record<string, string>>({});

  const [countInputs, setCountInputs] = useState<Record<string, { qty: string; reason: string }>>({});
  const [qcInputs, setQcInputs] = useState<Record<string, { accepted: string; damaged: string; rejected: string }>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = locationId ? `?locationId=${encodeURIComponent(locationId)}` : '';
      const [me, locs, dash, queue, pls, grnList, ccList, dmgList] = await Promise.all([
        apiFetch<{ role: RoleCode | null }>('/auth/me').catch(() => ({ role: null })),
        apiFetch<{ data: LocationOpt[] }>('/locations'),
        apiFetch<DashboardData>(`/wms/dashboard${qs}`),
        apiFetch<QueueOrder[]>(`/wms/picking-queue${qs}`),
        apiFetch<PickListRecord[]>(`/wms/pick-lists${qs}`),
        apiFetch<GrnRecord[]>('/purchasing/grns').catch(() => [] as GrnRecord[]),
        apiFetch<CycleCountRecord[]>(`/wms/cycle-counts${qs}`),
        apiFetch<DamagedBalanceRecord[]>(`/wms/damaged-stock${qs}`),
      ]);
      if (me.role) setRole(me.role);
      setLocations(locs.data);
      if (!locationId && locs.data[0]?.id) setLocationId(locs.data[0].id);
      setDashboard(dash);
      setQueueOrders(queue);
      setPickLists(pls);
      setGrns(grnList);
      setCycleCounts(ccList);
      setDamaged(dmgList);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load WMS workspace');
    } finally {
      setLoading(false);
    }
  }, [locationId]);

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
      setError(err instanceof Error ? err.message : 'Operation failed');
    } finally {
      setBusyKey(null);
    }
  };

  const handleScanLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scanCode.trim()) return;
    setBusyKey('scan-lookup');
    setError(null);
    try {
      const qs = new URLSearchParams({ code: scanCode.trim() });
      if (locationId) qs.set('locationId', locationId);
      const res = await apiFetch<ScanResult>(`/wms/scan?${qs.toString()}`);
      setScanResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Scan lookup failed');
    } finally {
      setBusyKey(null);
    }
  };

  const canAdjust = role ? hasPermission(role, 'inventory:adjust') : false;

  if (loading && !dashboard) return <LoadingSkeleton rows={6} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Warehouse Management (WMS)</h1>
          <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
            Barcode &amp; ISBN scanning, picking &amp; packing, GRN quality inspection, cycle counting, and damaged stock control.
          </p>
        </div>
        <div className="w-full sm:w-64">
          <select
            aria-label="Filter by warehouse location"
            className={ctrlCls}
            value={locationId}
            onChange={(e) => {
              setLocationId(e.target.value);
              updateWmsParams({ locationId: e.target.value });
            }}
          >
            <option value="">All Authorized Locations</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.code} — {l.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {urlLocationId && (() => {
        const loc = locations.find((l) => l.id === urlLocationId);
        const items: ActiveFilterItem[] = [
          {
            key: 'locationId',
            label: 'Location',
            value: loc ? `${loc.code} — ${loc.name}` : urlLocationId.slice(0, 8),
            onRemove: () => {
              setLocationId('');
              updateWmsParams({ locationId: '' });
            },
          },
        ];
        return (
          <ActiveFilterBar
            items={items}
            onResetAll={() => {
              setLocationId('');
              updateWmsParams({ locationId: '' });
            }}
          />
        );
      })()}

      {statusMsg && (
        <div role="status" className="rounded-[8px] border border-[var(--color-primary)] bg-[var(--color-surface)] px-4 py-3 text-[13px]">
          {statusMsg}
        </div>
      )}
      {error && <ErrorState message={error} onRetry={() => void load()} />}

      {dashboard && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <Card>
            <div className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Picking Queue</div>
            <div className="mt-1 text-[28px] font-semibold tabular-nums">{dashboard.pickingQueueOrders}</div>
          </Card>
          <Card>
            <div className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Open Pick Lists</div>
            <div className="mt-1 text-[28px] font-semibold tabular-nums">{dashboard.openPickLists}</div>
          </Card>
          <Card>
            <div className="text-[12px] font-medium text-[var(--color-muted-foreground)]">QC Pending GRNs</div>
            <div className="mt-1 text-[28px] font-semibold tabular-nums">{dashboard.qcPendingGrns}</div>
          </Card>
          <Card>
            <div className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Open Cycle Counts</div>
            <div className="mt-1 text-[28px] font-semibold tabular-nums">{dashboard.openCycleCounts}</div>
          </Card>
          <Card>
            <div className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Damaged Units</div>
            <div className="mt-1 text-[28px] font-semibold tabular-nums text-[var(--color-warning)]">{dashboard.damagedUnits}</div>
          </Card>
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-b border-[var(--color-border)] pb-3" role="tablist" aria-label="WMS sections">
        {(
          [
            ['scanner', 'Barcode & ISBN Scanner', Barcode],
            ['picking', 'Picking & Packing', PackageCheck],
            ['grn', 'GRN & Quality Inspection', ClipboardCheck],
            ['cycle', 'Cycle Counting', Boxes],
            ['damaged', 'Damaged & Movements', ShieldAlert],
          ] as const
        ).map(([key, label, Icon]) => (
          <Button
            key={key}
            type="button"
            variant={tab === key ? 'primary' : 'outline'}
            size="sm"
            onClick={() => updateWmsParams({ tab: key })}
            role="tab"
            aria-selected={tab === key}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
            <span>{label}</span>
          </Button>
        ))}
      </div>

      {tab === 'scanner' && (
        <Card>
          <h2 className="text-[16px] font-semibold">Product Barcode, ISBN &amp; SKU Scanner</h2>
          <p className="mt-1 text-[13px] text-[var(--color-muted-foreground)]">
            Scan EAN-13, UPC-A, Code 128, ISBN-10/13, or enter Master SKU to inspect stock balances across bins.
          </p>
          <form onSubmit={(e) => void handleScanLookup(e)} className="mt-4 flex flex-col gap-3 sm:flex-row">
            <input
              aria-label="Scan barcode, ISBN, or SKU"
              className={ctrlCls}
              placeholder="Scan barcode / ISBN / SKU and press Enter..."
              value={scanCode}
              onChange={(e) => setScanCode(e.target.value)}
              autoFocus
            />
            <Button type="submit" disabled={busyKey === 'scan-lookup'}>
              <ScanLine className="h-4 w-4" aria-hidden="true" />
              <span>Lookup</span>
            </Button>
          </form>

          {scanResult && (
            <div className="mt-4 space-y-3">
              {scanResult.disambiguationRequired && (
                <div role="alert" className="rounded-[8px] border border-[var(--color-warning)] px-3 py-2 text-[13px]">
                  Shared barcode matched {scanResult.variants.length} variants. Select the exact SKU below.
                </div>
              )}
              {scanResult.variants.length === 0 ? (
                <EmptyState title="No match found" description={`No product variant or barcode matched "${scanResult.code}".`} />
              ) : (
                scanResult.variants.map((v) => (
                  <div key={v.id} className="rounded-[8px] border border-[var(--color-border)] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-mono text-[13px] font-semibold">{v.masterSku}</span>
                        <span className="ml-2 text-[14px] font-medium">{v.product.name} — {v.variantName}</span>
                      </div>
                      <span className="font-mono text-[13px] tabular-nums">
                        ₹{(Number(v.sellingPricePaise) / 100).toFixed(2)}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2 text-[12px] text-[var(--color-muted-foreground)]">
                      {v.barcodes.map((b, idx) => (
                        <span key={idx} className="rounded-[6px] bg-[var(--color-surface-secondary)] px-2 py-0.5 font-mono">
                          {b.barcodeType}: {b.barcodeValue}
                        </span>
                      ))}
                    </div>
                    {v.balances.length > 0 && (
                      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                        {v.balances.map((b) => (
                          <div key={b.id} className="rounded-[6px] border border-[var(--color-border)] px-3 py-2 text-[12px]">
                            <div className="font-semibold">{b.location.code} {b.bin ? `(${b.bin.code})` : ''}</div>
                            <div className="tabular-nums">
                              Physical: {b.physicalQty} · Reserved: {b.reservedQty} · Damaged: {b.damagedQty}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </Card>
      )}

      {tab === 'picking' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[16px] font-semibold">Order Picking Queue ({queueOrders.length})</h2>
              <Button
                size="sm"
                disabled={selectedOrderIds.length === 0 || !locationId || busyKey !== null}
                onClick={() =>
                  void runAction(
                    'create-pl',
                    async () => {
                      await apiFetch('/wms/pick-lists', {
                        method: 'POST',
                        body: JSON.stringify({ locationId, orderIds: selectedOrderIds }),
                      });
                      setSelectedOrderIds([]);
                    },
                    'Pick list generated.',
                  )
                }
              >
                Generate Pick List ({selectedOrderIds.length})
              </Button>
            </div>
            {!locationId && (
              <p className="mt-2 text-[12px] text-[var(--color-warning)]">
                Select a specific warehouse location above to generate a pick list.
              </p>
            )}
            <div className="mt-3 space-y-2">
              {queueOrders.length === 0 ? (
                <EmptyState title="Queue empty" description="No allocated orders awaiting picking." />
              ) : (
                queueOrders.map((o) => {
                  const checked = selectedOrderIds.includes(o.id);
                  return (
                    <label
                      key={o.id}
                      className="flex cursor-pointer items-center justify-between rounded-[8px] border border-[var(--color-border)] p-3"
                    >
                      <div className="flex items-center gap-3">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setSelectedOrderIds((prev) =>
                              e.target.checked ? [...prev, o.id] : prev.filter((id) => id !== o.id),
                            )
                          }
                        />
                        <div>
                          <div className="font-mono text-[13px] font-semibold">{o.orderNumber}</div>
                          <div className="text-[12px] text-[var(--color-muted-foreground)]">
                            {o.items.length} reserved line(s)
                          </div>
                        </div>
                      </div>
                      <StatusIndicator tone="info" label={o.status} />
                    </label>
                  );
                })
              )}
            </div>
          </Card>

          <Card>
            <h2 className="text-[16px] font-semibold">Active Pick Lists &amp; Packing ({pickLists.length})</h2>
            <div className="mt-3 space-y-4">
              {pickLists.length === 0 ? (
                <EmptyState title="No pick lists" description="Generate a pick list from the picking queue." />
              ) : (
                pickLists.map((pl) => (
                  <div key={pl.id} className="rounded-[8px] border border-[var(--color-border)] p-3 space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="font-mono text-[13px] font-semibold">{pl.pickListNumber}</span>
                        <span className="ml-2 text-[12px] text-[var(--color-muted-foreground)]">
                          {pl.items.length} item(s)
                        </span>
                      </div>
                      <StatusIndicator
                        tone={pl.status === 'PACKED' ? 'success' : pl.status === 'PICKED' ? 'info' : 'warning'}
                        label={pl.status}
                      />
                    </div>
                    <div className="space-y-1 text-[12px]">
                      {pl.items.map((it) => (
                        <div key={it.id} className="flex items-center justify-between">
                          <span className="font-mono">{it.variant?.masterSku ?? it.variantId}</span>
                          <span className="tabular-nums">
                            Picked {it.pickedQty}/{it.requiredQty} · Packed {it.packedQty}
                          </span>
                        </div>
                      ))}
                    </div>
                    {(pl.status === 'OPEN' || pl.status === 'IN_PROGRESS') && (
                      <div className="flex gap-2">
                        <input
                          aria-label={`Scan item for ${pl.pickListNumber}`}
                          className={ctrlCls}
                          placeholder="Scan SKU / Barcode..."
                          value={pickScanCode[pl.id] ?? ''}
                          onChange={(e) => setPickScanCode((p) => ({ ...p, [pl.id]: e.target.value }))}
                        />
                        <Button
                          size="sm"
                          disabled={busyKey !== null || !(pickScanCode[pl.id] ?? '').trim()}
                          onClick={() =>
                            void runAction(
                              `scan-${pl.id}`,
                              async () => {
                                await apiFetch(`/wms/pick-lists/${pl.id}/scan`, {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    code: (pickScanCode[pl.id] ?? '').trim(),
                                    quantity: 1,
                                    idempotencyKey: `pl-scan-${pl.id}-${crypto.randomUUID()}`,
                                  }),
                                });
                                setPickScanCode((p) => ({ ...p, [pl.id]: '' }));
                              },
                              'Item scan recorded.',
                            )
                          }
                        >
                          Scan
                        </Button>
                      </div>
                    )}
                    {pl.status === 'PICKED' && (
                      <Button
                        size="sm"
                        disabled={busyKey !== null}
                        onClick={() =>
                          void runAction(
                            `pack-${pl.id}`,
                            async () => {
                              await apiFetch(`/wms/pick-lists/${pl.id}/pack`, { method: 'POST', body: JSON.stringify({}) });
                            },
                            'Pick list marked PACKED.',
                          )
                        }
                      >
                        Complete Packing
                      </Button>
                    )}
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      )}

      {tab === 'grn' && (
        <Card>
          <h2 className="text-[16px] font-semibold">Goods Receipt Notes &amp; Quality Inspection ({grns.length})</h2>
          <div className="mt-4 space-y-4">
            {grns.length === 0 ? (
              <EmptyState title="No GRNs" description="Create a GRN from an approved Purchase Order in Purchasing." />
            ) : (
              grns.map((g) => (
                <div key={g.id} className="rounded-[8px] border border-[var(--color-border)] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-mono text-[14px] font-semibold">{g.grnNumber}</span>
                      {g.purchaseOrder && (
                        <span className="ml-2 text-[12px] text-[var(--color-muted-foreground)]">
                          PO: {g.purchaseOrder.poNumber} ({g.purchaseOrder.supplier?.name})
                        </span>
                      )}
                    </div>
                    <StatusIndicator tone={g.status === 'COMPLETED' ? 'success' : 'warning'} label={g.status} />
                  </div>
                  <div className="space-y-2">
                    {g.items.map((it) => {
                      const vals = qcInputs[it.id] ?? {
                        accepted: String(it.receivedQty),
                        damaged: '0',
                        rejected: '0',
                      };
                      return (
                        <div key={it.id} className="flex flex-col gap-2 rounded-[6px] border border-[var(--color-border)] p-3 sm:flex-row sm:items-center sm:justify-between">
                          <div className="text-[13px]">
                            <span className="font-mono">{it.variantId.slice(0, 8)}</span> · Received: <strong className="tabular-nums">{it.receivedQty}</strong>
                            {g.status === 'COMPLETED' && (
                              <span className="ml-2 text-[12px] text-[var(--color-muted-foreground)]">
                                (Accepted: {it.acceptedQty}, Damaged: {it.damagedQty}, Rejected: {it.rejectedQty})
                              </span>
                            )}
                          </div>
                          {g.status === 'QC_PENDING' && (
                            <div className="flex items-center gap-2">
                              <input
                                aria-label="Accepted qty"
                                className="min-h-[38px] w-20 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-[14px]"
                                type="number"
                                min={0}
                                value={vals.accepted}
                                onChange={(e) => setQcInputs((p) => ({ ...p, [it.id]: { ...vals, accepted: e.target.value } }))}
                              />
                              <input
                                aria-label="Damaged qty"
                                className="min-h-[38px] w-20 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-[14px]"
                                type="number"
                                min={0}
                                value={vals.damaged}
                                onChange={(e) => setQcInputs((p) => ({ ...p, [it.id]: { ...vals, damaged: e.target.value } }))}
                              />
                              <input
                                aria-label="Rejected qty"
                                className="min-h-[38px] w-20 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-[14px]"
                                type="number"
                                min={0}
                                value={vals.rejected}
                                onChange={(e) => setQcInputs((p) => ({ ...p, [it.id]: { ...vals, rejected: e.target.value } }))}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {g.status === 'QC_PENDING' && (
                    <Button
                      size="sm"
                      disabled={busyKey !== null}
                      onClick={() =>
                        void runAction(
                          `qc-${g.id}`,
                          async () => {
                            await apiFetch(`/purchasing/grns/${g.id}/qc`, {
                              method: 'POST',
                              body: JSON.stringify({
                                items: g.items.map((it) => {
                                  const vals = qcInputs[it.id] ?? {
                                    accepted: String(it.receivedQty),
                                    damaged: '0',
                                    rejected: '0',
                                  };
                                  return {
                                    grnItemId: it.id,
                                    acceptedQty: Number(vals.accepted || 0),
                                    damagedQty: Number(vals.damaged || 0),
                                    rejectedQty: Number(vals.rejected || 0),
                                  };
                                }),
                              }),
                            });
                          },
                          'GRN quality inspection completed and stock updated.',
                        )
                      }
                    >
                      Complete Quality Inspection
                    </Button>
                  )}
                </div>
              ))
            )}
          </div>
        </Card>
      )}

      {tab === 'cycle' && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[16px] font-semibold">Cycle Counting &amp; Discrepancy Management</h2>
            <Button
              size="sm"
              disabled={!locationId || busyKey !== null}
              onClick={() =>
                void runAction(
                  'create-cc',
                  async () => {
                    await apiFetch('/wms/cycle-counts', {
                      method: 'POST',
                      body: JSON.stringify({ locationId }),
                    });
                  },
                  'Cycle count session created.',
                )
              }
            >
              Start Cycle Count
            </Button>
          </div>
          <div className="mt-4 space-y-4">
            {cycleCounts.length === 0 ? (
              <EmptyState title="No cycle counts" description="Select a location and start a physical stock verification session." />
            ) : (
              cycleCounts.map((cc) => (
                <div key={cc.id} className="rounded-[8px] border border-[var(--color-border)] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[14px] font-semibold">{cc.countNumber}</span>
                    <StatusIndicator tone={cc.status === 'APPROVED' ? 'success' : 'info'} label={cc.status} />
                  </div>
                  <DataTableWrapper label={`Cycle count ${cc.countNumber}`}>
                    <thead>
                      <tr>
                        <TableHeadCell>SKU</TableHeadCell>
                        <TableHeadCell numeric>Expected</TableHeadCell>
                        <TableHeadCell numeric>Counted</TableHeadCell>
                        <TableHeadCell numeric>Variance</TableHeadCell>
                        <TableHeadCell>Reason</TableHeadCell>
                      </tr>
                    </thead>
                    <tbody>
                      {cc.lines.map((l) => {
                        const inp = countInputs[l.id] ?? {
                          qty: l.countedQty !== null ? String(l.countedQty) : String(l.expectedQty),
                          reason: l.discrepancyReason ?? '',
                        };
                        return (
                          <tr key={l.id}>
                            <TableCell mono>{l.variant?.masterSku ?? l.variantId}</TableCell>
                            <TableCell numeric>{l.expectedQty}</TableCell>
                            <TableCell numeric>
                              {cc.status === 'APPROVED' ? (
                                l.countedQty
                              ) : (
                                <input
                                  aria-label={`Counted qty for ${l.variant?.masterSku ?? l.id}`}
                                  className="min-h-[38px] w-24 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-right text-[14px]"
                                  type="number"
                                  min={0}
                                  value={inp.qty}
                                  onChange={(e) => setCountInputs((p) => ({ ...p, [l.id]: { ...inp, qty: e.target.value } }))}
                                />
                              )}
                            </TableCell>
                            <TableCell numeric>{l.varianceQty}</TableCell>
                            <TableCell>
                              {cc.status === 'APPROVED' ? (
                                l.discrepancyReason ?? '—'
                              ) : (
                                <input
                                  aria-label="Discrepancy reason"
                                  className="min-h-[38px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-[14px]"
                                  placeholder="Reason if variance..."
                                  value={inp.reason}
                                  onChange={(e) => setCountInputs((p) => ({ ...p, [l.id]: { ...inp, reason: e.target.value } }))}
                                />
                              )}
                            </TableCell>
                          </tr>
                        );
                      })}
                    </tbody>
                  </DataTableWrapper>
                  {cc.status !== 'APPROVED' && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busyKey !== null}
                        onClick={() =>
                          void runAction(
                            `rec-cc-${cc.id}`,
                            async () => {
                              await apiFetch(`/wms/cycle-counts/${cc.id}/record`, {
                                method: 'POST',
                                body: JSON.stringify({
                                  submitForApproval: true,
                                  counts: cc.lines.map((l) => {
                                    const inp = countInputs[l.id] ?? { qty: String(l.expectedQty), reason: '' };
                                    return {
                                      lineId: l.id,
                                      countedQty: Number(inp.qty || 0),
                                      discrepancyReason: inp.reason || undefined,
                                    };
                                  }),
                                }),
                              });
                            },
                            'Cycle count recorded and submitted for approval.',
                          )
                        }
                      >
                        Save &amp; Submit
                      </Button>
                      {canAdjust && (
                        <Button
                          size="sm"
                          disabled={busyKey !== null}
                          onClick={() =>
                            void runAction(
                              `app-cc-${cc.id}`,
                              async () => {
                                await apiFetch(`/wms/cycle-counts/${cc.id}/approve`, { method: 'POST', body: JSON.stringify({}) });
                              },
                              'Cycle count approved and inventory adjusted.',
                            )
                          }
                        >
                          Approve &amp; Reconcile Stock
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </Card>
      )}

      {tab === 'damaged' && (
        <div className="space-y-6">
          <Card>
            <h2 className="text-[16px] font-semibold">Damaged Stock Management ({damaged.length})</h2>
            <div className="mt-3">
              {damaged.length === 0 ? (
                <EmptyState title="No damaged stock" description="All inventory at authorized locations is currently undamaged." />
              ) : (
                <DataTableWrapper label="Damaged stock balances">
                  <thead>
                    <tr>
                      <TableHeadCell>SKU</TableHeadCell>
                      <TableHeadCell>Location</TableHeadCell>
                      <TableHeadCell numeric>Damaged Qty</TableHeadCell>
                      <TableHeadCell>Actions</TableHeadCell>
                    </tr>
                  </thead>
                  <tbody>
                    {damaged.map((b) => (
                      <tr key={b.id}>
                        <TableCell mono>{b.variant.masterSku}</TableCell>
                        <TableCell>{b.location.code}</TableCell>
                        <TableCell numeric>{b.damagedQty}</TableCell>
                        <TableCell>
                          {canAdjust && (
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={busyKey !== null}
                              onClick={() =>
                                void runAction(
                                  `rec-dmg-${b.id}`,
                                  async () => {
                                    await apiFetch('/wms/damaged-stock/mutate', {
                                      method: 'POST',
                                      body: JSON.stringify({
                                        variantId: b.variantId,
                                        locationId: b.locationId,
                                        binId: b.binId,
                                        action: 'DAMAGE_RECOVER',
                                        quantity: 1,
                                        reason: 'WMS damaged stock recovery',
                                        idempotencyKey: `dmg-rec-${b.id}-${crypto.randomUUID()}`,
                                      }),
                                    });
                                  },
                                  '1 unit recovered from damaged stock.',
                                )
                              }
                            >
                              Recover 1 Unit
                            </Button>
                          )}
                        </TableCell>
                      </tr>
                    ))}
                  </tbody>
                </DataTableWrapper>
              )}
            </div>
          </Card>

          {dashboard && (
            <Card>
              <h2 className="text-[16px] font-semibold">Recent Warehouse Movement History</h2>
              <div className="mt-3">
                <DataTableWrapper label="Recent warehouse movements">
                  <thead>
                    <tr>
                      <TableHeadCell>Type</TableHeadCell>
                      <TableHeadCell>SKU</TableHeadCell>
                      <TableHeadCell>Location</TableHeadCell>
                      <TableHeadCell numeric>Qty</TableHeadCell>
                      <TableHeadCell>Reason</TableHeadCell>
                    </tr>
                  </thead>
                  <tbody>
                    {dashboard.recentMovements.map((m) => {
                      const delta =
                        m.movementType === 'RESERVE' || m.movementType === 'RELEASE'
                          ? (m.reservedDelta ?? 0)
                          : m.movementType === 'DAMAGE_MARK' || m.movementType === 'DAMAGE_RECOVER'
                            ? (m.damagedDelta ?? m.quantityDelta)
                            : m.quantityDelta;
                      const prefix = delta > 0 ? '+' : '';
                      const scopeTag =
                        m.movementType === 'RESERVE' || m.movementType === 'RELEASE'
                          ? ' (res)'
                          : m.movementType === 'DAMAGE_MARK' || m.movementType === 'DAMAGE_RECOVER'
                            ? ' (dmg)'
                            : '';
                      return (
                        <tr key={m.id}>
                          <TableCell mono>{m.movementType}</TableCell>
                          <TableCell mono>{m.variant.masterSku}</TableCell>
                          <TableCell>{m.location.code}</TableCell>
                          <TableCell numeric>
                            {prefix}
                            {delta}
                            {scopeTag}
                          </TableCell>
                          <TableCell>{m.reason}</TableCell>
                        </tr>
                      );
                    })}
                  </tbody>
                </DataTableWrapper>
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

export default function WmsPage() {
  return (
    <Suspense fallback={<LoadingSkeleton rows={6} />}>
      <WmsContent />
    </Suspense>
  );
}
