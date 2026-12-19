'use client';

import Link from 'next/link';
import React, { useId, useState } from 'react';

export interface TrendPoint {
  label: string;
  primary: number;
  secondary?: number;
}

export function Sparkline({
  values,
  height = 28,
  width = 88,
  color = 'var(--color-primary)',
  label = 'Trend sparkline',
}: {
  values: number[];
  height?: number;
  width?: number;
  color?: string;
  label?: string;
}) {
  const gradId = useId();
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pad = 2;

  const pts = values.map((v, i) => {
    const x = pad + (i / (values.length - 1)) * (width - pad * 2);
    const y = height - pad - ((v - min) / span) * (height - pad * 2);
    return { x, y };
  });

  const firstPt = pts[0];
  const lastPt = pts[pts.length - 1];
  const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPath =
    firstPt && lastPt
      ? `${linePath} L${lastPt.x.toFixed(1)},${String(height)} L${firstPt.x.toFixed(1)},${String(height)} Z`
      : linePath;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      role="img"
      aria-label={label}
      className="shrink-0 overflow-visible"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.22" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path d={linePath} fill="none" stroke={color} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function AreaTrendChart({
  data,
  primaryLabel,
  secondaryLabel,
  formatPrimary = (n) => String(n),
  formatSecondary = (n) => String(n),
  height = 240,
  ariaLabel = 'Revenue and orders trend chart',
}: {
  data: TrendPoint[];
  primaryLabel: string;
  secondaryLabel?: string;
  formatPrimary?: (val: number) => string;
  formatSecondary?: (val: number) => string;
  height?: number;
  ariaLabel?: string;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const gradId = useId();

  if (data.length === 0) {
    return (
      <div className="flex h-[200px] items-center justify-center rounded-[8px] border border-dashed border-[var(--color-border)] text-[13px] text-[var(--color-muted-foreground)]">
        No historical trend data available for the selected range.
      </div>
    );
  }

  const width = 640;
  const padL = 52;
  const padR = secondaryLabel ? 46 : 16;
  const padT = 16;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxP = Math.max(1, ...data.map((d) => d.primary));
  const maxS = secondaryLabel ? Math.max(1, ...data.map((d) => d.secondary ?? 0)) : 1;

  const getX = (i: number) =>
    data.length === 1 ? padL + plotW / 2 : padL + (i / (data.length - 1)) * plotW;
  const getYp = (v: number) => padT + plotH - (v / maxP) * plotH;
  const getYs = (v: number) => padT + plotH - (v / maxS) * plotH;

  const primaryLine = data
    .map((d, i) => `${i === 0 ? 'M' : 'L'}${getX(i).toFixed(1)},${getYp(d.primary).toFixed(1)}`)
    .join(' ');
  const primaryArea = `${primaryLine} L${getX(data.length - 1).toFixed(1)},${String(padT + plotH)} L${getX(0).toFixed(1)},${String(padT + plotH)} Z`;

  const secondaryLine =
    secondaryLabel && data.some((d) => d.secondary !== undefined)
      ? data
          .map((d, i) => `${i === 0 ? 'M' : 'L'}${getX(i).toFixed(1)},${getYs(d.secondary ?? 0).toFixed(1)}`)
          .join(' ')
      : null;

  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const labelStep = Math.max(1, Math.ceil(data.length / 7));
  const activePoint = hoverIdx !== null ? data[hoverIdx] : null;
  const isSingleDay = data.length === 1;
  const singleDayPoint = isSingleDay ? data[0] : null;

  const seenPrimaryLabels = new Set<string>();
  const seenSecondaryValues = new Set<number>();

  return (
    <div className="relative w-full">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5 text-[var(--color-foreground)]">
            <span className="h-2.5 w-2.5 rounded-full bg-[var(--chart-1)]" aria-hidden="true" />
            {primaryLabel}
          </span>
          {secondaryLabel && (
            <span className="inline-flex items-center gap-1.5 text-[var(--color-muted-foreground)]">
              <span className="h-2.5 w-2.5 rounded-full border-2 border-[var(--chart-5)] bg-[var(--color-surface)]" aria-hidden="true" />
              {secondaryLabel}
            </span>
          )}
        </div>
        {singleDayPoint && !activePoint && (
          <div className="rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)] px-2.5 py-1 text-[12px] tabular-nums">
            <span className="font-medium text-[var(--color-foreground)]">Single-day snapshot ({singleDayPoint.label}):</span>{' '}
            <span className="font-semibold text-[var(--color-primary)]">{formatPrimary(singleDayPoint.primary)}</span>
            {secondaryLabel && singleDayPoint.secondary !== undefined && (
              <span className="ml-2 text-[var(--color-muted-foreground)]">
                ({formatSecondary(singleDayPoint.secondary)})
              </span>
            )}
          </div>
        )}
        {activePoint && (
          <div className="rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)] px-2.5 py-1 text-[12px] tabular-nums">
            <span className="font-medium text-[var(--color-foreground)]">{activePoint.label}:</span>{' '}
            <span className="font-semibold text-[var(--color-primary)]">{formatPrimary(activePoint.primary)}</span>
            {secondaryLabel && activePoint.secondary !== undefined && (
              <span className="ml-2 text-[var(--color-muted-foreground)]">
                ({formatSecondary(activePoint.secondary)})
              </span>
            )}
          </div>
        )}
      </div>

      <svg
        viewBox={`0 0 ${String(width)} ${String(height)}`}
        className="h-auto w-full select-none"
        role="img"
        aria-label={ariaLabel}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--chart-1)" stopOpacity="0.24" />
            <stop offset="100%" stopColor="var(--chart-1)" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {yTicks.map((t) => {
          const y = padT + plotH - t * plotH;
          const rawPrimaryLabel = formatPrimary(Math.round(maxP * t));
          const showPrimaryLabel = !seenPrimaryLabels.has(rawPrimaryLabel);
          if (showPrimaryLabel) seenPrimaryLabels.add(rawPrimaryLabel);

          const rawSecondaryVal = Math.round(maxS * t);
          const showSecondaryLabel = Boolean(secondaryLabel) && !seenSecondaryValues.has(rawSecondaryVal);
          if (showSecondaryLabel) seenSecondaryValues.add(rawSecondaryVal);

          return (
            <g key={t}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="var(--chart-grid)"
                strokeDasharray={t === 0 ? undefined : '3 3'}
                strokeWidth="1"
              />
              {showPrimaryLabel && (
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="11"
                  fill="var(--color-muted-foreground)"
                  className="tabular-nums"
                >
                  {rawPrimaryLabel}
                </text>
              )}
              {showSecondaryLabel && (
                <text
                  x={width - padR + 8}
                  y={y + 4}
                  textAnchor="start"
                  fontSize="11"
                  fill="var(--color-muted-foreground)"
                  className="tabular-nums"
                >
                  {rawSecondaryVal}
                </text>
              )}
            </g>
          );
        })}

        {isSingleDay && singleDayPoint ? (
          <rect
            x={getX(0) - 28}
            y={getYp(singleDayPoint.primary)}
            width={56}
            height={Math.max(4, padT + plotH - getYp(singleDayPoint.primary))}
            rx={6}
            fill="var(--chart-1)"
            fillOpacity="0.22"
            stroke="var(--chart-1)"
            strokeWidth="1.5"
          />
        ) : (
          <>
            <path d={primaryArea} fill={`url(#${gradId})`} />
            <path d={primaryLine} fill="none" stroke="var(--chart-1)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </>
        )}

        {secondaryLine && (
          <path d={secondaryLine} fill="none" stroke="var(--chart-5)" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
        )}

        {data.map((d, i) => {
          const x = getX(i);
          const yP = getYp(d.primary);
          const isHovered = hoverIdx === i;
          return (
            <g key={`${d.label}-${String(i)}`}>
              {i % labelStep === 0 && (
                <text
                  x={x}
                  y={height - 6}
                  textAnchor="middle"
                  fontSize="10"
                  fill="var(--color-muted-foreground)"
                >
                  {d.label}
                </text>
              )}
              {isHovered && (
                <line
                  x1={x}
                  y1={padT}
                  x2={x}
                  y2={padT + plotH}
                  stroke="var(--color-border)"
                  strokeDasharray="3 3"
                />
              )}
              <circle
                cx={x}
                cy={yP}
                r={isHovered ? 4.5 : 2.5}
                fill={isHovered ? 'var(--color-primary)' : 'var(--color-surface)'}
                stroke="var(--chart-1)"
                strokeWidth="2"
              />
              {secondaryLine && d.secondary !== undefined && (
                <circle
                  cx={x}
                  cy={getYs(d.secondary)}
                  r={isHovered ? 4 : 2}
                  fill="var(--color-surface)"
                  stroke="var(--chart-5)"
                  strokeWidth="1.75"
                />
              )}
              <rect
                x={x - plotW / Math.max(2, data.length * 2)}
                y={padT}
                width={plotW / Math.max(1, data.length)}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHoverIdx(i)}
                onFocus={() => setHoverIdx(i)}
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export interface DonutSegment {
  label: string;
  value: number;
  formattedValue?: string;
  color?: string;
  href?: string;
}

const DEFAULT_DONUT_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
  'var(--chart-6)',
];

export function DonutChart({
  segments,
  centerValue,
  centerLabel,
  ariaLabel = 'Distribution chart',
}: {
  segments: DonutSegment[];
  centerValue: string;
  centerLabel: string;
  ariaLabel?: string;
}) {
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  if (total <= 0) {
    return (
      <div className="flex h-[180px] items-center justify-center rounded-[8px] border border-dashed border-[var(--color-border)] text-[13px] text-[var(--color-muted-foreground)]">
        No distribution data for this period.
      </div>
    );
  }

  const size = 156;
  const strokeWidth = 22;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  let offset = 0;

  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-center">
      <div className="relative shrink-0">
        <svg width={size} height={size} viewBox={`0 0 ${String(size)} ${String(size)}`} role="img" aria-label={ariaLabel}>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--color-surface-secondary)"
            strokeWidth={strokeWidth}
          />
          {segments
            .filter((s) => s.value > 0)
            .map((seg, idx) => {
              const pct = seg.value / total;
              const dash = pct * circumference;
              const currentOffset = offset;
              offset += dash;
              const color = seg.color ?? DEFAULT_DONUT_COLORS[idx % DEFAULT_DONUT_COLORS.length];
              const arc = (
                <circle
                  cx={size / 2}
                  cy={size / 2}
                  r={radius}
                  fill="none"
                  stroke={color}
                  strokeWidth={strokeWidth}
                  strokeDasharray={`${String(dash)} ${String(circumference - dash)}`}
                  strokeDashoffset={-currentOffset}
                  transform={`rotate(-90 ${String(size / 2)} ${String(size / 2)})`}
                  className={seg.href ? 'transition-opacity duration-150 hover:opacity-80 cursor-pointer' : undefined}
                />
              );
              if (seg.href) {
                return (
                  <Link key={seg.label} href={seg.href} aria-label={`Filter orders by ${seg.label}`}>
                    {arc}
                  </Link>
                );
              }
              return <React.Fragment key={seg.label}>{arc}</React.Fragment>;
            })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-[18px] font-semibold tabular-nums text-[var(--color-foreground)]">
            {centerValue}
          </span>
          <span className="text-[11px] text-[var(--color-muted-foreground)]">{centerLabel}</span>
        </div>
      </div>

      <ul className="flex-1 w-full space-y-1.5 text-[13px]">
        {segments.map((seg, idx) => {
          const pct = Math.round((Math.max(0, seg.value) / total) * 100);
          const color = seg.color ?? DEFAULT_DONUT_COLORS[idx % DEFAULT_DONUT_COLORS.length];
          const rowContent = (
            <>
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
                  style={{ backgroundColor: color }}
                  aria-hidden="true"
                />
                <span className="truncate text-[var(--color-foreground)]">{seg.label}</span>
              </span>
              <span className="shrink-0 tabular-nums font-medium text-[var(--color-foreground)]">
                {seg.formattedValue ?? seg.value}{' '}
                <span className="text-[12px] font-normal text-[var(--color-muted-foreground)]">
                  ({pct}%)
                </span>
              </span>
            </>
          );
          return (
            <li key={seg.label}>
              {seg.href ? (
                <Link
                  href={seg.href}
                  className="flex items-center justify-between gap-2 rounded-[6px] px-2 py-1 transition-colors hover:bg-[var(--color-surface-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring)]"
                >
                  {rowContent}
                </Link>
              ) : (
                <div className="flex items-center justify-between gap-2 px-2 py-1">{rowContent}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function BarComparisonChart({
  items,
}: {
  items: Array<{ label: string; value: number; formattedValue: string; sublabel?: string }>;
}) {
  if (items.length === 0) {
    return (
      <div className="flex h-[140px] items-center justify-center rounded-[8px] border border-dashed border-[var(--color-border)] text-[13px] text-[var(--color-muted-foreground)]">
        No comparison data available.
      </div>
    );
  }
  const max = Math.max(1, ...items.map((i) => i.value));

  return (
    <div className="space-y-3">
      {items.map((item) => {
        const pct = Math.max(2, Math.round((item.value / max) * 100));
        return (
          <div key={item.label} className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-[13px]">
              <span className="truncate font-medium text-[var(--color-foreground)]">
                {item.label}
                {item.sublabel && (
                  <span className="ml-1.5 text-[12px] font-normal text-[var(--color-muted-foreground)]">
                    {item.sublabel}
                  </span>
                )}
              </span>
              <span className="shrink-0 tabular-nums font-semibold text-[var(--color-foreground)]">
                {item.formattedValue}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--color-surface-secondary)]">
              <div
                className="h-full rounded-full bg-[var(--color-primary)] transition-[width] duration-300"
                style={{ width: `${String(pct)}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
