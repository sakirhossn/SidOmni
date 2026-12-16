import { DEFAULT_BUSINESS_CONFIG } from '@sidomni/shared';
import React from 'react';
import { StatusIndicator } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';

export default function SettingsPage() {
  const rows = [
    { key: 'Currency', value: DEFAULT_BUSINESS_CONFIG.currency, status: 'Provisional Default' },
    { key: 'Business Timezone', value: DEFAULT_BUSINESS_CONFIG.businessTimezone, status: 'Provisional Default' },
    { key: 'Database Timestamps', value: DEFAULT_BUSINESS_CONFIG.databaseTimestampTimezone, status: 'Enforced' },
    { key: 'Financial Year', value: 'April – March (04–03)', status: 'Provisional Default' },
    { key: 'Inventory Valuation', value: DEFAULT_BUSINESS_CONFIG.inventoryValuationMethod, status: 'Provisional Default' },
    { key: 'Monetary Storage', value: 'Integer Paise (BIGINT)', status: 'Enforced' },
    { key: 'Intermediate Math', value: 'DECIMAL(18,6) / ROUND_HALF_UP', status: 'Pending Validation' },
    { key: 'POS Mode', value: DEFAULT_BUSINESS_CONFIG.posMode, status: 'Provisional Default' },
    {
      key: 'Negative Inventory',
      value: 'Blocked by Default',
      status: 'Enforced',
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold leading-[1.2]">Organization Settings</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Provisional business configuration defaults for Phase 01.
        </p>
      </div>

      <Card>
        <CardHeader
          title="Business Configuration Defaults"
          description="Inventory, POS, and financial calculation engines will be enabled in Phases 02–07."
        />
        <DataTableWrapper label="Business configuration defaults">
          <thead>
            <tr>
              <TableHeadCell>Setting</TableHeadCell>
              <TableHeadCell>Configured Value</TableHeadCell>
              <TableHeadCell>Status</TableHeadCell>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <TableCell>{r.key}</TableCell>
                <TableCell mono>{r.value}</TableCell>
                <TableCell>
                  <StatusIndicator
                    tone={r.status === 'Enforced' ? 'success' : 'info'}
                    label={r.status}
                  />
                </TableCell>
              </tr>
            ))}
          </tbody>
        </DataTableWrapper>
      </Card>
    </div>
  );
}
