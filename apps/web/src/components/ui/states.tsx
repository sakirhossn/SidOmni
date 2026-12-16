'use client';

import { AlertCircle, Inbox, WifiOff } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { Button } from './button';

export function LoadingSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div role="status" aria-busy="true" aria-label="Loading content" className="space-y-3">
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          key={idx}
          className="h-10 w-full animate-pulse rounded-[8px] bg-[var(--color-surface-secondary)]"
        />
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-[12px] border border-dashed border-[var(--color-border)] px-6 py-10 text-center">
      <Inbox className="mb-3 h-8 w-8 text-[var(--color-muted-foreground)]" aria-hidden="true" />
      <h3 className="text-[15px] font-semibold text-[var(--color-foreground)]">{title}</h3>
      <p className="mt-1 max-w-md text-[13px] text-[var(--color-muted-foreground)]">
        {description}
      </p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({
  title = 'Something went wrong',
  message,
  correlationId,
  onRetry,
}: {
  title?: string;
  message: string;
  correlationId?: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="rounded-[12px] border border-[var(--color-error)] bg-[#FEF2F2] dark:bg-[var(--color-error-bg)] p-4 text-[#991B1B] dark:text-[var(--color-error)]"
    >
      <div className="flex items-start gap-3">
        <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div className="flex-1">
          <h3 className="text-[14px] font-semibold">{title}</h3>
          <p className="mt-1 text-[13px]">{message}</p>
          {correlationId && (
            <p className="mt-1 font-mono text-[12px]">Correlation ID: {correlationId}</p>
          )}
          {onRetry && (
            <div className="mt-3">
              <Button variant="outline" size="sm" onClick={onRetry}>
                Retry
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function OfflineBanner() {
  const [isOffline, setIsOffline] = useState(false);

  useEffect(() => {
    setIsOffline(!navigator.onLine);
    const goOffline = () => setIsOffline(true);
    const goOnline = () => setIsOffline(false);
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, []);

  if (!isOffline) return null;

  return (
    <div
      role="status"
      className="flex items-center gap-2 border-b border-[var(--color-warning)] bg-[var(--color-warning-bg)] px-4 py-2 text-[13px] font-medium text-[var(--color-warning)]"
    >
      <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>You are currently offline. Live operational updates are paused.</span>
    </div>
  );
}
