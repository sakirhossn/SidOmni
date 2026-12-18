'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3 } from 'lucide-react';
import { apiFetch, formatInrFromPaise } from '@/lib/api-client';
import { Card } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';

interface AnalyticsResponse {
  summary: {
    totalSalesPaise: string;
    totalSalesExTaxPaise?: string;
    netSalesPaise: string;
    issuedCogsPaise?: string;
    restockedCogsPaise?: string;
    historicalCogsPaise: string;
    grossProfitPaise: string;
    marketplaceFeesPaise: string;
    contributionMarginPaise: string;
    estimatedNetProfitNote: string;
    returnRatePct: number;
    rtoRatePct: number;
    pendingSettlementsPaise: string;
    estimatedUnsettledOrderReceivablesPaise?: string;
    inventoryValuationPaise: string;
    stockAgeingMethod?: string;
  };
  channelBreakdown: Array<{ channelCode: string; orderCount: number; salesPaise: string }>;
  fastMovingSkus: Array<{ sku: string; name: string; qtySold: number; revenuePaise: string }>;
  stockAgeing: { days0to30: number; days31to60: number; days61to90: number; days90Plus: number };
  supplierPerformance: Array<{ supplierName: string; poCount: number; receivedCount: number; totalSpendPaise: string }>;
}

function formatInr(paise: string | number | bigint): string {
  return formatInrFromPaise(Number(paise));
}

export default function AnalyticsPage() {
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [channelCode, setChannelCode] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);
      if (channelCode) qs.set('channelCode', channelCode);
      const q = qs.toString();
      const res = await apiFetch<AnalyticsResponse>(`/finance/analytics${q ? `?${q}` : ''}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load analytics');
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, channelCode]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !data) return <LoadingSkeleton rows={6} />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Business Analytics</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Historical COGS profitability, contribution margin, return &amp; RTO rates, inventory valuation, stock ageing, and channel velocity.
        </p>
      </div>

      {error && <ErrorState message={error} onRetry={() => void load()} />}

      <div className="grid grid-cols-1 gap-2 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 sm:grid-cols-3">
        <input type="date" aria-label="Analytics From Date" className="min-h-[44px] sm:min-h-[38px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-[14px]" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
        <input type="date" aria-label="Analytics To Date" className="min-h-[44px] sm:min-h-[38px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-[14px]" value={toDate} onChange={(e) => setToDate(e.target.value)} />
        <select aria-label="Analytics Channel" className="min-h-[44px] sm:min-h-[38px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-[14px]" value={channelCode} onChange={(e) => setChannelCode(e.target.value)}>
          <option value="">All Channels</option>
          <option value="AMAZON">Amazon</option>
          <option value="FLIPKART">Flipkart</option>
          <option value="MEESHO">Meesho</option>
          <option value="LOCAL_SHOP">Local Shop (POS)</option>
          <option value="DIRECT">Direct</option>
        </select>
      </div>

      {data && (
        <>
          <div role="note" className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)] px-4 py-2.5 text-[12px] text-[var(--color-muted-foreground)]">
            {data.summary.estimatedNetProfitNote}
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Card>
              <div className="text-[12px] text-[var(--color-muted-foreground)]">Net Sales</div>
              <div className="mt-1 font-mono text-[22px] font-semibold tabular-nums">{formatInr(data.summary.netSalesPaise)}</div>
            </Card>
            <Card>
              <div className="text-[12px] text-[var(--color-muted-foreground)]">Historical COGS</div>
              <div className="mt-1 font-mono text-[22px] font-semibold tabular-nums">{formatInr(data.summary.historicalCogsPaise)}</div>
            </Card>
            <Card>
              <div className="text-[12px] text-[var(--color-muted-foreground)]">Gross Profit</div>
              <div className="mt-1 font-mono text-[22px] font-semibold tabular-nums">{formatInr(data.summary.grossProfitPaise)}</div>
            </Card>
            <Card>
              <div className="text-[12px] text-[var(--color-muted-foreground)]">Contribution Margin (Est.)</div>
              <div className="mt-1 font-mono text-[22px] font-semibold tabular-nums">{formatInr(data.summary.contributionMarginPaise)}</div>
            </Card>
            <Card>
              <div className="text-[12px] text-[var(--color-muted-foreground)]">Inventory Valuation</div>
              <div className="mt-1 font-mono text-[22px] font-semibold tabular-nums">{formatInr(data.summary.inventoryValuationPaise)}</div>
            </Card>
            <Card>
              <div className="text-[12px] text-[var(--color-muted-foreground)]">Confirmed Pending Settlements</div>
              <div className="mt-1 font-mono text-[22px] font-semibold tabular-nums">{formatInr(data.summary.pendingSettlementsPaise)}</div>
              <div className="mt-0.5 text-[11px] text-[var(--color-muted-foreground)]">
                Est. unsettled receivables: {formatInr(data.summary.estimatedUnsettledOrderReceivablesPaise ?? '0')}
              </div>
            </Card>
            <Card>
              <div className="text-[12px] text-[var(--color-muted-foreground)]">Return Rate</div>
              <div className="mt-1 font-mono text-[22px] font-semibold tabular-nums">{data.summary.returnRatePct}%</div>
            </Card>
            <Card>
              <div className="text-[12px] text-[var(--color-muted-foreground)]">RTO Rate</div>
              <div className="mt-1 font-mono text-[22px] font-semibold tabular-nums">{data.summary.rtoRatePct}%</div>
            </Card>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card>
              <div className="flex items-center gap-2 pb-3">
                <BarChart3 className="h-4 w-4 text-[var(--color-primary)]" aria-hidden="true" />
                <h2 className="text-[16px] font-semibold">Sales by Channel</h2>
              </div>
              {data.channelBreakdown.length === 0 ? (
                <EmptyState title="No sales data" description="Channel breakdown appears once orders are created." />
              ) : (
                <div className="space-y-3" role="list" aria-label="Channel sales breakdown">
                  {data.channelBreakdown.map((ch) => {
                    const max = Math.max(1, ...data.channelBreakdown.map((x) => Number(x.salesPaise)));
                    const pct = Math.round((Number(ch.salesPaise) * 100) / max);
                    return (
                      <div key={ch.channelCode} role="listitem" className="space-y-1">
                        <div className="flex justify-between text-[13px]">
                          <span className="font-medium">{ch.channelCode} ({ch.orderCount} orders)</span>
                          <span className="font-mono tabular-nums">{formatInr(ch.salesPaise)}</span>
                        </div>
                        <div className="h-2.5 w-full rounded-[6px] bg-[var(--color-surface-secondary)]">
                          <div className="h-2.5 rounded-[6px] bg-[var(--color-primary)]" style={{ width: `${String(pct)}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>

            <Card>
              <h2 className="text-[16px] font-semibold">Stock Ageing (Physical Units)</h2>
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-[8px] border border-[var(--color-border)] p-3"><div className="text-[12px] text-[var(--color-muted-foreground)]">0–30 Days</div><div className="font-mono text-[20px] font-semibold tabular-nums">{data.stockAgeing.days0to30}</div></div>
                <div className="rounded-[8px] border border-[var(--color-border)] p-3"><div className="text-[12px] text-[var(--color-muted-foreground)]">31–60 Days</div><div className="font-mono text-[20px] font-semibold tabular-nums">{data.stockAgeing.days31to60}</div></div>
                <div className="rounded-[8px] border border-[var(--color-border)] p-3"><div className="text-[12px] text-[var(--color-muted-foreground)]">61–90 Days</div><div className="font-mono text-[20px] font-semibold tabular-nums">{data.stockAgeing.days61to90}</div></div>
                <div className="rounded-[8px] border border-[var(--color-border)] p-3"><div className="text-[12px] text-[var(--color-muted-foreground)]">90+ Days</div><div className="font-mono text-[20px] font-semibold tabular-nums">{data.stockAgeing.days90Plus}</div></div>
              </div>
            </Card>
          </div>

          <Card>
            <h2 className="text-[16px] font-semibold">Fast-Moving SKUs</h2>
            <div className="mt-3">
              {data.fastMovingSkus.length === 0 ? (
                <EmptyState
                  title="No fast-moving SKUs yet"
                  description="Sales across orders and POS will populate top SKUs here."
                />
              ) : (
                <DataTableWrapper label="Fast moving SKUs">
                  <thead>
                    <tr>
                      <TableHeadCell>SKU</TableHeadCell>
                      <TableHeadCell>Product</TableHeadCell>
                      <TableHeadCell numeric>Qty Sold</TableHeadCell>
                      <TableHeadCell numeric>Revenue</TableHeadCell>
                    </tr>
                  </thead>
                  <tbody>
                    {data.fastMovingSkus.map((s) => (
                      <tr key={s.sku}>
                        <TableCell mono>{s.sku}</TableCell>
                        <TableCell>{s.name}</TableCell>
                        <TableCell numeric>{s.qtySold}</TableCell>
                        <TableCell numeric>{formatInr(s.revenuePaise)}</TableCell>
                      </tr>
                    ))}
                  </tbody>
                </DataTableWrapper>
              )}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
