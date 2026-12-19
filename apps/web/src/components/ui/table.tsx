import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import React from 'react';

export function DataTableWrapper({
  label,
  children,
  density = 'comfortable',
}: {
  label: string;
  children: React.ReactNode;
  density?: 'compact' | 'comfortable';
}) {
  return (
    <div
      tabIndex={0}
      role="region"
      aria-label={label}
      data-density={density}
      className="w-full overflow-x-auto rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)]"
    >
      <table className="w-full border-collapse text-left text-[13px] [&_tbody_tr:hover]:bg-[var(--color-surface-secondary)]/50">
        {children}
      </table>
    </div>
  );
}

export function TableHeadCell({
  children,
  numeric = false,
  sticky = true,
}: {
  children: React.ReactNode;
  numeric?: boolean;
  sticky?: boolean;
}) {
  return (
    <th
      scope="col"
      className={`border-b border-[var(--color-border)] bg-[var(--color-surface-secondary)] px-3 py-2.5 text-[12px] font-medium text-[var(--color-muted-foreground)] whitespace-nowrap ${
        sticky ? 'sticky top-0 z-10' : ''
      } ${numeric ? 'text-right' : 'text-left'}`}
    >
      {children}
    </th>
  );
}

export function SortableTableHeadCell({
  children,
  numeric = false,
  sticky = true,
  sortDirection,
  onSort,
}: {
  children: React.ReactNode;
  numeric?: boolean;
  sticky?: boolean;
  sortDirection?: 'ascending' | 'descending' | null;
  onSort: () => void;
}) {
  const Icon =
    sortDirection === 'ascending' ? ArrowUp : sortDirection === 'descending' ? ArrowDown : ArrowUpDown;
  return (
    <th
      scope="col"
      aria-sort={sortDirection ?? undefined}
      className={`border-b border-[var(--color-border)] bg-[var(--color-surface-secondary)] p-0 text-[12px] font-medium text-[var(--color-muted-foreground)] whitespace-nowrap ${
        sticky ? 'sticky top-0 z-10' : ''
      }`}
    >
      <button
        type="button"
        onClick={onSort}
        aria-description="Sortable"
        className={`flex min-h-[36px] w-full items-center gap-1.5 px-3 py-2 hover:text-[var(--color-foreground)] cursor-pointer ${
          numeric ? 'justify-end' : 'justify-start'
        }`}
      >
        <span>{children}</span>
        <Icon className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
      </button>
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
