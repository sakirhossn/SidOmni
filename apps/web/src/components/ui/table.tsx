import React from 'react';

export function DataTableWrapper({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div
      tabIndex={0}
      role="region"
      aria-label={label}
      className="w-full overflow-x-auto rounded-[8px] border border-[var(--color-border)]"
    >
      <table className="w-full border-collapse text-left text-[13px]">{children}</table>
    </div>
  );
}

export function TableHeadCell({
  children,
  numeric = false,
}: {
  children: React.ReactNode;
  numeric?: boolean;
}) {
  return (
    <th
      scope="col"
      className={`border-b border-[var(--color-border)] bg-[var(--color-surface-secondary)] px-3 py-2.5 text-[12px] font-medium text-[var(--color-muted-foreground)] ${
        numeric ? 'text-right' : 'text-left'
      }`}
    >
      {children}
    </th>
  );
}

export function TableCell({
  children,
  numeric = false,
  mono = false,
}: {
  children: React.ReactNode;
  numeric?: boolean;
  mono?: boolean;
}) {
  return (
    <td
      className={`border-b border-[var(--color-border)] px-3 py-2.5 text-[var(--color-foreground)] ${
        numeric ? 'text-right tabular-nums' : 'text-left'
      } ${mono ? 'font-mono text-[12px]' : ''}`}
    >
      {children}
    </td>
  );
}
