import { describe, expect, it, vi } from 'vitest';
import * as ExcelJS from 'exceljs';
import { ChannelsService } from '../channels/channels.service';

function makeAuth() {
  return {
    userId: '11111111-1111-4111-8111-111111111111',
    email: 'owner@sidomni.local',
    role: 'ORG_OWNER' as const,
    permissions: [],
    organizationId: '22222222-2222-4222-8222-222222222222',
    sessionId: '33333333-3333-4333-8333-333333333333',
    providerSessionId: 'prov-1',
    accessToken: 'tok-1',
    aal: 'aal2' as const,
    stepUpFresh: true,
    stepUpVerifiedAt: new Date(),
    sessionMaxExpiresAt: new Date(Date.now() + 3600_000),
  };
}

describe('Phase 10.5 Meesho CSV and XLSX Integration', () => {
  it('generates genuine XLSX and CSV templates for Meesho import types', async () => {
    const prisma = {
      runInTenant: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          channelAccount: {
            findFirst: vi.fn().mockResolvedValue({
              id: 'acc-meesho-1',
              organizationId: '22222222-2222-4222-8222-222222222222',
              platform: 'MEESHO',
              defaultLocationId: null,
            }),
          },
          userLocationAccess: { findMany: vi.fn().mockResolvedValue([]) },
        }),
      ),
    };

    const svc = new ChannelsService(prisma as never);
    const xlsxTpl = await svc.getMeeshoTemplate(makeAuth(), 'acc-meesho-1', 'ORDERS', 'xlsx');
    expect(xlsxTpl.fileName).toBe('meesho-orders-template.xlsx');
    expect(xlsxTpl.base64Data).toBeTruthy();

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(xlsxTpl.base64Data ?? '', 'base64') as unknown as Parameters<typeof wb.xlsx.load>[0]);
    expect(wb.worksheets[0]?.getRow(1).values).toContain('Sub Order No');

    const csvTpl = await svc.getMeeshoTemplate(makeAuth(), 'acc-meesho-1', 'SKU_MAPPING', 'csv');
    expect(csvTpl.fileName).toBe('meesho-sku_mapping-template.csv');
    expect(csvTpl.csv).toContain('SKU,Master SKU,Product Name');
  });

  it('previews genuine XLSX order files for Meesho with row validation', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Orders');
    ws.addRow([
      'Sub Order No',
      'Order Date',
      'SKU',
      'Quantity',
      'Supplier Listed Price (Incl. GST)',
      'Supplier Discounted Price (Incl. GST)',
      'Customer State',
      'Reason for Credit Entry',
    ]);
    ws.addRow(['MEE-XLSX-9001', '2026-12-19', 'SKU-01', 2, '500.00', '450.00', 'Maharashtra', 'DELIVERED']);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const createImport = vi.fn().mockResolvedValue({
      id: 'imp-xlsx-1',
      fileName: 'meesho-orders.xlsx',
      status: 'PREVIEWED',
      totalRows: 1,
      validRows: 1,
      duplicateRows: 0,
      errorRows: 0,
    });

    const prisma = {
      runInTenant: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          channelAccount: {
            findFirst: vi.fn().mockResolvedValue({
              id: 'acc-meesho-1',
              organizationId: '22222222-2222-4222-8222-222222222222',
              platform: 'MEESHO',
              defaultLocationId: null,
            }),
          },
          channelFileImport: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: createImport,
          },
          order: { findFirst: vi.fn().mockResolvedValue(null) },
        }),
      ),
    };

    const svc = new ChannelsService(prisma as never);
    const res = (await svc.previewMeeshoFileImport(makeAuth(), 'acc-meesho-1', {
      importType: 'ORDERS',
      fileName: 'meesho-orders.xlsx',
      base64Data: buf.toString('base64'),
    })) as { status: string; validRows: number };

    expect(res.status).toBe('PREVIEWED');
    expect(res.validRows).toBe(1);
    expect(createImport).toHaveBeenCalledTimes(1);
  });
});
