'use client';

import { FilterX, X } from 'lucide-react';
import React from 'react';
import { Button } from './button';

export interface ActiveFilterItem {
  key: string;
  label: string;
  value: string;
  onRemove: () => void;
}

interface ActiveFilterBarProps {
  items: ActiveFilterItem[];
  onResetAll: () => void;
  className?: string;
}

export function ActiveFilterBar({ items, onResetAll, className = '' }: ActiveFilterBarProps) {
  if (items.length === 0) return null;

  return (
    <div
      role="region"
      aria-label="Active filters"
      className={`flex flex-wrap items-center gap-2 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)] px-3 py-2 text-[12px] ${className}`}
    >
      <span className="font-medium text-[var(--color-muted-foreground)]">Active filters:</span>
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          onClick={item.onRemove}
          aria-label={`Remove ${item.label} filter: ${item.value}`}
          className="inline-flex min-h-[28px] items-center gap-1.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-foreground)] transition-colors hover:border-[var(--color-primary)] hover:text-[var(--color-primary)]"
        >
          <span className="text-[var(--color-muted-foreground)]">{item.label}:</span>
          <span>{item.value}</span>
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      ))}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onResetAll}
        className="ml-auto h-7 px-2 text-[12px]"
      >
        <FilterX className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Reset all</span>
      </Button>
    </div>
  );
}
