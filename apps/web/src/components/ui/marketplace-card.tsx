'use client';

import { Globe, ShoppingBag, Store, FileSpreadsheet } from 'lucide-react';
import React from 'react';
import { StatusIndicator, type StatusTone } from './badge';

export function PlatformBadge({ platform }: { platform: string }) {
  const normalized = platform.toUpperCase();
  const label =
    normalized === 'AMAZON'
      ? 'Amazon'
      : normalized === 'FLIPKART'
        ? 'Flipkart'
        : normalized === 'MEESHO'
          ? 'Meesho'
          : normalized === 'SHOPIFY'
            ? 'Shopify'
            : normalized === 'WOOCOMMERCE'
              ? 'WooCommerce'
              : normalized === 'CUSTOM_WEB'
                ? 'Custom Web'
                : normalized === 'LOCAL_SHOP' || normalized === 'POS'
                  ? 'POS Store'
                  : platform;

  const Icon =
    normalized === 'MEESHO'
      ? FileSpreadsheet
      : normalized === 'LOCAL_SHOP' || normalized === 'POS'
        ? Store
        : normalized === 'AMAZON' || normalized === 'FLIPKART'
          ? ShoppingBag
          : Globe;

  return (
    <span className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)] px-2 py-0.5 text-[12px] font-medium text-[var(--color-foreground)]">
      <Icon className="h-3.5 w-3.5 text-[var(--color-primary)]" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function MarketplaceAccountCard({
  platform,
  accountName,
  integrationMode,
  statusLabel,
  statusTone,
  lastSyncText,
  capabilities,
  requirements,
  errorText,
  actions,
}: {
  platform: string;
  accountName: string;
  integrationMode: string;
  statusLabel: string;
  statusTone: StatusTone;
  lastSyncText: string;
  capabilities: Array<{ label: string; supported: boolean }>;
  requirements?: string[];
  errorText?: string | null;
  actions: React.ReactNode;
}) {
  return (
    <article className="flex flex-col justify-between rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-[var(--shadow-card)]">
      <div>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <PlatformBadge platform={platform} />
              <span className="rounded-[5px] bg-[var(--color-surface-secondary)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-muted-foreground)]">
                {integrationMode}
              </span>
            </div>
            <h3 className="text-[16px] font-semibold text-[var(--color-foreground)]">{accountName}</h3>
          </div>
          <StatusIndicator tone={statusTone} label={statusLabel} />
        </div>

        <p className="mt-2 text-[12px] text-[var(--color-muted-foreground)]">
          Last sync: <span className="font-medium text-[var(--color-foreground)]">{lastSyncText}</span>
        </p>

        <div className="mt-3 flex flex-wrap gap-1.5">
          {capabilities.map((cap) => (
            <span
              key={cap.label}
              className={`rounded-[5px] px-2 py-0.5 text-[11px] font-medium ${
                cap.supported
                  ? 'bg-[var(--color-selected-bg)] text-[var(--color-primary)]'
                  : 'bg-[var(--color-surface-secondary)] text-[var(--color-muted-foreground)] line-through opacity-75'
              }`}
            >
              {cap.label}
            </span>
          ))}
        </div>

        {requirements && requirements.length > 0 && (
          <div className="mt-3 rounded-[8px] border border-[var(--color-warning)]/30 bg-[var(--color-warning-bg)] p-2.5 text-[12px] text-[var(--color-warning)]">
            <p className="font-semibold">Configuration required:</p>
            <ul className="mt-1 list-disc pl-4 space-y-0.5">
              {requirements.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </div>
        )}

        {errorText && (
          <div className="mt-3 rounded-[8px] border border-[var(--color-error)]/30 bg-[var(--color-error-bg)] p-2.5 text-[12px] text-[var(--color-error-text)]">
            {errorText}
          </div>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--color-border)] pt-3">
        {actions}
      </div>
    </article>
  );
}
