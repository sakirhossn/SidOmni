'use client';

import { CheckCircle2, Download, FileSpreadsheet, Upload } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch, getApiUrl } from '@/lib/api-client';

interface ImportJobRow {
  id: string;
  jobType: string;
  importMode: string;
  status: string;
  fileName: string;
  totalRows: number;
  validRows: number;
  errorRows: number;
  appliedRows: number;
  skippedRows?: number;
  failedRows?: number;
  lastError?: string | null;
  createdAt: string;
}

interface PreviewResponse {
  jobId: string;
  totalRows: number;
  validRows: number;
  errorRows: number;
  errors: Array<{ row: number; field?: string; message: string }>;
}

export default function ImportsExportsPage() {
  const [jobs, setJobs] = useState<ImportJobRow[]>([]);
  const [jobType, setJobType] = useState<'PRODUCTS' | 'VARIANTS' | 'OPENING_STOCK' | 'STOCK_ADJUSTMENTS' | 'LOCATIONS'>('PRODUCTS');
  const [importMode, setImportMode] = useState<'CREATE_ONLY' | 'UPDATE_EXISTING' | 'UPSERT'>('CREATE_ONLY');
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadJobs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ data: ImportJobRow[] }>('/imports/jobs');
      setJobs(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load import history');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setStatusMsg(null);
    setPreview(null);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const res = await apiFetch<PreviewResponse>('/imports/preview', {
          method: 'POST',
          body: JSON.stringify({
            jobType,
            importMode,
            fileName: file.name,
            base64Data: typeof reader.result === 'string' ? reader.result : '',
            idempotencyKey: `ui-imp-${file.name}-${String(Date.now())}`,
          }),
        });
        setPreview(res);
        await loadJobs();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Import preview failed');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleConfirm = async () => {
    if (!preview) return;
    setError(null);
    try {
      await apiFetch(`/imports/${preview.jobId}/confirm`, { method: 'POST', body: JSON.stringify({}) });
      setStatusMsg(`Import job ${preview.jobId.slice(0, 8)}... applied successfully.`);
      setPreview(null);
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import confirmation failed');
    }
  };

  const handleRetry = async (jobId: string) => {
    setError(null);
    try {
      await apiFetch(`/imports/${jobId}/retry`, { method: 'POST', body: JSON.stringify({}) });
      setStatusMsg(`Retried import job ${jobId.slice(0, 8)}...`);
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retry failed');
    }
  };

  const handleCancel = async (jobId: string) => {
    setError(null);
    try {
      await apiFetch(`/imports/${jobId}/cancel`, { method: 'POST', body: JSON.stringify({}) });
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cancel failed');
    }
  };

  const apiUrl = getApiUrl();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Bulk Import & Export</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Download validated templates, preview CSV/XLSX imports with row-level checks, and export authorized records.
        </p>
      </div>

      {error && <ErrorState message={error} />}
      {statusMsg && (
        <div role="status" className="flex items-center gap-2 rounded-[8px] border border-[var(--color-success)] bg-[var(--color-success-bg)] px-4 py-2.5 text-[13px] text-[var(--color-success)]">
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          <span>{statusMsg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 text-[16px] font-semibold">1. Download Template & Upload Import</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="imp-type" className="text-[12px] font-medium">Dataset</label>
              <select
                id="imp-type"
                value={jobType}
                onChange={(e) => setJobType(e.target.value as typeof jobType)}
                className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              >
                <option value="PRODUCTS">Products</option>
                <option value="VARIANTS">Product Variants</option>
                <option value="OPENING_STOCK">Opening Stock</option>
                <option value="STOCK_ADJUSTMENTS">Stock Adjustments</option>
                <option value="LOCATIONS">Locations</option>
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="imp-mode" className="text-[12px] font-medium">Import Mode</label>
              <select
                id="imp-mode"
                value={importMode}
                onChange={(e) => setImportMode(e.target.value as typeof importMode)}
                className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
              >
                <option value="CREATE_ONLY">Create Only (Reject Existing)</option>
                <option value="UPDATE_EXISTING">Update Existing Only</option>
                <option value="UPSERT">Create & Update (Upsert)</option>
              </select>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            <a
              href={`${apiUrl}/api/v1/imports/templates/${jobType}?format=csv`}
              className="inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-[var(--color-border)] px-3 text-[13px] font-medium hover:bg-[var(--color-surface-secondary)]"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>CSV Template</span>
            </a>
            <a
              href={`${apiUrl}/api/v1/imports/templates/${jobType}?format=xlsx`}
              className="inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-[var(--color-border)] px-3 text-[13px] font-medium hover:bg-[var(--color-surface-secondary)]"
            >
              <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
              <span>XLSX Template</span>
            </a>
            <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[8px] bg-[var(--color-primary)] px-4 text-[13px] font-medium text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)]">
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>Upload CSV / XLSX</span>
              <input type="file" accept=".csv,.xlsx" className="sr-only" onChange={handleFileUpload} />
            </label>
          </div>
        </Card>

        <Card>
          <h2 className="mb-3 text-[16px] font-semibold">2. Authorized Exports</h2>
          <p className="mb-4 text-[13px] text-[var(--color-muted-foreground)]">
            Exports are formula-sanitized and automatically redact cost columns for roles without cost-read permission.
          </p>
          <div className="flex flex-wrap gap-2">
            {(['PRODUCTS', 'INVENTORY', 'LOCATIONS'] as const).map((t) => (
              <React.Fragment key={t}>
                <a
                  href={`${apiUrl}/api/v1/imports/export?type=${t}&format=csv`}
                  className="inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-[var(--color-border)] px-3 text-[13px] font-medium hover:bg-[var(--color-surface-secondary)]"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>{t} CSV</span>
                </a>
                <a
                  href={`${apiUrl}/api/v1/imports/export?type=${t}&format=xlsx`}
                  className="inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-[var(--color-border)] px-3 text-[13px] font-medium hover:bg-[var(--color-surface-secondary)]"
                >
                  <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
                  <span>{t} XLSX</span>
                </a>
              </React.Fragment>
            ))}
          </div>
        </Card>
      </div>

      {preview && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[16px] font-semibold">Import Preview</h2>
              <p className="text-[13px] text-[var(--color-muted-foreground)]">
                Total: {preview.totalRows} · Valid: {preview.validRows} · Errors: {preview.errorRows}
              </p>
            </div>
            <div className="flex gap-2">
              {preview.errorRows > 0 && (
                <a
                  href={`${apiUrl}/api/v1/imports/jobs/${preview.jobId}/errors.csv`}
                  className="inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-[var(--color-border)] px-3 text-[13px] font-medium"
                >
                  Download Error Report
                </a>
              )}
              {preview.validRows > 0 && (
                <Button onClick={handleConfirm}>Confirm & Apply ({preview.validRows} rows)</Button>
              )}
            </div>
          </div>
          {preview.errors.length > 0 && (
            <ul className="mt-3 space-y-1 text-[12px] text-[var(--color-error)]">
              {preview.errors.slice(0, 10).map((err, idx) => (
                <li key={idx}>Row {err.row}: {err.message}</li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : jobs.length === 0 ? (
        <EmptyState title="No import jobs yet" description="Upload a CSV or XLSX file above to preview and apply an import." />
      ) : (
        <Card>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[16px] font-semibold">Import History</h2>
              <p className="text-[12px] text-[var(--color-muted-foreground)]">
                Retry re-processes only failed rows; already applied rows are never duplicated.
              </p>
            </div>
          </div>
          <DataTableWrapper label="Import job history">
            <thead>
              <tr>
                <TableHeadCell>File</TableHeadCell>
                <TableHeadCell>Dataset</TableHeadCell>
                <TableHeadCell>Mode</TableHeadCell>
                <TableHeadCell numeric>Total</TableHeadCell>
                <TableHeadCell numeric>Applied</TableHeadCell>
                <TableHeadCell numeric>Failed</TableHeadCell>
                <TableHeadCell>Status</TableHeadCell>
                <TableHeadCell>Error Report</TableHeadCell>
                <TableHeadCell>Actions</TableHeadCell>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => {
                const failedCount = j.failedRows ?? j.errorRows;
                const tone =
                  j.status === 'COMPLETED'
                    ? 'success'
                    : j.status === 'FAILED'
                      ? 'error'
                      : j.status === 'PARTIALLY_FAILED'
                        ? 'warning'
                        : 'info';
                return (
                <tr key={j.id}>
                  <TableCell>{j.fileName}</TableCell>
                  <TableCell>{j.jobType}</TableCell>
                  <TableCell>{j.importMode}</TableCell>
                  <TableCell numeric>{j.totalRows}</TableCell>
                  <TableCell numeric>{j.appliedRows}</TableCell>
                  <TableCell numeric>{failedCount}</TableCell>
                  <TableCell>
                    <div className="flex flex-col gap-0.5">
                      <StatusIndicator tone={tone} label={j.status} />
                      {j.lastError && (
                        <span className="max-w-[220px] truncate text-[11px] text-[var(--color-danger)]" title={j.lastError}>
                          {j.lastError}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    {failedCount > 0 ? (
                      <a
                        href={`${apiUrl}/api/v1/imports/jobs/${j.id}/errors.csv`}
                        className="text-[12px] font-medium text-[var(--color-primary)] hover:underline"
                      >
                        Download CSV
                      </a>
                    ) : (
                      '—'
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      {(j.status === 'PARTIALLY_FAILED' || j.status === 'FAILED') && (
                        <Button variant="secondary" size="sm" onClick={() => handleRetry(j.id)}>
                          Retry Failed
                        </Button>
                      )}
                      {(j.status === 'PREVIEWED' || j.status === 'QUEUED') && (
                        <Button variant="ghost" size="sm" onClick={() => handleCancel(j.id)}>
                          Cancel
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </tr>
                );
              })}
            </tbody>
          </DataTableWrapper>
        </Card>
      )}
    </div>
  );
}
