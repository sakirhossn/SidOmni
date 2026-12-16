import { AlertTriangle, CheckCircle2, Info, Sparkles, XCircle, CircleDot } from 'lucide-react';
import React from 'react';

export type StatusTone = 'success' | 'warning' | 'error' | 'info' | 'automation' | 'neutral';

const TONE_MAP: Record<
  StatusTone,
  { bg: string; fg: string; Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }> }
> = {
  success: {
    bg: 'bg-[var(--color-success-bg)]',
    fg: 'text-[var(--color-success)]',
    Icon: CheckCircle2,
  },
  warning: {
    bg: 'bg-[var(--color-warning-bg)]',
    fg: 'text-[var(--color-warning)]',
    Icon: AlertTriangle,
  },
  error: {
    bg: 'bg-[var(--color-error-bg)]',
    fg: 'text-[var(--color-error)]',
    Icon: XCircle,
  },
  info: {
    bg: 'bg-[var(--color-info-bg)]',
    fg: 'text-[var(--color-info)]',
    Icon: Info,
  },
  automation: {
    bg: 'bg-[var(--color-automation-bg)]',
    fg: 'text-[var(--color-automation)]',
    Icon: Sparkles,
  },
  neutral: {
    bg: 'bg-[var(--color-neutral-status-bg)]',
    fg: 'text-[var(--color-neutral-status)]',
    Icon: CircleDot,
  },
};

export function StatusIndicator({
  tone = 'neutral',
  label,
}: {
  tone?: StatusTone;
  label: string;
}) {
  const { bg, fg, Icon } = TONE_MAP[tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-[6px] px-2 py-0.5 text-[12px] font-medium ${bg} ${fg}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden={true} />
      <span>{label}</span>
    </span>
  );
}
