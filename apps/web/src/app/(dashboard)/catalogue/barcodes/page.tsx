'use client';

import { Printer, Search } from 'lucide-react';
import React, { useState } from 'react';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InputField } from '@/components/ui/input';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { apiFetch, getApiUrl } from '@/lib/api-client';

interface BarcodeMatch {
  barcodeId: string;
  barcodeValue: string;
  barcodeType: string;
  isInternal: boolean;
  allowShared: boolean;
  variantId: string;
  masterSku: string;
  variantName: string;
  productName: string;
}

export default function BarcodeLabelsPage() {
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<BarcodeMatch[]>([]);
  const [isAmbiguous, setIsAmbiguous] = useState(false);
  const [labelWidthMm, setLabelWidthMm] = useState('50');
  const [labelHeightMm, setLabelHeightMm] = useState('25');
  const [copies, setCopies] = useState('4');
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSearched(true);
    try {
      const res = await apiFetch<{ matches: BarcodeMatch[]; isAmbiguous: boolean }>(
        `/catalogue/barcodes/search?q=${encodeURIComponent(query.trim())}`,
      );
      setMatches(res.matches);
      setIsAmbiguous(res.isAmbiguous);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Barcode search failed');
    }
  };

  const firstMatch = matches[0];
  const copyCount = Math.min(24, Math.max(1, Number(copies) || 1));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">
            Barcode Search & Printable Labels
          </h1>
          <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
            Search internal Code 128 and manufacturer EAN-13/UPC-A barcodes with configurable label dimensions.
          </p>
        </div>
        {firstMatch && (
          <Button onClick={() => window.print()}>
            <Printer className="h-4 w-4" aria-hidden="true" />
            <span>Print Labels</span>
          </Button>
        )}
      </div>

      {error && <ErrorState message={error} />}

      <Card>
        <search>
          <form onSubmit={handleSearch} className="grid grid-cols-1 gap-3 sm:grid-cols-4 sm:items-end">
            <div className="sm:col-span-2">
              <InputField
                label="Barcode Value"
                value={query}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Scan or enter SID-... / EAN-13 / UPC-A"
              />
            </div>
            <InputField
              label="Label Width (mm)"
              inputMode="numeric"
              value={labelWidthMm}
              onChange={(e) => setLabelWidthMm(e.target.value)}
            />
            <InputField
              label="Label Height (mm)"
              inputMode="numeric"
              value={labelHeightMm}
              onChange={(e) => setLabelHeightMm(e.target.value)}
            />
            <InputField
              label="Label Copies"
              inputMode="numeric"
              value={copies}
              onChange={(e) => setCopies(e.target.value)}
            />
            <Button type="submit">
              <Search className="h-4 w-4" aria-hidden="true" />
              <span>Lookup Barcode</span>
            </Button>
          </form>
        </search>
      </Card>

      {isAmbiguous && (
        <div role="alert" className="rounded-[8px] border border-[var(--color-warning)] bg-[var(--color-warning-bg)] px-4 py-3 text-[13px] text-[var(--color-warning)]">
          Ambiguous shared barcode detected: {matches.length} variants share this external barcode. Verify SKU before printing or picking.
        </div>
      )}

      {searched && matches.length === 0 ? (
        <EmptyState title="No matching barcode" description="Check the barcode value or generate an internal Code 128 barcode on a product variant." />
      ) : matches.length > 0 ? (
        <div className="space-y-4">
          {matches.map((m) => (
            <Card key={m.barcodeId}>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-[16px] font-semibold">{m.productName} — {m.variantName}</h2>
                  <p className="font-mono text-[12px] text-[var(--color-muted-foreground)]">
                    SKU: {m.masterSku} · Barcode: {m.barcodeValue}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusIndicator
                    tone={m.isInternal ? 'info' : 'neutral'}
                    label={m.isInternal ? 'Internal Code 128 (Non-GS1)' : m.barcodeType}
                  />
                  {m.allowShared && <StatusIndicator tone="warning" label="Shared Barcode" />}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {Array.from({ length: copyCount }).map((_, idx) => (
                  <div
                    key={idx}
                    style={{
                      width: `${String(Math.min(120, Math.max(30, Number(labelWidthMm) || 50)))}mm`,
                      minHeight: `${String(Math.min(80, Math.max(15, Number(labelHeightMm) || 25)))}mm`,
                    }}
                    className="flex flex-col items-center justify-center rounded-[6px] border border-dashed border-[var(--color-border)] bg-white p-2 text-black"
                  >
                    <p className="truncate text-[10px] font-semibold">{m.productName}</p>
                    <p className="font-mono text-[9px]">{m.masterSku}</p>
                    <img
                      src={`${getApiUrl()}/api/v1/catalogue/barcodes/${m.barcodeId}/svg?heightMm=${String(Math.max(10, Math.round(Number(labelHeightMm || 25) * 0.6)))}`}
                      alt={`Barcode ${m.barcodeValue}`}
                      className="mt-1 max-h-14 w-auto"
                    />
                  </div>
                ))}
              </div>
            </Card>
          ))}
        </div>
      ) : null}
    </div>
  );
}
