'use client';

import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import React from 'react';

export type ToastTone = 'success' | 'error' | 'warning' | 'info';

export function ToastBanner({
  tone,
  message,
  onDismiss,
}: {
  tone: ToastTone;
  message: string;
  onDismiss?: () => void;
}) {
  const styles =
    tone === 'success'
      ? 'border-[var(--color-success)]/40 bg-[var(--color-success-bg)] text-[var(--color-success)]'
      : tone === 'error'
        ? 'border-[var(--color-error)]/40 bg-[var(--color-error-bg)] text-[var(--color-error-text)]'
        : tone === 'warning'
          ? 'border-[var(--color-warning)]/40 bg-[var(--color-warning-bg)] text-[var(--color-warning)]'
          : 'border-[var(--color-info)]/40 bg-[var(--color-info-bg)] text-[var(--color-info)]';

  const Icon =
    tone === 'success'
      ? CheckCircle2
      : tone === 'error'
        ? XCircle
        : tone === 'warning'
          ? AlertTriangle
          : Info;

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`flex items-center justify-between gap-3 rounded-[10px] border px-3.5 py-2.5 text-[13px] font-medium ${styles}`}
    >
      <div className="flex items-center gap-2.5">
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{message}</span>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className="rounded-[6px] p-1 opacity-80 hover:opacity-100 cursor-pointer"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
