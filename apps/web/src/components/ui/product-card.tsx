'use client';

import { Package, Plus } from 'lucide-react';
import React, { useState } from 'react';
import { StatusIndicator } from './badge';
import { formatInrFromPaise } from '@/lib/presentation';

export function ProductCard({
  name,
  sku,
  pricePaise,
  availableStock,
  imageUrl,
  categoryName,
  onSelect,
  actionLabel = 'Add',
  disabled = false,
  footer,
}: {
  name: string;
  sku: string;
  pricePaise: number;
  availableStock?: number;
  imageUrl?: string | null;
  categoryName?: string | null;
  onSelect?: () => void;
  actionLabel?: string;
  disabled?: boolean;
  footer?: React.ReactNode;
}) {
  const outOfStock = availableStock !== undefined && availableStock <= 0;
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <article className="group flex flex-col justify-between overflow-hidden rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[var(--shadow-card)] transition-colors duration-150 hover:border-[var(--color-primary)]/50">
      <div>
        <div className="relative aspect-[4/3] w-full overflow-hidden border-b border-[var(--color-border)] bg-[var(--color-surface-secondary)]">
          {imageUrl && !imgFailed ? (
            <img
              src={imageUrl}
              alt={name}
              onError={() => setImgFailed(true)}
              className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-[var(--color-muted-foreground)]">
              <Package className="h-8 w-8 opacity-50" aria-hidden="true" />
            </div>
          )}
          {availableStock !== undefined && (
            <div className="absolute right-2 top-2">
              <StatusIndicator
                tone={outOfStock ? 'error' : availableStock <= 5 ? 'warning' : 'success'}
                label={outOfStock ? 'Out of stock' : `${String(availableStock)} in stock`}
              />
            </div>
          )}
        </div>

        <div className="p-3.5">
          {categoryName && (
            <p className="truncate text-[11px] font-medium uppercase tracking-wide text-[var(--color-muted-foreground)]">
              {categoryName}
            </p>
          )}
          <h3 className="mt-0.5 line-clamp-2 text-[14px] font-semibold leading-[1.35] text-[var(--color-foreground)]">
            {name}
          </h3>
          <p className="mt-1 truncate font-mono text-[12px] text-[var(--color-muted-foreground)]">
            {sku}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-[var(--color-border)] px-3.5 py-2.5">
        <span className="text-[15px] font-semibold tabular-nums text-[var(--color-foreground)]">
          {formatInrFromPaise(pricePaise)}
        </span>
        {footer ??
          (onSelect && (
            <button
              type="button"
              disabled={disabled || outOfStock}
              onClick={onSelect}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-[8px] bg-[var(--color-primary)] px-3 py-1 text-[12px] font-medium text-[var(--color-primary-foreground)] transition-colors hover:bg-[var(--color-primary-hover)] disabled:pointer-events-none disabled:opacity-45 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{actionLabel}</span>
            </button>
          ))}
      </div>
    </article>
  );
}
