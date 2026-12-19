'use client';

import React from 'react';

export interface TabOption {
  id: string;
  label: string;
  count?: number;
}

export function Tabs({
  tabs,
  activeId,
  onChange,
  ariaLabel = 'Section tabs',
}: {
  tabs: TabOption[];
  activeId: string;
  onChange: (id: string) => void;
  ariaLabel?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="flex flex-wrap items-center gap-1 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)] p-1"
    >
      {tabs.map((tab) => {
        const selected = tab.id === activeId;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(tab.id)}
            className={`inline-flex min-h-[36px] items-center gap-2 rounded-[7px] px-3 py-1.5 text-[13px] font-medium transition-colors duration-150 cursor-pointer ${
              selected
                ? 'bg-[var(--color-surface)] text-[var(--color-foreground)] shadow-sm'
                : 'text-[var(--color-muted-foreground)] hover:text-[var(--color-foreground)]'
            }`}
          >
            <span>{tab.label}</span>
            {tab.count !== undefined && (
              <span
                className={`rounded-[5px] px-1.5 py-0.5 text-[11px] tabular-nums ${
                  selected
                    ? 'bg-[var(--color-selected-bg)] text-[var(--color-primary)]'
                    : 'bg-[var(--color-surface)] text-[var(--color-muted-foreground)]'
                }`}
              >
                {tab.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
