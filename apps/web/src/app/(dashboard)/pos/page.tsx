'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { computeGstLine, hasPermission, validatePosPaymentLine, type RoleCode } from '@sidomni/shared';
import { CreditCard, History, Lock, Minus, Plus, Printer, Search, ShoppingCart, Trash2, Unlock } from 'lucide-react';
import {
  extractCollectionArray,
  parsePosCustomersResponse,
  type CollectionLoadStatus,
  type PosCustomerOption,
} from '@/lib/pos-contracts';
import { formatInrFromPaise as formatInr } from '@/lib/presentation';
import { apiFetch } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { StatusIndicator } from '@/components/ui/badge';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { ProductCard } from '@/components/ui/product-card';

interface CartLine {
  variantId: string;
  masterSku: string;
  name: string;
  unitPricePaise: number;
  gstRateBps: number;
  availableToSell: number;
  quantity: number;
  discountPaise: number;
}

interface PaymentLine {
  paymentMethod: 'CASH' | 'UPI' | 'CARD_REF';
  amountInr: string;
  referenceNumber: string;
}

interface PosRegisterRecord {
  id: string;
  code: string;
  name: string;
}

interface PosSessionRecord {
  id: string;
  registerId: string;
  locationId: string;
  sessionNumber: string;
  status: string;
  openingFloatPaise: string;
  totalSalesPaise: string;
  totalCashPaise: string;
  totalUpiPaise: string;
  totalCardPaise: string;
  expectedCashPaise: string;
  countedCashPaise: string | null;
  cashVariancePaise: string | null;
  register?: { code: string; name: string } | null;
}

interface LocationOption {
  id: string;
  code: string;
  name: string;
}

type CustomerOption = PosCustomerOption;

interface PosCatalogVariant {
  id: string;
  masterSku: string;
  variantName: string;
  sellingPricePaise: string;
  availableToSell: number;
  product?: {
    name: string;
    gstRateBps: number;
    category?: { id: string; name: string } | null;
    images?: Array<{ id: string }>;
  } | null;
  barcodes?: Array<{ barcodeValue: string }>;
}

interface PosSaleRecord {
  id: string;
  orderNumber: string;
  totalPaise: string;
  items?: Array<{ id: string }>;
  invoices?: Array<{ invoiceNumber: string }>;
  customer?: { fullName: string } | null;
}

interface PosCheckoutResponse {
  order?: { orderNumber: string; totalPaise: string };
  invoice?: { invoiceNumber: string };
}

// Uses shared Indian currency formatter from @/lib/presentation

const ctrlCls =
  'min-h-[44px] sm:min-h-[38px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[14px]';

export default function PosPage() {
  const [role, setRole] = useState<RoleCode | null>(null);
  const [tab, setTab] = useState<'billing' | 'history' | 'registers'>('billing');
  const [registers, setRegisters] = useState<PosRegisterRecord[]>([]);
  const [sessions, setSessions] = useState<PosSessionRecord[]>([]);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [customersStatus, setCustomersStatus] = useState<CollectionLoadStatus>('loading');
  const [customersNotice, setCustomersNotice] = useState<string | null>(null);
  const [sales, setSales] = useState<PosSaleRecord[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [regLocId, setRegLocId] = useState('');
  const [regCode, setRegCode] = useState('');
  const [regName, setRegName] = useState('');
  const [openRegId, setOpenRegId] = useState('');
  const [openingFloatInr, setOpeningFloatInr] = useState('1000.00');
  const [countedCashInr, setCountedCashInr] = useState('0.00');

  const searchInputRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [inStockOnly, setInStockOnly] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [catalogResults, setCatalogResults] = useState<PosCatalogVariant[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customerId, setCustomerId] = useState('');
  const [gstType, setGstType] = useState<'INTRA_STATE' | 'INTER_STATE'>('INTRA_STATE');
  const [payments, setPayments] = useState<PaymentLine[]>([{ paymentMethod: 'CASH', amountInr: '0.00', referenceNumber: '' }]);
  const [checkoutKey, setCheckoutKey] = useState<string>(() => `pos-${crypto.randomUUID()}`);
  const [lastReceipt, setLastReceipt] = useState<PosCheckoutResponse | null>(null);
  const [posPrefs, setPosPrefs] = useState<{
    defaultLocationId: string | null;
    posAutoPrintReceipt: boolean;
    posAllowDiscount: boolean;
    receiptFooter: string | null;
  }>({
    defaultLocationId: null,
    posAutoPrintReceipt: false,
    posAllowDiscount: true,
    receiptFooter: null,
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setCustomersStatus('loading');
    setCustomersNotice(null);
    try {
      const [me, regRaw, sessRaw, locsRaw, custRes, saleRaw, settingsRes] = await Promise.all([
        apiFetch<{ role: RoleCode | null }>('/auth/me').catch(() => ({ role: null })),
        apiFetch<unknown>('/pos/registers'),
        apiFetch<unknown>('/pos/sessions'),
        apiFetch<unknown>('/locations'),
        apiFetch<unknown>('/orders/customers')
          .then((payload) => ({ ok: true as const, payload }))
          .catch((err: unknown) => ({
            ok: false as const,
            message: err instanceof Error ? err.message : 'Unable to load registered customers',
          })),
        apiFetch<unknown>('/pos/sales'),
        apiFetch<{
          settings?: {
            defaultLocationId?: string | null;
            posAutoPrintReceipt?: boolean;
            posAllowDiscount?: boolean;
            receiptFooter?: string | null;
          };
        }>('/settings').catch(() => ({ settings: undefined })),
      ]);
      const regList = (extractCollectionArray(regRaw) ?? []) as PosRegisterRecord[];
      const sessList = (extractCollectionArray(sessRaw) ?? []) as PosSessionRecord[];
      const locList = (extractCollectionArray(locsRaw) ?? []) as LocationOption[];
      const saleList = (extractCollectionArray(saleRaw) ?? []) as PosSaleRecord[];

      if (me.role) setRole(me.role);
      setRegisters(regList);
      setSessions(sessList);
      setLocations(locList);
      setSales(saleList);

      if (custRes.ok) {
        const parsedCusts = parsePosCustomersResponse(custRes.payload);
        setCustomers(parsedCusts.customers);
        setCustomersStatus(parsedCusts.status);
        setCustomersNotice(parsedCusts.error);
      } else {
        setCustomers([]);
        setCustomersStatus('failed');
        setCustomersNotice(`${custRes.message}. Walk-in billing remains available.`);
      }

      const openSess = sessList.find((s) => s.status === 'OPEN');
      if (openSess) {
        setActiveSessionId(openSess.id);
        setCountedCashInr((Number(openSess.expectedCashPaise) / 100).toFixed(2));
      } else {
        setActiveSessionId('');
      }
      if (!regLocId) {
        const prefLoc = settingsRes.settings?.defaultLocationId;
        if (prefLoc && locList.some((l) => l.id === prefLoc)) {
          setRegLocId(prefLoc);
        } else if (locList[0]?.id) {
          setRegLocId(locList[0].id);
        }
      }
      if (settingsRes.settings) {
        setPosPrefs({
          defaultLocationId: settingsRes.settings.defaultLocationId ?? null,
          posAutoPrintReceipt: Boolean(settingsRes.settings.posAutoPrintReceipt),
          posAllowDiscount: settingsRes.settings.posAllowDiscount ?? true,
          receiptFooter: settingsRes.settings.receiptFooter ?? null,
        });
      }
      if (!openRegId && regList[0]?.id) setOpenRegId(regList[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load POS');
    } finally {
      setLoading(false);
    }
  }, [regLocId, openRegId]);

  useEffect(() => {
    void load();
  }, [load]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId && s.status === 'OPEN') ?? null,
    [sessions, activeSessionId],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const addToCart = useCallback((v: PosCatalogVariant) => {
    setCart((prev) => {
      const existing = prev.find((l) => l.variantId === v.id);
      if (existing) {
        return prev.map((l) => (l.variantId === v.id ? { ...l, quantity: l.quantity + 1 } : l));
      }
      return [
        ...prev,
        {
          variantId: v.id,
          masterSku: v.masterSku,
          name: `${v.product?.name ?? ''} — ${v.variantName}`,
          unitPricePaise: Number(v.sellingPricePaise),
          gstRateBps: v.product?.gstRateBps ?? 0,
          availableToSell: v.availableToSell,
          quantity: 1,
          discountPaise: 0,
        },
      ];
    });
  }, []);

  const searchCatalog = useCallback(
    async (q: string) => {
      if (!activeSession) return;
      try {
        const res = await apiFetch<PosCatalogVariant[]>(
          `/pos/catalog-search?q=${encodeURIComponent(q)}&locationId=${encodeURIComponent(activeSession.locationId)}`,
        );
        setCatalogResults(res);
        if (q.trim() && res.length === 1 && res[0]) {
          const v = res[0];
          const exactBarcode = v.barcodes?.some((b) => b.barcodeValue === q.trim());
          const exactSku = v.masterSku.toLowerCase() === q.trim().toLowerCase();
          if (exactBarcode || exactSku) {
            addToCart(v);
            setSearchQuery('');
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Catalog search failed');
      }
    },
    [activeSession, addToCart],
  );

  useEffect(() => {
    if (activeSession) {
      void searchCatalog('');
    }
  }, [activeSession, searchCatalog]);

  const cartTotals = useMemo(() => {
    let subtotal = 0n;
    let discount = 0n;
    let tax = 0n;
    let total = 0n;
    for (const line of cart) {
      const gross = BigInt(line.quantity) * BigInt(line.unitPricePaise);
      const gst = computeGstLine({
        quantity: line.quantity,
        unitPricePaise: line.unitPricePaise,
        discountPaise: line.discountPaise,
        gstRateBps: line.gstRateBps,
        gstType,
      });
      subtotal += gross;
      discount += BigInt(line.discountPaise);
      tax += gst.totalTax;
      total += gst.lineTotal;
    }
    return {
      subtotal: Number(subtotal),
      discount: Number(discount),
      tax: Number(tax),
      total: Number(total),
    };
  }, [cart, gstType]);

  // Restore pending logical checkout key (non-sensitive ID only) across refreshes and verify outcome
  useEffect(() => {
    if (!activeSessionId || typeof window === 'undefined') return;
    const storageKey = `sidomni_pos_pending_${activeSessionId}`;
    const storedKey = window.sessionStorage.getItem(storageKey);
    if (!storedKey) return;
    setCheckoutKey(storedKey);
    void apiFetch<{ completed: boolean; order?: { orderNumber: string; totalPaise: string }; invoice?: { invoiceNumber: string } }>(
      `/pos/checkout-status?sessionId=${encodeURIComponent(activeSessionId)}&idempotencyKey=${encodeURIComponent(storedKey)}`,
    )
      .then((res) => {
        if (res.completed) {
          setLastReceipt(res);
          setCart([]);
          setPayments([{ paymentMethod: 'CASH', amountInr: '0.00', referenceNumber: '' }]);
          window.sessionStorage.removeItem(storageKey);
          const nextKey = `pos-${crypto.randomUUID()}`;
          setCheckoutKey(nextKey);
          setStatusMsg(`Recovered completed POS sale (${res.invoice?.invoiceNumber ?? res.order?.orderNumber ?? 'confirmed'}).`);
        }
      })
      .catch(() => {
        // Keep storedKey so user can safely retry
      });
  }, [activeSessionId]);

  useEffect(() => {
    setPayments((prev) => {
      if (prev.length === 1 && prev[0]) {
        const nextAmt = (cartTotals.total / 100).toFixed(2);
        if (prev[0].amountInr === nextAmt) return prev;
        return [{ ...prev[0], amountInr: nextAmt }];
      }
      return prev;
    });
  }, [cartTotals.total]);

  const runAction = async (key: string, fn: () => Promise<void>, successMsg: string) => {
    setBusyKey(key);
    setError(null);
    setStatusMsg(null);
    try {
      await fn();
      setStatusMsg(successMsg);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'POS action failed');
    } finally {
      setBusyKey(null);
    }
  };

  const canManagePos = role ? hasPermission(role, 'pos:manage') : false;

  if (loading && registers.length === 0) return <LoadingSkeleton rows={6} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Point of Sale (POS)</h1>
          <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
            Online-first retail billing, barcode/ISBN scanning, GST receipts, split payments, and daily register reconciliation.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant={tab === 'billing' ? 'primary' : 'outline'} size="sm" onClick={() => setTab('billing')}>
            <ShoppingCart className="h-4 w-4" aria-hidden="true" />
            <span>Billing</span>
          </Button>
          <Button variant={tab === 'history' ? 'primary' : 'outline'} size="sm" onClick={() => setTab('history')}>
            <History className="h-4 w-4" aria-hidden="true" />
            <span>Sales History</span>
          </Button>
          <Button variant={tab === 'registers' ? 'primary' : 'outline'} size="sm" onClick={() => setTab('registers')}>
            <CreditCard className="h-4 w-4" aria-hidden="true" />
            <span>Registers &amp; Close</span>
          </Button>
        </div>
      </div>

      {statusMsg && (
        <div role="status" className="rounded-[8px] border border-[var(--color-primary)] bg-[var(--color-surface)] px-4 py-3 text-[13px]">
          {statusMsg}
        </div>
      )}
      {error && <ErrorState message={error} onRetry={() => void load()} />}

      {!activeSession && tab === 'billing' && (
        <Card>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-2">
              <h2 className="text-[16px] font-semibold">Open a POS Register Session</h2>
              <p className="text-[13px] text-[var(--color-muted-foreground)]">
                Select an active register and enter the opening cash float to begin billing.
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <select className={ctrlCls} aria-label="POS Register" value={openRegId} onChange={(e) => setOpenRegId(e.target.value)}>
                  {registers.map((r) => (
                    <option key={r.id} value={r.id}>{r.code} — {r.name}</option>
                  ))}
                </select>
                <input
                  className={ctrlCls}
                  aria-label="Opening Cash Float INR"
                  type="number"
                  step="0.01"
                  min={0}
                  value={openingFloatInr}
                  onChange={(e) => setOpeningFloatInr(e.target.value)}
                  placeholder="Opening Float ₹"
                />
              </div>
            </div>
            <Button
              className="min-h-[44px]"
              disabled={!openRegId || busyKey !== null}
              onClick={() =>
                void runAction(
                  'open-sess',
                  async () => {
                    await apiFetch('/pos/sessions/open', {
                      method: 'POST',
                      body: JSON.stringify({
                        registerId: openRegId,
                        openingFloatPaise: Math.round(Number(openingFloatInr) * 100),
                      }),
                    });
                  },
                  'POS register session opened.',
                )
              }
            >
              <Unlock className="h-4 w-4" aria-hidden="true" />
              <span>Open Register</span>
            </Button>
          </div>
        </Card>
      )}

      {tab === 'billing' && activeSession && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-7">
            <Card>
              <div className="flex items-center justify-between gap-2 pb-3">
                <div className="text-[13px]">
                  Session <span className="font-mono font-semibold">{activeSession.sessionNumber}</span> · Register{' '}
                  <span className="font-mono">{activeSession.register?.code}</span>
                </div>
                <StatusIndicator tone="success" label="OPEN" />
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void searchCatalog(searchQuery);
                }}
                className="flex gap-2"
              >
                <input
                  ref={searchInputRef}
                  className={ctrlCls}
                  aria-label="Scan barcode, ISBN, SKU or search product"
                  placeholder="Scan barcode / ISBN or search SKU/product (F2)..."
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    void searchCatalog(e.target.value);
                  }}
                />
                <Button type="submit" className="min-h-[44px]">
                  <Search className="h-4 w-4" aria-hidden="true" />
                </Button>
              </form>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={!inStockOnly ? 'primary' : 'outline'}
                  onClick={() => setInStockOnly(false)}
                >
                  All Products ({catalogResults.length})
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={inStockOnly ? 'primary' : 'outline'}
                  onClick={() => setInStockOnly(true)}
                >
                  In Stock Only ({catalogResults.filter((v) => v.availableToSell > 0).length})
                </Button>
              </div>

              {(() => {
                const cats = Array.from(
                  new Set(
                    catalogResults
                      .map((v) => v.product?.category?.name)
                      .filter((c): c is string => Boolean(c)),
                  ),
                );
                if (cats.length === 0) return null;
                return (
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCategoryFilter('ALL')}
                      className={`rounded-full border px-2.5 py-1 text-[12px] font-medium cursor-pointer ${
                        categoryFilter === 'ALL'
                          ? 'border-[var(--color-primary)] bg-[var(--color-selected-bg)] text-[var(--color-primary)]'
                          : 'border-[var(--color-border)] text-[var(--color-muted-foreground)] hover:text-[var(--color-foreground)]'
                      }`}
                    >
                      All Categories
                    </button>
                    {cats.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setCategoryFilter(c)}
                        className={`rounded-full border px-2.5 py-1 text-[12px] font-medium cursor-pointer ${
                          categoryFilter === c
                            ? 'border-[var(--color-primary)] bg-[var(--color-selected-bg)] text-[var(--color-primary)]'
                            : 'border-[var(--color-border)] text-[var(--color-muted-foreground)] hover:text-[var(--color-foreground)]'
                        }`}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                );
              })()}

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {catalogResults
                  .filter((v) => (!inStockOnly || v.availableToSell > 0) && (categoryFilter === 'ALL' || v.product?.category?.name === categoryFilter))
                  .map((v) => {
                    const imgId = v.product?.images?.[0]?.id;
                    const displayName = v.variantName && v.variantName !== 'Default'
                      ? `${v.product?.name ?? ''} — ${v.variantName}`
                      : (v.product?.name ?? v.variantName);
                    return (
                      <ProductCard
                        key={v.id}
                        name={displayName}
                        sku={v.masterSku}
                        pricePaise={Number(v.sellingPricePaise)}
                        availableStock={v.availableToSell}
                        categoryName={v.product?.category?.name}
                        imageUrl={imgId ? `/api/v1/catalogue/images/${imgId}` : null}
                        onSelect={() => addToCart(v)}
                        actionLabel="Add"
                      />
                    );
                  })}
              </div>
            </Card>
          </div>

          <div className="space-y-4 lg:col-span-5 lg:sticky lg:top-20 lg:self-start">
            <Card>
              <h2 className="text-[16px] font-semibold">Current Bill ({cart.length} item(s))</h2>

              <div className="mt-3 grid grid-cols-1 gap-2">
                <select className={ctrlCls} aria-label="Customer" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                  <option value="">Walk-in Customer</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.fullName}
                      {c.phone ? ` (${c.phone})` : ''}
                    </option>
                  ))}
                </select>
                <select
                  className={ctrlCls}
                  aria-label="GST Type"
                  value={gstType}
                  onChange={(e) => setGstType(e.target.value as 'INTRA_STATE' | 'INTER_STATE')}
                >
                  <option value="INTRA_STATE">Intra-State (CGST + SGST)</option>
                  <option value="INTER_STATE">Inter-State (IGST)</option>
                </select>
              </div>
              {customersStatus === 'empty' && (
                <p className="mt-1.5 text-[12px] text-[var(--color-muted-foreground)]">
                  No registered customers found. Walk-in billing is active.
                </p>
              )}
              {(customersStatus === 'failed' || customersStatus === 'malformed') && customersNotice && (
                <p role="status" className="mt-1.5 text-[12px] text-[var(--color-warning)]">
                  {customersNotice}
                </p>
              )}

              <div className="mt-4 space-y-2">
                {cart.length === 0 ? (
                  <EmptyState title="Cart is empty" description="Scan a barcode or tap a product to add it to the bill." />
                ) : (
                  cart.map((line) => (
                    <div key={line.variantId} className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--color-border)] p-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium">{line.name}</div>
                        <div className="font-mono text-[11px] text-[var(--color-muted-foreground)]">
                          {formatInr(line.unitPricePaise)} · GST {(line.gstRateBps / 100).toFixed(1)}%
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="min-h-[44px] min-w-[44px]"
                          aria-label={`Decrease ${line.masterSku}`}
                          onClick={() =>
                            setCart((prev) =>
                              prev
                                .map((l) => (l.variantId === line.variantId ? { ...l, quantity: l.quantity - 1 } : l))
                                .filter((l) => l.quantity > 0),
                            )
                          }
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </Button>
                        <span className="w-8 text-center font-mono text-[13px] tabular-nums">{line.quantity}</span>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="min-h-[44px] min-w-[44px]"
                          aria-label={`Increase ${line.masterSku}`}
                          onClick={() =>
                            setCart((prev) =>
                              prev.map((l) => (l.variantId === line.variantId ? { ...l, quantity: l.quantity + 1 } : l)),
                            )
                          }
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="min-h-[44px] min-w-[44px]"
                          aria-label={`Remove ${line.masterSku}`}
                          onClick={() => setCart((prev) => prev.filter((l) => l.variantId !== line.variantId))}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="mt-4 space-y-1.5 border-t border-[var(--color-border)] pt-3 text-[13px]">
                <div className="flex justify-between">
                  <span className="text-[var(--color-muted-foreground)]">Taxable Subtotal</span>
                  <span className="font-mono tabular-nums">{formatInr(cartTotals.subtotal)}</span>
                </div>
                {gstType === 'INTRA_STATE' ? (
                  <>
                    <div className="flex justify-between">
                      <span className="text-[var(--color-muted-foreground)]">CGST</span>
                      <span className="font-mono tabular-nums">{formatInr(Math.floor(cartTotals.tax / 2))}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--color-muted-foreground)]">SGST</span>
                      <span className="font-mono tabular-nums">{formatInr(cartTotals.tax - Math.floor(cartTotals.tax / 2))}</span>
                    </div>
                  </>
                ) : (
                  <div className="flex justify-between">
                    <span className="text-[var(--color-muted-foreground)]">IGST</span>
                    <span className="font-mono tabular-nums">{formatInr(cartTotals.tax)}</span>
                  </div>
                )}
                <div className="flex justify-between border-t border-[var(--color-border)] pt-2 text-[16px] font-semibold">
                  <span>Grand Total</span>
                  <span className="font-mono tabular-nums">{formatInr(cartTotals.total)}</span>
                </div>
              </div>

              <div className="mt-4 space-y-2 border-t border-[var(--color-border)] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[13px] font-medium">Payments (Manual Recording)</span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={cartTotals.total <= 0}
                      onClick={() =>
                        setPayments([{ paymentMethod: 'CASH', amountInr: (cartTotals.total / 100).toFixed(2), referenceNumber: '' }])
                      }
                    >
                      Exact Cash
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={cartTotals.total <= 0}
                      onClick={() =>
                        setPayments([{ paymentMethod: 'UPI', amountInr: (cartTotals.total / 100).toFixed(2), referenceNumber: '' }])
                      }
                    >
                      Exact UPI
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setPayments((p) => [...p, { paymentMethod: 'UPI', amountInr: '0.00', referenceNumber: '' }])}
                    >
                      + Split
                    </Button>
                  </div>
                </div>
                <p className="text-[11px] text-[var(--color-muted-foreground)]">
                  Manual payment recording only (not gateway-verified). Confirm cash, UPI UTR, or card slip on your terminal before completing sale.
                </p>
                {payments.map((p, idx) => {
                  const amountPaise = Math.round(Number(p.amountInr || '0') * 100);
                  const lineError =
                    cartTotals.total > 0
                      ? validatePosPaymentLine({
                          paymentMethod: p.paymentMethod,
                          amountPaise: Number.isFinite(amountPaise) ? amountPaise : 0,
                          referenceNumber: p.referenceNumber,
                        })
                      : null;
                  return (
                    <div key={idx} className="space-y-1">
                      <div className="grid grid-cols-3 gap-2">
                        <select
                          className={ctrlCls}
                          aria-label={`Payment method ${String(idx + 1)}`}
                          value={p.paymentMethod}
                          onChange={(e) =>
                            setPayments((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, paymentMethod: e.target.value as 'CASH' | 'UPI' | 'CARD_REF' } : x)),
                            )
                          }
                        >
                          <option value="CASH">Cash</option>
                          <option value="UPI">UPI (Manual)</option>
                          <option value="CARD_REF">Card Ref (Manual)</option>
                        </select>
                        <input
                          className={ctrlCls}
                          aria-label={`Payment amount ${String(idx + 1)}`}
                          type="number"
                          step="0.01"
                          min="0.01"
                          value={p.amountInr}
                          onChange={(e) =>
                            setPayments((prev) => prev.map((x, i) => (i === idx ? { ...x, amountInr: e.target.value } : x)))
                          }
                        />
                        <input
                          className={ctrlCls}
                          aria-label={`Payment reference ${String(idx + 1)}`}
                          placeholder={p.paymentMethod === 'CASH' ? 'Optional note' : 'UTR / RRN (required)'}
                          value={p.referenceNumber}
                          onChange={(e) =>
                            setPayments((prev) => prev.map((x, i) => (i === idx ? { ...x, referenceNumber: e.target.value } : x)))
                          }
                        />
                      </div>
                      {lineError && (
                        <p role="alert" className="text-[11px] font-medium text-[var(--color-error)]">
                          {lineError}
                        </p>
                      )}
                    </div>
                  );
                })}
                {(() => {
                  const totalPaidPaise = payments.reduce((acc, p) => {
                    const paise = Math.round(Number(p.amountInr || '0') * 100);
                    return acc + (Number.isFinite(paise) ? paise : 0);
                  }, 0);
                  if (cartTotals.total > 0 && totalPaidPaise !== cartTotals.total) {
                    const diffPaise = cartTotals.total - totalPaidPaise;
                    return (
                      <p role="alert" className="text-[12px] font-medium text-[var(--color-error)]">
                        {diffPaise > 0
                          ? `Remaining balance due: ${formatInr(diffPaise)}`
                          : `Overpaid by ${formatInr(Math.abs(diffPaise))} — payment total must match Grand Total`}
                      </p>
                    );
                  }
                  return null;
                })()}
              </div>

              {(() => {
                const totalPaidPaise = payments.reduce((acc, p) => {
                  const paise = Math.round(Number(p.amountInr || '0') * 100);
                  return acc + (Number.isFinite(paise) ? paise : 0);
                }, 0);
                const paymentsValid =
                  cart.length > 0 &&
                  totalPaidPaise === cartTotals.total &&
                  payments.every(
                    (p) =>
                      validatePosPaymentLine({
                        paymentMethod: p.paymentMethod,
                        amountPaise: Math.round(Number(p.amountInr || '0') * 100),
                        referenceNumber: p.referenceNumber,
                      }) === null,
                  );

                return (
                  <Button
                    className="mt-4 min-h-[44px] w-full"
                    disabled={!paymentsValid || busyKey !== null}
                    onClick={() =>
                      void runAction(
                        'pos-checkout',
                        async () => {
                          const storageKey = `sidomni_pos_pending_${activeSession.id}`;
                          if (typeof window !== 'undefined') {
                            window.sessionStorage.setItem(storageKey, checkoutKey);
                          }
                          const res = await apiFetch<PosCheckoutResponse>('/pos/checkout', {
                            method: 'POST',
                            body: JSON.stringify({
                              sessionId: activeSession.id,
                              customerId: customerId || undefined,
                              gstType,
                              idempotencyKey: checkoutKey,
                              items: cart.map((c) => ({
                                variantId: c.variantId,
                                quantity: c.quantity,
                                discountPaise: c.discountPaise,
                              })),
                              payments: payments.map((p) => ({
                                paymentMethod: p.paymentMethod,
                                amountPaise: Math.round(Number(p.amountInr) * 100),
                                referenceNumber: p.referenceNumber.trim() || undefined,
                              })),
                            }),
                          });
                          if (typeof window !== 'undefined') {
                            window.sessionStorage.removeItem(storageKey);
                          }
                          setLastReceipt(res);
                          setCart([]);
                          setPayments([{ paymentMethod: 'CASH', amountInr: '0.00', referenceNumber: '' }]);
                          setCheckoutKey(`pos-${crypto.randomUUID()}`);
                        },
                        'Sale completed and GST receipt issued.',
                      )
                    }
                  >
                    Complete Sale &amp; Issue Receipt
                  </Button>
                );
              })()}
            </Card>

            {lastReceipt && (
              <Card className="print:border-0 print:shadow-none">
                <div className="flex items-center justify-between">
                  <h3 className="text-[15px] font-semibold">GST Receipt: {lastReceipt.invoice?.invoiceNumber}</h3>
                  <Button size="sm" variant="outline" className="print:hidden" onClick={() => window.print()}>
                    <Printer className="h-4 w-4" aria-hidden="true" />
                    <span>Print</span>
                  </Button>
                </div>
                <div className="mt-2 space-y-1 text-[12px] text-[var(--color-muted-foreground)]">
                  <div>
                    Order <span className="font-mono">{lastReceipt.order?.orderNumber}</span>
                  </div>
                  <div>
                    Total Paid <span className="font-mono font-semibold text-[var(--color-foreground)]">{formatInr(lastReceipt.order?.totalPaise ?? 0)}</span>
                  </div>
                  {posPrefs.receiptFooter && (
                    <div className="border-t border-[var(--color-border)] pt-1.5 text-[11px]">
                      {posPrefs.receiptFooter}
                    </div>
                  )}
                  {posPrefs.posAutoPrintReceipt && (
                    <div className="text-[11px] text-[var(--color-primary)]">
                      Auto-print receipt preference is enabled — click Print to send to thermal/A4 printer.
                    </div>
                  )}
                </div>
              </Card>
            )}
          </div>
        </div>
      )}

      {tab === 'history' && (
        <Card>
          <h2 className="text-[16px] font-semibold">POS Sales History ({sales.length})</h2>
          <div className="mt-3">
            {sales.length === 0 ? (
              <EmptyState title="No POS sales yet" description="Completed local shop POS sales will appear here." />
            ) : (
              <DataTableWrapper label="POS sales history">
                <thead>
                  <tr>
                    <TableHeadCell>Order #</TableHeadCell>
                    <TableHeadCell>Invoice #</TableHeadCell>
                    <TableHeadCell>Customer</TableHeadCell>
                    <TableHeadCell numeric>Items</TableHeadCell>
                    <TableHeadCell numeric>Total</TableHeadCell>
                  </tr>
                </thead>
                <tbody>
                  {sales.map((s) => (
                    <tr key={s.id}>
                      <TableCell mono>{s.orderNumber}</TableCell>
                      <TableCell mono>{s.invoices?.[0]?.invoiceNumber ?? '—'}</TableCell>
                      <TableCell>{s.customer?.fullName ?? 'Walk-in'}</TableCell>
                      <TableCell numeric>{s.items?.length ?? 0}</TableCell>
                      <TableCell numeric>{formatInr(s.totalPaise)}</TableCell>
                    </tr>
                  ))}
                </tbody>
              </DataTableWrapper>
            )}
          </div>
        </Card>
      )}

      {tab === 'registers' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {activeSession && (
            <Card>
              <h2 className="text-[16px] font-semibold">Daily Register Reconciliation &amp; Close</h2>
              <div className="mt-3 space-y-2 text-[13px]">
                <div className="flex justify-between"><span>Session</span><span className="font-mono">{activeSession.sessionNumber}</span></div>
                <div className="flex justify-between"><span>Opening Float</span><span className="font-mono tabular-nums">{formatInr(activeSession.openingFloatPaise)}</span></div>
                <div className="flex justify-between"><span>Cash Sales</span><span className="font-mono tabular-nums">{formatInr(activeSession.totalCashPaise)}</span></div>
                <div className="flex justify-between"><span>UPI Sales</span><span className="font-mono tabular-nums">{formatInr(activeSession.totalUpiPaise)}</span></div>
                <div className="flex justify-between"><span>Card Ref Sales</span><span className="font-mono tabular-nums">{formatInr(activeSession.totalCardPaise)}</span></div>
                <div className="flex justify-between font-semibold"><span>Expected Cash in Drawer</span><span className="font-mono tabular-nums">{formatInr(activeSession.expectedCashPaise)}</span></div>
              </div>
              <div className="mt-4 flex gap-2">
                <input
                  className={ctrlCls}
                  aria-label="Counted Cash INR"
                  type="number"
                  step="0.01"
                  min={0}
                  value={countedCashInr}
                  onChange={(e) => setCountedCashInr(e.target.value)}
                />
                <Button
                  variant="destructive"
                  disabled={busyKey !== null}
                  onClick={() =>
                    void runAction(
                      'close-sess',
                      async () => {
                        await apiFetch(`/pos/sessions/${activeSession.id}/close`, {
                          method: 'POST',
                          body: JSON.stringify({ countedCashPaise: Math.round(Number(countedCashInr) * 100) }),
                        });
                      },
                      'POS register session closed and reconciled.',
                    )
                  }
                >
                  <Lock className="h-4 w-4" aria-hidden="true" />
                  <span>Close Register</span>
                </Button>
              </div>
            </Card>
          )}

          {canManagePos && (
            <Card>
              <h2 className="text-[16px] font-semibold">Create POS Register</h2>
              <form
                className="mt-4 space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runAction(
                    'create-reg',
                    async () => {
                      await apiFetch('/pos/registers', {
                        method: 'POST',
                        body: JSON.stringify({ locationId: regLocId, code: regCode, name: regName }),
                      });
                      setRegCode('');
                      setRegName('');
                    },
                    'POS register created.',
                  );
                }}
              >
                <select className={ctrlCls} aria-label="Store Location" value={regLocId} onChange={(e) => setRegLocId(e.target.value)}>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>{l.code} — {l.name}</option>
                  ))}
                </select>
                <input className={ctrlCls} aria-label="Register Code" placeholder="Register Code (e.g. POS-01)" value={regCode} onChange={(e) => setRegCode(e.target.value)} required />
                <input className={ctrlCls} aria-label="Register Name" placeholder="Register Name (e.g. Main Counter)" value={regName} onChange={(e) => setRegName(e.target.value)} required />
                <Button type="submit" disabled={busyKey !== null || !regLocId}>Create Register</Button>
              </form>
            </Card>
          )}

          <Card className="lg:col-span-2">
            <h2 className="text-[16px] font-semibold">Recent Register Sessions</h2>
            <div className="mt-3">
              <DataTableWrapper label="POS register sessions">
                <thead>
                  <tr>
                    <TableHeadCell>Session #</TableHeadCell>
                    <TableHeadCell>Register</TableHeadCell>
                    <TableHeadCell>Status</TableHeadCell>
                    <TableHeadCell numeric>Total Sales</TableHeadCell>
                    <TableHeadCell numeric>Expected Cash</TableHeadCell>
                    <TableHeadCell numeric>Counted Cash</TableHeadCell>
                    <TableHeadCell numeric>Variance</TableHeadCell>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((s) => (
                    <tr key={s.id}>
                      <TableCell mono>{s.sessionNumber}</TableCell>
                      <TableCell>{s.register?.name ?? s.registerId}</TableCell>
                      <TableCell><StatusIndicator tone={s.status === 'OPEN' ? 'success' : 'neutral'} label={s.status} /></TableCell>
                      <TableCell numeric>{formatInr(s.totalSalesPaise)}</TableCell>
                      <TableCell numeric>{formatInr(s.expectedCashPaise)}</TableCell>
                      <TableCell numeric>{s.countedCashPaise !== null ? formatInr(s.countedCashPaise) : '—'}</TableCell>
                      <TableCell numeric>{s.cashVariancePaise !== null ? formatInr(s.cashVariancePaise) : '—'}</TableCell>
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
