'use client';

import { X } from 'lucide-react';
import React, { useEffect, useRef } from 'react';

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby="drawer-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className="ml-auto mr-0 my-0 h-full max-h-full w-full max-w-lg border-l border-[var(--color-border)] bg-[var(--color-surface)] p-0 text-[var(--color-foreground)] shadow-2xl backdrop:bg-black/50 open:flex open:flex-col"
    >
      <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border)] px-5 py-4">
        <div>
          <h2 id="drawer-title" className="text-[18px] font-semibold leading-[1.3]">
            {title}
          </h2>
          {subtitle && (
            <p className="mt-0.5 text-[12px] text-[var(--color-muted-foreground)]">{subtitle}</p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close drawer"
          className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-[8px] text-[var(--color-muted-foreground)] hover:bg-[var(--color-surface-secondary)] hover:text-[var(--color-foreground)] cursor-pointer"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-5">{children}</div>
    </dialog>
  );
}
