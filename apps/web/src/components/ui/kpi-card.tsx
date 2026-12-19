import { ArrowDownRight, ArrowUpRight, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import React from 'react';
import { Sparkline } from './charts';

export interface KpiCardProps {
  label: string;
  value: string;
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  delta?: {
    text: string;
    direction: 'up' | 'down' | 'flat';
    positiveIsGood?: boolean;
  };
  subtext?: string;
  sparkline?: number[];
  href?: string;
  actionLabel?: string;
  tone?: 'default' | 'warning' | 'success' | 'info';
}

export function KpiCard({
  label,
  value,
  icon: Icon,
  delta,
  subtext,
  sparkline,
  href,
  actionLabel = 'View details',
  tone = 'default',
}: KpiCardProps) {
  const iconTone =
    tone === 'warning'
      ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning)]'
      : tone === 'success'
        ? 'bg-[var(--color-success-bg)] text-[var(--color-success)]'
        : tone === 'info'
          ? 'bg-[var(--color-info-bg)] text-[var(--color-info)]'
          : 'bg-[var(--color-selected-bg)] text-[var(--color-primary)]';

  const isGood =
    delta && (delta.positiveIsGood === false ? delta.direction === 'down' : delta.direction === 'up');
  const isBad =
    delta && (delta.positiveIsGood === false ? delta.direction === 'up' : delta.direction === 'down');

  const content = (
    <div className="flex h-full flex-col justify-between rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 shadow-[var(--shadow-card)] transition-colors duration-150 hover:border-[var(--color-primary)]/40">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] ${iconTone}`}>
            <Icon className="h-4 w-4" aria-hidden={true} />
          </span>
          <span className="text-[13px] font-medium leading-snug text-[var(--color-muted-foreground)]">
            {label}
          </span>
        </div>
        {sparkline && sparkline.length >= 2 && <Sparkline values={sparkline} label={`${label} trend`} />}
      </div>

      <div className="mt-3">
        <div className="text-[24px] font-semibold leading-[1.2] tracking-[-0.02em] tabular-nums text-[var(--color-foreground)]">
          {value}
        </div>
      </div>

      <div className="mt-2.5 flex items-center justify-between gap-2 text-[12px]">
        {delta ? (
          <span
            className={`inline-flex items-center gap-1 font-medium ${
              isGood
                ? 'text-[var(--color-success)]'
                : isBad
                  ? 'text-[var(--color-error)]'
                  : 'text-[var(--color-muted-foreground)]'
            }`}
          >
            {delta.direction === 'up' && <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />}
            {delta.direction === 'down' && <ArrowDownRight className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>{delta.text}</span>
          </span>
        ) : (
          <span className="leading-snug text-[var(--color-muted-foreground)]">{subtext ?? ''}</span>
        )}
        {href && (
          <span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-[var(--color-primary)]">
            <span className="sr-only">{actionLabel}</span>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
        )}
      </div>
    </div>
  );

  if (href) {
    return (
      <Link
        href={href}
        className="block h-full rounded-[12px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring)]"
      >
        {content}
      </Link>
    );
  }

  return content;
}
