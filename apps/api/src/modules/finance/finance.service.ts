import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  API_ERROR_CODES,
  getIndianFinancialYear,
  hasPermission,
  parseInrToPaise,
  sanitizeSpreadsheetCell,
} from '@sidomni/shared';
import {
  assertAuthorizedLocation,
  deriveSubKey,
  DomainError,
  resolveAuthorizedLocationScope,
} from '@sidomni/database';
import { Prisma } from '@sidomni/database';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import * as ExcelJS from 'exceljs';
import type { AuthContext } from '../../security/auth.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { parseCsvRecords } from '../imports/imports.service';
import { serializeBigInts } from '../orders/orders-helpers';

export interface SettlementRowInput {
  transactionId?: string;
  externalOrderId: string;
  externalSku?: string;
  transactionType?: 'ORDER' | 'REFUND' | 'FEE' | 'ADJUSTMENT';
  grossSalesPaise: number;
  commissionPaise: number;
  shippingFeePaise: number;
  collectionFeePaise: number;
  adsDeductionPaise: number;
  refundDeductionPaise: number;
  tdsPaise: number;
  tcsPaise: number;
  otherAdjustmentPaise: number;
}

function parsePaiseField(raw: string | undefined): number {
  if (!raw || !raw.trim()) return 0;
  const val = parseInrToPaise(raw, { allowNegative: true });
  if (val === null) {
    throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: `Invalid currency amount: ${raw.trim()}` });
  }
  return val;
}

function parseIstDateBoundary(raw: string | undefined, endOfDay: boolean): Date | undefined {
  if (!raw || !raw.trim()) return undefined;
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return new Date(`${s}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+05:30`);
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) {
    throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: `Invalid date: ${s}` });
  }
  return d;
}

function getIndianFinancialYearBounds(fy: string, month?: number | null): { gte: Date; lte: Date } {
  const m = fy.trim().match(/^(?:FY)?(\d{4})-(\d{2})$/i);
  if (!m) {
    throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: `Invalid Indian Financial Year format: ${fy}` });
  }
  const startYear = Number(m[1]);
  if (month !== undefined && month !== null) {
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Month must be between 1 and 12' });
    }
    const calYear = month >= 4 ? startYear : startYear + 1;
    const mm = String(month).padStart(2, '0');
    const lastDay = new Date(Date.UTC(calYear, month, 0)).getUTCDate();
    return {
      gte: new Date(`${String(calYear)}-${mm}-01T00:00:00.000+05:30`),
      lte: new Date(`${String(calYear)}-${mm}-${String(lastDay).padStart(2, '0')}T23:59:59.999+05:30`),
    };
  }
  return {
    gte: new Date(`${String(startYear)}-04-01T00:00:00.000+05:30`),
    lte: new Date(`${String(startYear + 1)}-03-31T23:59:59.999+05:30`),
  };
}

@Injectable()
export class FinanceService {
  constructor(private readonly prisma: PrismaService) {}

  private mapError(err: unknown): never {
    if (err instanceof DomainError) {
      if (err.statusCode === 403) throw new ForbiddenException({ errorCode: err.errorCode, message: err.message });
      if (err.statusCode === 404) throw new NotFoundException({ errorCode: err.errorCode, message: err.message });
      if (err.statusCode === 409) throw new ConflictException({ errorCode: err.errorCode, message: err.message });
      throw new BadRequestException({ errorCode: err.errorCode, message: err.message });
    }
    throw err;
  }

  private assertCanReconcile(auth: AuthContext) {
    if (!hasPermission(auth.role, 'refund:approve') && !hasPermission(auth.role, 'purchasing:approve')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Requires refund:approve or purchasing:approve to reconcile settlements',
      });
    }
  }

  private computeSettlementPreviewToken(params: {
    organizationId: string;
    platform: string;
    channelAccountId?: string;
    locationId?: string;
    settlementRef: string;
    settlementDate: string;
    actualPaidPaise: number;
    fileHash: string;
  }): string {
    const secret =
      process.env.CSRF_SECRET ??
      process.env.CREDENTIALS_ENCRYPTION_KEY_V1 ??
      'sidomni-settlement-preview-binding';
    const payload = [
      params.organizationId,
      params.platform,
      params.channelAccountId ?? '',
      params.locationId ?? '',
      params.settlementRef.trim(),
      params.settlementDate.trim(),
      String(params.actualPaidPaise),
      params.fileHash,
    ].join('|');
    return createHmac('sha256', secret).update(payload).digest('hex');
  }

  private async resolveSettlementCsvText(input: {
    csvText?: string;
    fileName?: string;
    base64Data?: string;
  }): Promise<string | undefined> {
    if (input.csvText && input.csvText.trim().length > 0) {
      return input.csvText;
    }
    if (!input.base64Data) return undefined;

    const rawBase64 = input.base64Data.includes(',')
      ? (input.base64Data.split(',')[1] ?? '')
      : input.base64Data;
    const buffer = Buffer.from(rawBase64, 'base64');
    if (buffer.byteLength === 0) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Uploaded settlement file is empty' });
    }
    if (buffer.byteLength > 2_500_000) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Settlement file exceeds 2.5 MB limit' });
    }

    const lowerName = (input.fileName ?? '').toLowerCase();
    if (lowerName.endsWith('.xlsx')) {
      if (buffer.subarray(0, 2).toString('utf8') !== 'PK') {
        throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid XLSX file signature' });
      }
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
      const sheet = workbook.worksheets[0];
      if (!sheet) {
        throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'XLSX file has no worksheets' });
      }
      const csvLines: string[] = [];
      sheet.eachRow({ includeEmpty: false }, (row) => {
        const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
        const line = vals
          .map((cell) => {
            if (cell === null || cell === undefined) return '';
            const rawVal =
              typeof cell === 'object' && 'result' in cell
                ? (cell as { result?: unknown }).result
                : cell;
            const str =
              typeof rawVal === 'string' || typeof rawVal === 'number' || typeof rawVal === 'boolean'
                ? String(rawVal)
                : rawVal instanceof Date
                  ? rawVal.toISOString()
                  : '';
            return str.includes(',') || str.includes('"') || str.includes('\n')
              ? `"${str.replace(/"/g, '""')}"`
              : str;
          })
          .join(',');
        if (line.trim().length > 0) csvLines.push(line);
      });
      return csvLines.join('\n');
    }

    return buffer.toString('utf8');
  }

  private parseSettlementRows(input: { csvText?: string; rows?: SettlementRowInput[] }): SettlementRowInput[] {
    let rows: SettlementRowInput[] = input.rows ?? [];
    if (input.csvText) {
      const parsed = parseCsvRecords(input.csvText);
      if (parsed.length === 0) {
        throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Settlement CSV is empty' });
      }
      if (parsed.length > 5000) {
        throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Settlement CSV exceeds 5000 row limit' });
      }
      rows = parsed.map((r) => ({
        transactionId: (r['transaction_id'] ?? r['tx_id'] ?? r['Transaction ID'] ?? '').trim() || undefined,
        externalOrderId: (r['external_order_id'] ?? r['order_id'] ?? r['Order ID'] ?? '').trim(),
        externalSku: (r['sku'] ?? r['external_sku'] ?? r['SKU'] ?? '').trim() || undefined,
        transactionType: ((r['transaction_type'] ?? 'ORDER').trim().toUpperCase() as SettlementRowInput['transactionType']) || 'ORDER',
        grossSalesPaise: parsePaiseField(r['gross_sales'] ?? r['gross_sales_inr'] ?? '0'),
        commissionPaise: parsePaiseField(r['commission'] ?? r['marketplace_commission'] ?? r['commission_inr'] ?? '0'),
        shippingFeePaise: parsePaiseField(r['shipping_fee'] ?? r['shipping_charges'] ?? r['shipping_fee_inr'] ?? '0'),
        collectionFeePaise: parsePaiseField(r['collection_fee'] ?? r['handling_fee'] ?? r['collection_fee_inr'] ?? '0'),
        adsDeductionPaise: parsePaiseField(r['ads_deduction'] ?? r['advertising'] ?? r['ad_deduction_inr'] ?? '0'),
        refundDeductionPaise: parsePaiseField(r['refund_deduction'] ?? r['refunds'] ?? r['refund_deduction_inr'] ?? '0'),
        tdsPaise: parsePaiseField(r['tds'] ?? r['tds_inr'] ?? '0'),
        tcsPaise: parsePaiseField(r['tcs'] ?? r['tcs_inr'] ?? '0'),
        otherAdjustmentPaise: parsePaiseField(r['other_adjustment'] ?? r['other_adjustment_inr'] ?? '0'),
      }));
    }

    if (rows.length === 0) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'At least one settlement row is required' });
    }
    const seenTxIds = new Set<string>();
    for (const row of rows) {
      row.externalOrderId = row.externalOrderId.trim();
      if (row.transactionId !== undefined) {
        row.transactionId = row.transactionId.trim().toUpperCase() || undefined;
      }
      if (!row.externalOrderId) {
        throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Every settlement row must include externalOrderId' });
      }
      if (row.transactionId) {
        if (seenTxIds.has(row.transactionId)) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: `Duplicate transactionId '${row.transactionId}' within settlement payload`,
          });
        }
        seenTxIds.add(row.transactionId);
      }
    }
    return rows;
  }

  private computeSettlementFileHash(
    platform: string,
    channelAccountId: string | null | undefined,
    rows: SettlementRowInput[],
  ): string {
    // Canonicalize & sort rows across EVERY field so reordering equal-txId rows with different fees produces the same hash
    const canonicalRows = rows
      .map((r) => ({
        transactionId: (r.transactionId?.trim() ?? '').toUpperCase(),
        externalOrderId: r.externalOrderId.trim(),
        externalSku: r.externalSku?.trim() ?? '',
        transactionType: r.transactionType ?? 'ORDER',
        grossSalesPaise: r.grossSalesPaise,
        commissionPaise: r.commissionPaise,
        shippingFeePaise: r.shippingFeePaise,
        collectionFeePaise: r.collectionFeePaise,
        adsDeductionPaise: r.adsDeductionPaise,
        refundDeductionPaise: r.refundDeductionPaise,
        tdsPaise: r.tdsPaise,
        tcsPaise: r.tcsPaise,
        otherAdjustmentPaise: r.otherAdjustmentPaise,
      }))
      .sort((a, b) => {
        return (
          a.transactionId.localeCompare(b.transactionId) ||
          a.externalOrderId.localeCompare(b.externalOrderId) ||
          a.externalSku.localeCompare(b.externalSku) ||
          a.transactionType.localeCompare(b.transactionType) ||
          a.grossSalesPaise - b.grossSalesPaise ||
          a.commissionPaise - b.commissionPaise ||
          a.shippingFeePaise - b.shippingFeePaise ||
          a.collectionFeePaise - b.collectionFeePaise ||
          a.adsDeductionPaise - b.adsDeductionPaise ||
          a.refundDeductionPaise - b.refundDeductionPaise ||
          a.tdsPaise - b.tdsPaise ||
          a.tcsPaise - b.tcsPaise ||
          a.otherAdjustmentPaise - b.otherAdjustmentPaise
        );
      });
    return createHash('sha256')
      .update(JSON.stringify({ platform, channelAccountId: channelAccountId ?? null, rows: canonicalRows }))
      .digest('hex');
  }

  async listChannelAccounts(auth: AuthContext): Promise<unknown> {
    if (!hasPermission(auth.role, 'finance:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires finance:read' });
    }
    const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      return tx.channelAccount.findMany({
        where: { organizationId: auth.organizationId, status: { not: 'DISCONNECTED' } },
        select: { id: true, platform: true, accountName: true, defaultLocationId: true, status: true },
        orderBy: { accountName: 'asc' },
      });
    });
    return data;
  }

  async listSettlements(
    auth: AuthContext,
    query?: { page?: number; limit?: number; platform?: string; status?: string; locationId?: string },
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'finance:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires finance:read' });
    }
    try {
      const page = Math.max(1, query?.page ?? 1);
      const limit = Math.min(100, Math.max(1, query?.limit ?? 50));
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        if (query?.locationId) {
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, query.locationId);
        }
        const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
        const allowedIds = query?.locationId
          ? [query.locationId]
          : scope.locationIds === null
            ? null
            : Array.from(scope.locationIds);

        const where: Prisma.MarketplaceSettlementWhereInput = {
          organizationId: auth.organizationId,
          ...(query?.platform ? { platform: query.platform } : {}),
          ...(query?.status ? { status: query.status } : {}),
          ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
        };

        const [total, items] = await Promise.all([
          tx.marketplaceSettlement.count({ where }),
          tx.marketplaceSettlement.findMany({
            where,
            orderBy: { settlementDate: 'desc' },
            skip: (page - 1) * limit,
            take: limit,
            include: { lines: { orderBy: { createdAt: 'asc' } } },
          }),
        ]);
        return { items, meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  private async evaluateSettlementRows(
    tx: Prisma.TransactionClient,
    auth: AuthContext,
    input: {
      platform: string;
      channelAccountId?: string;
      locationId?: string;
      settlementRef: string;
      actualPaidPaise: number;
    },
    rows: SettlementRowInput[],
  ) {
    if (input.locationId) {
      await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, input.locationId);
    }
    const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
    if (scope.scope !== 'ALL_LOCATIONS' && !input.locationId) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Warehouse-restricted users must specify an authorized locationId for settlement operations',
      });
    }

    let multipleActiveAccounts = false;
    if (input.channelAccountId) {
      const acc = await tx.channelAccount.findFirst({
        where: { id: input.channelAccountId, organizationId: auth.organizationId, status: { not: 'DISCONNECTED' } },
        select: { id: true, platform: true },
      });
      if (!acc) {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Active channel account not found' });
      }
      if (acc.platform !== input.platform) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: `Channel account belongs to ${acc.platform}, not ${input.platform}`,
        });
      }
    } else {
      const activeAccounts = await tx.channelAccount.count({
        where: { organizationId: auth.organizationId, platform: input.platform as never, status: { not: 'DISCONNECTED' } },
      });
      multipleActiveAccounts = activeAccounts > 1;
    }

    const fileHash = this.computeSettlementFileHash(input.platform, input.channelAccountId, rows);
    const legacyFileHash = createHash('sha256')
      .update(JSON.stringify({ platform: input.platform, channelAccountId: input.channelAccountId ?? null, rows }))
      .digest('hex');
    const txIds = rows.map((r) => r.transactionId?.trim().toUpperCase()).filter((v): v is string => Boolean(v));
    const [dupRef, dupHash, existingTxLines] = await Promise.all([
      tx.marketplaceSettlement.findUnique({
        where: {
          organizationId_platform_settlementRef: {
            organizationId: auth.organizationId,
            platform: input.platform,
            settlementRef: input.settlementRef.trim(),
          },
        },
        select: { id: true, settlementRef: true },
      }),
      tx.marketplaceSettlement.findFirst({
        where: {
          organizationId: auth.organizationId,
          platform: input.platform,
          fileHash: { in: [fileHash, legacyFileHash] },
        },
        select: { id: true, settlementRef: true },
      }),
      txIds.length > 0
        ? tx.marketplaceSettlementLine.findMany({
            where: {
              organizationId: auth.organizationId,
              transactionId: { in: txIds },
              settlement: {
                platform: input.platform,
                ...(input.channelAccountId
                  ? { OR: [{ channelAccountId: input.channelAccountId }, { channelAccountId: null }] }
                  : {}),
              },
            },
            select: { transactionId: true, settlement: { select: { settlementRef: true } } },
          })
        : Promise.resolve([]),
    ]);
    const dupTxIds = existingTxLines
      .filter((l): l is { transactionId: string; settlement: { settlementRef: string } } => Boolean(l.transactionId))
      .map((l) => ({ transactionId: l.transactionId, settlementRef: l.settlement.settlementRef }));

    const extIds = Array.from(new Set(rows.map((r) => r.externalOrderId)));
    const matchedOrders = await tx.order.findMany({
      where: {
        organizationId: auth.organizationId,
        channelCode: input.platform as never,
        ...(input.channelAccountId ? { channelAccountId: input.channelAccountId } : {}),
        OR: [{ externalOrderId: { in: extIds } }, { orderNumber: { in: extIds } }],
      },
      select: { id: true, externalOrderId: true, orderNumber: true, channelAccountId: true, allocatedLocationId: true },
    });

    const matchesByKey = new Map<string, Array<(typeof matchedOrders)[number]>>();
    for (const o of matchedOrders) {
      if (o.externalOrderId) {
        const list = matchesByKey.get(o.externalOrderId) ?? [];
        list.push(o);
        matchesByKey.set(o.externalOrderId, list);
      }
      if (o.orderNumber !== o.externalOrderId) {
        const list = matchesByKey.get(o.orderNumber) ?? [];
        list.push(o);
        matchesByKey.set(o.orderNumber, list);
      }
    }

    let gross = 0n;
    let comm = 0n;
    let ship = 0n;
    let coll = 0n;
    let ads = 0n;
    let refDed = 0n;
    let tds = 0n;
    let tcs = 0n;
    let other = 0n;
    let netTotal = 0n;
    let matchedCount = 0;
    let unmatchedCount = 0;
    let ambiguousCount = 0;

    const evaluatedLines = rows.map((r) => {
      const g = BigInt(r.grossSalesPaise);
      const c = BigInt(r.commissionPaise);
      const s = BigInt(r.shippingFeePaise);
      const cl = BigInt(r.collectionFeePaise);
      const a = BigInt(r.adsDeductionPaise);
      const rf = BigInt(r.refundDeductionPaise);
      const td = BigInt(r.tdsPaise);
      const tc = BigInt(r.tcsPaise);
      const ot = BigInt(r.otherAdjustmentPaise);
      const net = g - c - s - cl - a - rf - td - tc + ot;

      gross += g;
      comm += c;
      ship += s;
      coll += cl;
      ads += a;
      refDed += rf;
      tds += td;
      tcs += tc;
      other += ot;
      netTotal += net;

      const candidates = matchesByKey.get(r.externalOrderId) ?? [];
      let ordId: string | null = null;
      let matchStatus = 'UNMATCHED';
      let discrepancyReason: string | null = null;

      const cand = candidates[0];
      if (candidates.length === 1 && cand) {
        if (scope.locationIds !== null && (!cand.allocatedLocationId || !scope.locationIds.has(cand.allocatedLocationId))) {
          throw new ForbiddenException({
            errorCode: API_ERROR_CODES.FORBIDDEN,
            message: `Order ${cand.orderNumber} belongs to an unauthorized warehouse`,
          });
        }
        if (input.locationId && cand.allocatedLocationId && cand.allocatedLocationId !== input.locationId) {
          unmatchedCount++;
          matchStatus = 'UNMATCHED';
          discrepancyReason = `Warehouse mismatch: order ${cand.orderNumber} is allocated to a different warehouse than settlement location`;
        } else if (input.channelAccountId && cand.channelAccountId !== input.channelAccountId) {
          unmatchedCount++;
          matchStatus = 'UNMATCHED';
          discrepancyReason = `Seller account mismatch: order ${cand.orderNumber} belongs to a different channel account`;
        } else {
          ordId = cand.id;
          matchStatus = 'MATCHED';
          matchedCount++;
        }
      } else if (candidates.length > 1) {
        ambiguousCount++;
        unmatchedCount++;
        matchStatus = 'UNMATCHED';
        discrepancyReason = `Ambiguous match: ${String(candidates.length)} orders share identifier '${r.externalOrderId}'. Select channel account or resolve manually.`;
      } else {
        unmatchedCount++;
      }

      return {
        transactionId: r.transactionId ?? null,
        externalOrderId: r.externalOrderId,
        orderId: ordId,
        externalSku: r.externalSku ?? null,
        transactionType: r.transactionType ?? 'ORDER',
        grossSalesPaise: g,
        commissionPaise: c,
        shippingFeePaise: s,
        collectionFeePaise: cl,
        adsDeductionPaise: a,
        refundDeductionPaise: rf,
        tdsPaise: td,
        tcsPaise: tc,
        otherAdjustmentPaise: ot,
        netAmountPaise: net,
        matchStatus,
        discrepancyReason,
        originalPayloadJson: r as unknown as Prisma.InputJsonValue,
      };
    });

    const actualPaid = BigInt(input.actualPaidPaise);
    const variance = actualPaid - netTotal;
    return {
      fileHash,
      dupRef,
      dupHash,
      dupTxIds,
      multipleActiveAccounts,
      gross,
      comm,
      ship,
      coll,
      ads,
      refDed,
      tds,
      tcs,
      other,
      netTotal,
      actualPaid,
      variance,
      matchedCount,
      unmatchedCount,
      ambiguousCount,
      evaluatedLines,
    };
  }

  async getSettlementTemplate(
    auth: AuthContext,
    input: { platform: 'AMAZON' | 'FLIPKART' | 'MEESHO'; format: 'csv' | 'xlsx' },
  ): Promise<{
    platform: 'AMAZON' | 'FLIPKART' | 'MEESHO';
    format: 'csv' | 'xlsx';
    fileName: string;
    mimeType: string;
    csv?: string;
    base64Data?: string;
  }> {
    if (!hasPermission(auth.role, 'finance:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires finance:read' });
    }

    const headers = [
      'external_order_id',
      'transaction_id',
      'sku',
      'transaction_type',
      'gross_sales_inr',
      'commission_inr',
      'shipping_fee_inr',
      'collection_fee_inr',
      'ad_deduction_inr',
      'refund_deduction_inr',
      'tcs_inr',
      'tds_inr',
      'other_adjustment_inr',
    ];

    const sampleRow =
      input.platform === 'MEESHO'
        ? [
            'MSH-SUB-9001001',
            'MSH-PAY-3001',
            'SKU-MEESHO-01',
            'ORDER',
            '1180.00',
            '0.00',
            '65.00',
            '0.00',
            '0.00',
            '0.00',
            '10.00',
            '10.00',
            '0.00',
          ]
        : input.platform === 'FLIPKART'
          ? [
              'OD42910000123456',
              'FK-TXN-2001',
              'SKU-FK-01',
              'ORDER',
              '2360.00',
              '236.00',
              '75.00',
              '25.00',
              '0.00',
              '0.00',
              '20.00',
              '20.00',
              '0.00',
            ]
          : [
              '408-1001234-5678901',
              'AMZ-TXN-1001',
              'SKU-AMZ-01',
              'ORDER',
              '3776.85',
              '377.69',
              '80.00',
              '25.00',
              '0.00',
              '0.00',
              '35.97',
              '35.97',
              '0.00',
            ];

    const slug = input.platform.toLowerCase();
    if (input.format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet(`${input.platform} Settlement`);
      ws.addRow(headers);
      ws.addRow(sampleRow.map((cell) => sanitizeSpreadsheetCell(cell)));
      const out = await wb.xlsx.writeBuffer();
      const base64Data = Buffer.from(out).toString('base64');
      return {
        platform: input.platform,
        format: 'xlsx',
        fileName: `sidomni-${slug}-settlement-template.xlsx`,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        base64Data,
      };
    }

    const csv = `${headers.join(',')}\n${sampleRow.map((c) => sanitizeSpreadsheetCell(c)).join(',')}\n`;
    return {
      platform: input.platform,
      format: 'csv',
      fileName: `sidomni-${slug}-settlement-template.csv`,
      mimeType: 'text/csv;charset=utf-8',
      csv,
    };
  }

  async previewSettlement(
    auth: AuthContext,
    input: {
      platform: 'AMAZON' | 'FLIPKART' | 'MEESHO' | 'SHOPIFY' | 'WOOCOMMERCE' | 'CUSTOM_WEB';
      channelAccountId?: string;
      locationId?: string;
      settlementRef: string;
      settlementDate: string;
      actualPaidPaise: number;
      csvText?: string;
      fileName?: string;
      base64Data?: string;
      rows?: SettlementRowInput[];
    },
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'finance:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires finance:read' });
    }
    this.assertCanReconcile(auth);
    const resolvedCsv = await this.resolveSettlementCsvText(input);
    const normalizedInput = { ...input, csvText: resolvedCsv };
    const rows = this.parseSettlementRows(normalizedInput);

    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const lockKey = `${auth.organizationId}:${input.platform}:${input.channelAccountId ?? 'NONE'}`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
        const evalRes = await this.evaluateSettlementRows(tx, auth, normalizedInput, rows);
        const warnings: string[] = [];
        if (evalRes.dupRef) warnings.push(`Duplicate settlement reference '${input.settlementRef}' already exists.`);
        if (evalRes.dupHash) warnings.push(`Identical settlement content already imported under '${evalRes.dupHash.settlementRef}'.`);
        if (evalRes.dupTxIds.length > 0) {
          const firstDup = evalRes.dupTxIds[0];
          warnings.push(
            `${String(evalRes.dupTxIds.length)} transactionId(s) already imported in previous settlement(s) (${firstDup?.transactionId ?? ''} in ${firstDup?.settlementRef ?? ''}).`,
          );
        }
        if (evalRes.multipleActiveAccounts) {
          warnings.push(`Multiple active seller accounts exist for ${input.platform}; select channelAccountId before importing.`);
        }
        if (evalRes.ambiguousCount > 0) warnings.push(`${String(evalRes.ambiguousCount)} row(s) have ambiguous order matches.`);
        if (evalRes.unmatchedCount > 0) warnings.push(`${String(evalRes.unmatchedCount)} row(s) are unmatched.`);

        const isValid =
          !evalRes.dupRef && !evalRes.dupHash && evalRes.dupTxIds.length === 0 && !evalRes.multipleActiveAccounts;
        const previewToken = isValid
          ? this.computeSettlementPreviewToken({
              organizationId: auth.organizationId,
              platform: input.platform,
              channelAccountId: input.channelAccountId,
              locationId: input.locationId,
              settlementRef: input.settlementRef,
              settlementDate: input.settlementDate,
              actualPaidPaise: input.actualPaidPaise,
              fileHash: evalRes.fileHash,
            })
          : null;

        return {
          valid: isValid,
          previewToken,
          warnings,
          summary: {
            rowCount: rows.length,
            matchedCount: evalRes.matchedCount,
            unmatchedCount: evalRes.unmatchedCount,
            ambiguousCount: evalRes.ambiguousCount,
            grossSalesPaise: evalRes.gross,
            commissionPaise: evalRes.comm,
            shippingFeePaise: evalRes.ship,
            collectionFeePaise: evalRes.coll,
            adsDeductionPaise: evalRes.ads,
            refundDeductionPaise: evalRes.refDed,
            tdsPaise: evalRes.tds,
            tcsPaise: evalRes.tcs,
            otherAdjustmentPaise: evalRes.other,
            netSettlementPaise: evalRes.netTotal,
            actualPaidPaise: evalRes.actualPaid,
            variancePaise: evalRes.variance,
          },
          lines: evalRes.evaluatedLines,
        };
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async importSettlement(
    auth: AuthContext,
    input: {
      platform: 'AMAZON' | 'FLIPKART' | 'MEESHO' | 'SHOPIFY' | 'WOOCOMMERCE' | 'CUSTOM_WEB';
      channelAccountId?: string;
      locationId?: string;
      settlementRef: string;
      settlementDate: string;
      actualPaidPaise: number;
      csvText?: string;
      fileName?: string;
      base64Data?: string;
      previewToken?: string;
      rows?: SettlementRowInput[];
      notes?: string;
    },
    correlationId: string,
    options?: { requirePreviewToken?: boolean },
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'finance:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires finance:read' });
    }
    this.assertCanReconcile(auth);
    const resolvedCsv = await this.resolveSettlementCsvText(input);
    const normalizedInput = { ...input, csvText: resolvedCsv };
    const rows = this.parseSettlementRows(normalizedInput);

    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const lockKey = `${auth.organizationId}:${input.platform}:${input.channelAccountId ?? 'NONE'}`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
        const evalRes = await this.evaluateSettlementRows(tx, auth, normalizedInput, rows);
        if (options?.requirePreviewToken || input.previewToken !== undefined) {
          const expectedToken = this.computeSettlementPreviewToken({
            organizationId: auth.organizationId,
            platform: input.platform,
            channelAccountId: input.channelAccountId,
            locationId: input.locationId,
            settlementRef: input.settlementRef,
            settlementDate: input.settlementDate,
            actualPaidPaise: input.actualPaidPaise,
            fileHash: evalRes.fileHash,
          });
          const provided = input.previewToken ?? '';
          const match =
            provided.length === expectedToken.length &&
            timingSafeEqual(Buffer.from(provided), Buffer.from(expectedToken));
          if (!match) {
            throw new BadRequestException({
              errorCode: API_ERROR_CODES.VALIDATION_ERROR,
              message:
                'Settlement preview validation is missing or out of date for this file/configuration. Run Preview & Validate again.',
            });
          }
        }
        if (evalRes.dupRef) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: `Duplicate settlement reference ${input.settlementRef} for ${input.platform}`,
          });
        }
        if (evalRes.dupHash) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: `Duplicate settlement content already imported (${evalRes.dupHash.settlementRef})`,
          });
        }
        if (evalRes.multipleActiveAccounts) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: `Multiple active seller accounts exist for ${input.platform}; select channelAccountId`,
          });
        }
        if (evalRes.dupTxIds.length > 0) {
          const firstDup = evalRes.dupTxIds[0];
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: `Duplicate transactionId '${firstDup?.transactionId ?? ''}' already exists in settlement '${firstDup?.settlementRef ?? ''}' for this account`,
          });
        }

        const status =
          evalRes.unmatchedCount > 0 ? 'PENDING_RECONCILIATION' : evalRes.variance !== 0n ? 'DISCREPANCY' : 'RECONCILED';

        const settlement = await tx.marketplaceSettlement.create({
          data: {
            organizationId: auth.organizationId,
            channelAccountId: input.channelAccountId ?? null,
            locationId: input.locationId ?? null,
            platform: input.platform,
            settlementRef: input.settlementRef.trim(),
            settlementDate: new Date(input.settlementDate),
            grossSalesPaise: evalRes.gross,
            commissionPaise: evalRes.comm,
            shippingFeePaise: evalRes.ship,
            collectionFeePaise: evalRes.coll,
            adsDeductionPaise: evalRes.ads,
            refundDeductionPaise: evalRes.refDed,
            tdsPaise: evalRes.tds,
            tcsPaise: evalRes.tcs,
            otherAdjustmentPaise: evalRes.other,
            netSettlementPaise: evalRes.netTotal,
            actualPaidPaise: evalRes.actualPaid,
            variancePaise: evalRes.variance,
            matchedCount: evalRes.matchedCount,
            unmatchedCount: evalRes.unmatchedCount,
            status,
            fileHash: evalRes.fileHash,
            importedByUserId: auth.userId,
            ...(status === 'RECONCILED' ? { reconciledByUserId: auth.userId, reconciledAt: new Date() } : {}),
            notes: input.notes?.trim() || null,
            lines: { create: evalRes.evaluatedLines },
          },
          include: { lines: true },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'FINANCE_SETTLEMENT_IMPORTED',
            resourceType: 'marketplace_settlement',
            resourceId: settlement.id,
            correlationId,
            metadata: {
              platform: input.platform,
              channelAccountId: input.channelAccountId ?? null,
              locationId: input.locationId ?? null,
              settlementRef: settlement.settlementRef,
              matchedCount: evalRes.matchedCount,
              unmatchedCount: evalRes.unmatchedCount,
              netSettlementPaise: evalRes.netTotal.toString(),
              variancePaise: evalRes.variance.toString(),
            },
          },
        });
        return settlement;
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async resolveSettlementLine(
    auth: AuthContext,
    lineId: string,
    input: { orderId?: string; discrepancyReason?: string },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'finance:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires finance:read' });
    }
    this.assertCanReconcile(auth);
    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const line = await tx.marketplaceSettlementLine.findFirst({
          where: { id: lineId, organizationId: auth.organizationId },
        });
        if (!line) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Settlement line not found' });

        await tx.$queryRaw`
          SELECT id FROM public.marketplace_settlements
          WHERE id = ${line.settlementId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;

        const settlement = await tx.marketplaceSettlement.findFirst({
          where: { id: line.settlementId, organizationId: auth.organizationId },
        });
        if (!settlement) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Settlement not found' });
        const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
        if (!settlement.locationId) {
          if (scope.scope !== 'ALL_LOCATIONS') {
            throw new ForbiddenException({
              errorCode: API_ERROR_CODES.FORBIDDEN,
              message: 'Warehouse-restricted users cannot modify settlements without an assigned warehouse location',
            });
          }
        } else {
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, settlement.locationId);
        }
        if (settlement.status === 'RECONCILED') {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: 'Finalized settlement cannot be modified; use the audited correction workflow',
          });
        }

        if (input.orderId) {
          const ord = await tx.order.findFirst({
            where: { id: input.orderId, organizationId: auth.organizationId },
            select: { id: true, channelCode: true, channelAccountId: true, allocatedLocationId: true },
          });
          if (!ord) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Order not found' });
          if (ord.channelCode !== settlement.platform) {
            throw new BadRequestException({
              errorCode: API_ERROR_CODES.VALIDATION_ERROR,
              message: `Order belongs to ${ord.channelCode}, not ${settlement.platform}`,
            });
          }
          if (settlement.channelAccountId && ord.channelAccountId !== settlement.channelAccountId) {
            throw new BadRequestException({
              errorCode: API_ERROR_CODES.VALIDATION_ERROR,
              message: 'Order belongs to a different seller/channel account than this settlement',
            });
          }
          if (!ord.allocatedLocationId) {
            if (scope.scope !== 'ALL_LOCATIONS') {
              throw new ForbiddenException({
                errorCode: API_ERROR_CODES.FORBIDDEN,
                message: 'Warehouse-restricted users cannot link orders without an assigned warehouse location',
              });
            }
          } else {
            await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, ord.allocatedLocationId);
          }
          if (settlement.locationId && ord.allocatedLocationId !== settlement.locationId) {
            throw new BadRequestException({
              errorCode: API_ERROR_CODES.VALIDATION_ERROR,
              message: 'Order warehouse location does not match settlement warehouse location',
            });
          }
        }

        const updatedLine = await tx.marketplaceSettlementLine.update({
          where: { id: line.id },
          data: {
            orderId: input.orderId ?? line.orderId,
            matchStatus: 'MANUALLY_RECONCILED',
            discrepancyReason: input.discrepancyReason?.trim() || null,
            resolvedByUserId: auth.userId,
            resolvedAt: new Date(),
          },
        });

        const allLines = await tx.marketplaceSettlementLine.findMany({
          where: { settlementId: line.settlementId, organizationId: auth.organizationId },
        });
        const unmatchedCount = allLines.filter((l) => l.matchStatus === 'UNMATCHED').length;
        const matchedCount = allLines.length - unmatchedCount;
        const nextStatus =
          unmatchedCount > 0 ? 'PENDING_RECONCILIATION' : settlement.variancePaise !== 0n ? 'DISCREPANCY' : 'PENDING_RECONCILIATION';

        await tx.marketplaceSettlement.update({
          where: { id: line.settlementId },
          data: { matchedCount, unmatchedCount, status: nextStatus },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'FINANCE_SETTLEMENT_LINE_RESOLVED',
            resourceType: 'marketplace_settlement_line',
            resourceId: line.id,
            correlationId,
            metadata: { settlementId: line.settlementId, orderId: input.orderId ?? null, discrepancyReason: input.discrepancyReason ?? null },
          },
        });
        return updatedLine;
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async reconcileSettlement(
    auth: AuthContext,
    settlementId: string,
    input: { actualPaidPaise?: number; acceptVariance?: boolean; notes?: string },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'finance:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires finance:read' });
    }
    this.assertCanReconcile(auth);
    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM public.marketplace_settlements
          WHERE id = ${settlementId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;
        const s = await tx.marketplaceSettlement.findFirst({
          where: { id: settlementId, organizationId: auth.organizationId },
        });
        if (!s) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Settlement not found' });
        const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
        if (!s.locationId) {
          if (scope.scope !== 'ALL_LOCATIONS') {
            throw new ForbiddenException({
              errorCode: API_ERROR_CODES.FORBIDDEN,
              message: 'Warehouse-restricted users cannot reconcile settlements without an assigned warehouse location',
            });
          }
        } else {
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, s.locationId);
        }
        if (s.status === 'RECONCILED') {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: 'Settlement is already finalized; use the audited correction endpoint to adjust it',
          });
        }
        if (s.unmatchedCount > 0) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: `Cannot reconcile settlement while ${String(s.unmatchedCount)} line(s) remain unmatched`,
          });
        }

        const actualPaid = input.actualPaidPaise !== undefined ? BigInt(input.actualPaidPaise) : s.actualPaidPaise;
        const variance = actualPaid - s.netSettlementPaise;
        if (variance !== 0n && input.acceptVariance !== true) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'Explicit acceptance (acceptVariance: true) is required when reconciling a non-zero settlement variance',
          });
        }
        if (variance !== 0n && !input.notes?.trim()) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'A discrepancy note is required when actualPaidPaise differs from netSettlementPaise',
          });
        }

        const updated = await tx.marketplaceSettlement.update({
          where: { id: s.id },
          data: {
            actualPaidPaise: actualPaid,
            variancePaise: variance,
            acceptedVariancePaise: variance !== 0n ? variance : 0n,
            status: 'RECONCILED',
            reconciledByUserId: auth.userId,
            reconciledAt: new Date(),
            notes: input.notes?.trim() || s.notes,
          },
          include: { lines: true },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'FINANCE_SETTLEMENT_RECONCILED',
            resourceType: 'marketplace_settlement',
            resourceId: s.id,
            correlationId,
            metadata: {
              settlementRef: s.settlementRef,
              actualPaidPaise: actualPaid.toString(),
              variancePaise: variance.toString(),
              acceptedVariancePaise: (variance !== 0n ? variance : 0n).toString(),
            },
          },
        });
        return updated;
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async correctSettlement(
    auth: AuthContext,
    settlementId: string,
    input: { actualPaidPaise: number; reason: string },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'finance:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires finance:read' });
    }
    this.assertCanReconcile(auth);
    if (!input.reason.trim() || input.reason.trim().length < 5) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Correction reason (min 5 chars) is required' });
    }

    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM public.marketplace_settlements
          WHERE id = ${settlementId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;
        const s = await tx.marketplaceSettlement.findFirst({
          where: { id: settlementId, organizationId: auth.organizationId },
        });
        if (!s) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Settlement not found' });
        const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
        if (!s.locationId) {
          if (scope.scope !== 'ALL_LOCATIONS') {
            throw new ForbiddenException({
              errorCode: API_ERROR_CODES.FORBIDDEN,
              message: 'Warehouse-restricted users cannot correct settlements without an assigned warehouse location',
            });
          }
        } else {
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, s.locationId);
        }
        if (s.status !== 'RECONCILED') {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: 'Only finalized (RECONCILED) settlements require the audited correction workflow',
          });
        }

        const nextPaid = BigInt(input.actualPaidPaise);
        const nextVariance = nextPaid - s.netSettlementPaise;
        const updated = await tx.marketplaceSettlement.update({
          where: { id: s.id },
          data: {
            actualPaidPaise: nextPaid,
            variancePaise: nextVariance,
            acceptedVariancePaise: nextVariance,
            correctionCount: { increment: 1 },
            lastCorrectedByUserId: auth.userId,
            lastCorrectedAt: new Date(),
            notes: `${s.notes ? `${s.notes} | ` : ''}[Correction] ${input.reason.trim()}`,
          },
          include: { lines: true },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'FINANCE_SETTLEMENT_CORRECTED',
            resourceType: 'marketplace_settlement',
            resourceId: s.id,
            correlationId,
            metadata: {
              before: {
                actualPaidPaise: s.actualPaidPaise.toString(),
                variancePaise: s.variancePaise.toString(),
              },
              after: {
                actualPaidPaise: nextPaid.toString(),
                variancePaise: nextVariance.toString(),
                reason: input.reason.trim(),
              },
            },
          },
        });
        return updated;
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  private async computeMarketplaceReceivablesInTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
    mktOrders: Array<{ id: string; totalPaise: bigint }>,
    settlementWhere: Prisma.MarketplaceSettlementWhereInput,
  ): Promise<{
    confirmedSettlementReceivablesPaise: bigint;
    estimatedUnsettledOrderReceivablesPaise: bigint;
    marketplaceSettlementReceivablesPaise: bigint;
  }> {
    const mktOrderIds = mktOrders.map((o) => o.id);
    const [pendingSettlements, settledByOrder, refundedByOrder] = await Promise.all([
      tx.marketplaceSettlement.findMany({
        where: { ...settlementWhere, status: { not: 'RECONCILED' } },
        select: { netSettlementPaise: true, actualPaidPaise: true },
      }),
      mktOrderIds.length > 0
        ? tx.marketplaceSettlementLine.groupBy({
            by: ['orderId'],
            where: { organizationId, orderId: { in: mktOrderIds } },
            _sum: { grossSalesPaise: true, refundDeductionPaise: true },
          })
        : Promise.resolve([]),
      mktOrderIds.length > 0
        ? tx.orderReturn.groupBy({
            by: ['orderId'],
            where: { organizationId, orderId: { in: mktOrderIds }, status: 'REFUNDED' },
            _sum: { refundAmountPaise: true },
          })
        : Promise.resolve([]),
    ]);

    const settledGrossMap = new Map(
      settledByOrder.filter((r) => r.orderId).map((r) => [r.orderId as string, r._sum.grossSalesPaise ?? 0n]),
    );
    const settledRefundMap = new Map(
      settledByOrder.filter((r) => r.orderId).map((r) => [r.orderId as string, r._sum.refundDeductionPaise ?? 0n]),
    );
    const refundedOrderMap = new Map(refundedByOrder.map((r) => [r.orderId, r._sum.refundAmountPaise ?? 0n]));

    let estimatedUnsettledOrderReceivablesPaise = 0n;
    for (const mo of mktOrders) {
      const settledGross = settledGrossMap.get(mo.id) ?? 0n;
      const settledRefund = settledRefundMap.get(mo.id) ?? 0n;
      const refundedTotal = refundedOrderMap.get(mo.id) ?? 0n;
      const unsettledRefundDeduction = refundedTotal > settledRefund ? refundedTotal - settledRefund : 0n;
      const covered = settledGross + unsettledRefundDeduction;
      if (mo.totalPaise > covered) {
        estimatedUnsettledOrderReceivablesPaise += mo.totalPaise - covered;
      }
    }

    const confirmedSettlementReceivablesPaise = pendingSettlements.reduce(
      (acc, s) => acc + (s.netSettlementPaise > s.actualPaidPaise ? s.netSettlementPaise - s.actualPaidPaise : 0n),
      0n,
    );

    return {
      confirmedSettlementReceivablesPaise,
      estimatedUnsettledOrderReceivablesPaise,
      marketplaceSettlementReceivablesPaise:
        confirmedSettlementReceivablesPaise + estimatedUnsettledOrderReceivablesPaise,
    };
  }

  private async getAuthorizedSupplierInvoiceWhere(
    tx: Prisma.TransactionClient,
    organizationId: string,
    allowedIds: string[] | null,
  ): Promise<Prisma.SupplierInvoiceWhereInput | null> {
    if (allowedIds === null) return null;
    const [pos, grns] = await Promise.all([
      tx.purchaseOrder.findMany({
        where: { organizationId, locationId: { in: allowedIds } },
        select: { id: true },
      }),
      tx.goodsReceiptNote.findMany({
        where: { organizationId, locationId: { in: allowedIds } },
        select: { id: true },
      }),
    ]);
    return {
      OR: [
        { purchaseOrderId: { in: pos.map((p) => p.id) } },
        { grnId: { in: grns.map((g) => g.id) } },
      ],
    };
  }

  async getFinancialOverview(
    auth: AuthContext,
    filters: { from?: string; to?: string; channelCode?: string; locationId?: string; page?: number; limit?: number },
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'finance:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires finance:read' });
    }
    try {
      const page = Math.max(1, filters.page ?? 1);
      const limit = Math.min(100, Math.max(1, filters.limit ?? 50));
      const fromDate = parseIstDateBoundary(filters.from, false);
      const toDate = parseIstDateBoundary(filters.to, true);

      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        if (filters.locationId) {
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, filters.locationId);
        }
        const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
        const allowedIds = filters.locationId
          ? [filters.locationId]
          : scope.locationIds === null
            ? null
            : Array.from(scope.locationIds);

        const createdDateFilter =
          fromDate || toDate ? { ...(fromDate ? { gte: fromDate } : {}), ...(toDate ? { lte: toDate } : {}) } : undefined;

        const orderWhere: Prisma.OrderWhereInput = {
          organizationId: auth.organizationId,
          status: { not: 'CANCELLED' },
          ...(filters.channelCode ? { channelCode: filters.channelCode as never } : {}),
          ...(allowedIds !== null ? { allocatedLocationId: { in: allowedIds } } : {}),
          ...(createdDateFilter ? { createdAt: createdDateFilter } : {}),
        };

        const nonMktOrderWhere: Prisma.OrderWhereInput = {
          ...orderWhere,
          sourceType: { not: 'MARKETPLACE' },
        };

        const invoiceWhere: Prisma.InvoiceWhereInput = {
          organizationId: auth.organizationId,
          status: 'ISSUED',
          documentType: 'CREDIT_NOTE',
          ...(createdDateFilter ? { issuedAt: createdDateFilter } : {}),
          order: {
            ...(filters.channelCode ? { channelCode: filters.channelCode as never } : {}),
            ...(allowedIds !== null ? { allocatedLocationId: { in: allowedIds } } : {}),
          },
        };

        const posPaymentWhere: Prisma.PosPaymentWhereInput = {
          organizationId: auth.organizationId,
          ...(createdDateFilter ? { createdAt: createdDateFilter } : {}),
          ...(allowedIds !== null ? { session: { locationId: { in: allowedIds } } } : {}),
        };

        const authSupInvScope = await this.getAuthorizedSupplierInvoiceWhere(tx, auth.organizationId, allowedIds);

        const supInvWhere: Prisma.SupplierInvoiceWhereInput = {
          organizationId: auth.organizationId,
          status: { not: 'CANCELLED' },
          ...(createdDateFilter ? { invoiceDate: createdDateFilter } : {}),
          ...(authSupInvScope ?? {}),
        };

        const supPayWhere: Prisma.SupplierPaymentWhereInput = {
          organizationId: auth.organizationId,
          ...(createdDateFilter ? { paidAt: createdDateFilter } : {}),
          ...(authSupInvScope ? { supplierInvoice: authSupInvScope } : {}),
        };

        const returnWhere: Prisma.OrderReturnWhereInput = {
          organizationId: auth.organizationId,
          refundedAt: createdDateFilter ?? { not: null },
          order: {
            ...(filters.channelCode ? { channelCode: filters.channelCode as never } : {}),
            ...(allowedIds !== null ? { allocatedLocationId: { in: allowedIds } } : {}),
          },
        };

        const settlementWhere: Prisma.MarketplaceSettlementWhereInput = {
          organizationId: auth.organizationId,
          ...(filters.channelCode ? { platform: filters.channelCode } : {}),
          ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
          ...(createdDateFilter ? { settlementDate: createdDateFilter } : {}),
        };

        const [
          orderAgg,
          nonMktOrderAgg,
          mktOrders,
          cnAgg,
          posPayAgg,
          supInvAgg,
          returnAgg,
          settlementAgg,
          salesRegister,
          salesCount,
          purchaseRegister,
          purchaseCount,
          supplierPayments,
          settlements,
        ] = await Promise.all([
          tx.order.aggregate({
            where: orderWhere,
            _sum: { totalPaise: true, subtotalPaise: true, discountPaise: true, taxPaise: true },
            _count: { _all: true },
          }),
          tx.order.aggregate({ where: nonMktOrderWhere, _sum: { totalPaise: true } }),
          tx.order.findMany({
            where: { ...orderWhere, sourceType: 'MARKETPLACE' },
            select: { id: true, totalPaise: true },
          }),
          tx.invoice.aggregate({ where: invoiceWhere, _sum: { totalPaise: true } }),
          filters.channelCode && filters.channelCode !== 'LOCAL_SHOP'
            ? Promise.resolve({ _sum: { amountPaise: 0n } })
            : tx.posPayment.aggregate({ where: posPaymentWhere, _sum: { amountPaise: true } }),
          tx.supplierInvoice.aggregate({ where: supInvWhere, _sum: { totalPaise: true, paidPaise: true } }),
          tx.orderReturn.aggregate({ where: returnWhere, _sum: { refundAmountPaise: true } }),
          tx.marketplaceSettlement.aggregate({
            where: settlementWhere,
            _sum: {
              actualPaidPaise: true,
              netSettlementPaise: true,
              commissionPaise: true,
              shippingFeePaise: true,
              collectionFeePaise: true,
              adsDeductionPaise: true,
            },
          }),
          tx.order.findMany({
            where: orderWhere,
            orderBy: { createdAt: 'desc' },
            skip: (page - 1) * limit,
            take: limit,
          }),
          tx.order.count({ where: orderWhere }),
          tx.supplierInvoice.findMany({
            where: supInvWhere,
            include: { supplier: { select: { id: true, code: true, name: true } } },
            orderBy: { invoiceDate: 'desc' },
            skip: (page - 1) * limit,
            take: limit,
          }),
          tx.supplierInvoice.count({ where: supInvWhere }),
          tx.supplierPayment.findMany({
            where: supPayWhere,
            include: { supplier: { select: { id: true, code: true, name: true } } },
            orderBy: { paidAt: 'desc' },
            take: limit,
          }),
          tx.marketplaceSettlement.findMany({
            where: settlementWhere,
            orderBy: { settlementDate: 'desc' },
            take: limit,
          }),
        ]);

        const grossSalesPaise = orderAgg._sum.totalPaise ?? 0n;
        const taxableSalesPaise = (orderAgg._sum.subtotalPaise ?? 0n) - (orderAgg._sum.discountPaise ?? 0n);
        const gstTaxPaise = orderAgg._sum.taxPaise ?? 0n;
        const nonMktSalesPaise = nonMktOrderAgg._sum.totalPaise ?? 0n;
        const posReceivedPaise = posPayAgg._sum.amountPaise ?? 0n;
        const marketplaceSettledPaise = settlementAgg._sum.actualPaidPaise ?? 0n;
        const receivedPaymentsPaise = posReceivedPaise + marketplaceSettledPaise;

        // Customer receivables apply strictly to non-marketplace orders minus direct/POS payments
        const customerReceivablesPaise = nonMktSalesPaise > posReceivedPaise ? nonMktSalesPaise - posReceivedPaise : 0n;
        const {
          confirmedSettlementReceivablesPaise,
          estimatedUnsettledOrderReceivablesPaise,
          marketplaceSettlementReceivablesPaise,
        } = await this.computeMarketplaceReceivablesInTx(tx, auth.organizationId, mktOrders, settlementWhere);

        const supplierTotalInvoicedPaise = supInvAgg._sum.totalPaise ?? 0n;
        const supplierPaidPaise = supInvAgg._sum.paidPaise ?? 0n;
        const supplierPayablesPaise = supplierTotalInvoicedPaise - supplierPaidPaise;
        const creditNotesPaise = cnAgg._sum.totalPaise ?? 0n;
        const refundsTotalPaise = returnAgg._sum.refundAmountPaise ?? 0n;
        const marketplaceFeesPaise =
          (settlementAgg._sum.commissionPaise ?? 0n) +
          (settlementAgg._sum.shippingFeePaise ?? 0n) +
          (settlementAgg._sum.collectionFeePaise ?? 0n) +
          (settlementAgg._sum.adsDeductionPaise ?? 0n);

        return {
          disclaimer: 'Operational financial reporting module; not a full statutory accounting ledger.',
          summary: {
            totalOrders: orderAgg._count._all,
            grossSalesPaise,
            taxableSalesPaise,
            gstTaxPaise,
            posReceivedPaise,
            marketplaceSettledPaise,
            receivedPaymentsPaise,
            customerReceivablesPaise,
            confirmedSettlementReceivablesPaise,
            estimatedUnsettledOrderReceivablesPaise,
            marketplaceSettlementReceivablesPaise,
            supplierTotalInvoicedPaise,
            supplierPaidPaise,
            supplierPayablesPaise,
            creditNotesPaise,
            refundsTotalPaise,
            marketplaceFeesPaise,
          },
          pagination: {
            page,
            limit,
            salesTotal: salesCount,
            purchasesTotal: purchaseCount,
          },
          salesRegister,
          purchaseRegister,
          supplierPayments,
          settlements,
        };
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async getGstReport(
    auth: AuthContext,
    filters: { financialYear?: string; month?: string; locationId?: string },
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'finance:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires finance:read' });
    }
    const fy = filters.financialYear?.trim() || getIndianFinancialYear();
    const monthNum = filters.month ? Number(filters.month) : null;
    const bounds = getIndianFinancialYearBounds(fy, monthNum);

    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        if (filters.locationId) {
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, filters.locationId);
        }
        const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
        const allowedIds = filters.locationId
          ? [filters.locationId]
          : scope.locationIds === null
            ? null
            : Array.from(scope.locationIds);

        const authSupInvScope = await this.getAuthorizedSupplierInvoiceWhere(tx, auth.organizationId, allowedIds);

        const [invoices, supInvAgg, settAgg] = await Promise.all([
          tx.invoice.findMany({
            where: {
              organizationId: auth.organizationId,
              financialYear: fy,
              status: 'ISSUED',
              issuedAt: bounds,
              ...(allowedIds !== null ? { order: { allocatedLocationId: { in: allowedIds } } } : {}),
            },
            orderBy: { issuedAt: 'asc' },
          }),
          tx.supplierInvoice.aggregate({
            where: {
              organizationId: auth.organizationId,
              status: { not: 'CANCELLED' },
              invoiceDate: bounds,
              ...(authSupInvScope ?? {}),
            },
            _sum: { taxPaise: true },
          }),
          tx.marketplaceSettlement.aggregate({
            where: {
              organizationId: auth.organizationId,
              settlementDate: bounds,
              ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
            },
            _sum: { tcsPaise: true, tdsPaise: true },
          }),
        ]);

        let outTaxable = 0n;
        let outCgst = 0n;
        let outSgst = 0n;
        let outIgst = 0n;
        let cnTaxable = 0n;
        let cnTax = 0n;

        const hsnMap = new Map<string, { hsnCode: string; taxablePaise: bigint; cgstPaise: bigint; sgstPaise: bigint; igstPaise: bigint }>();
        const rateMap = new Map<number, { gstRateBps: number; taxablePaise: bigint; totalTaxPaise: bigint }>();

        for (const inv of invoices) {
          const sign = inv.documentType === 'CREDIT_NOTE' ? -1n : 1n;
          const taxable = inv.subtotalPaise - inv.discountPaise;
          if (inv.documentType === 'CREDIT_NOTE') {
            cnTaxable += taxable;
            cnTax += inv.cgstPaise + inv.sgstPaise + inv.igstPaise;
          } else {
            outTaxable += taxable;
            outCgst += inv.cgstPaise;
            outSgst += inv.sgstPaise;
            outIgst += inv.igstPaise;
          }

          const items = Array.isArray(inv.itemsSnapshotJson)
            ? (inv.itemsSnapshotJson as Array<{
                hsnCode?: string | null;
                gstRateBps?: number;
                taxablePaise?: string;
                cgstPaise?: string;
                sgstPaise?: string;
                igstPaise?: string;
              }>)
            : [];
          for (const it of items) {
            const hsn = (it.hsnCode ?? 'UNSPECIFIED').trim() || 'UNSPECIFIED';
            const t = BigInt(it.taxablePaise ?? '0') * sign;
            const cg = BigInt(it.cgstPaise ?? '0') * sign;
            const sg = BigInt(it.sgstPaise ?? '0') * sign;
            const ig = BigInt(it.igstPaise ?? '0') * sign;
            const prevH = hsnMap.get(hsn) ?? { hsnCode: hsn, taxablePaise: 0n, cgstPaise: 0n, sgstPaise: 0n, igstPaise: 0n };
            prevH.taxablePaise += t;
            prevH.cgstPaise += cg;
            prevH.sgstPaise += sg;
            prevH.igstPaise += ig;
            hsnMap.set(hsn, prevH);

            const rate = it.gstRateBps ?? 0;
            const prevR = rateMap.get(rate) ?? { gstRateBps: rate, taxablePaise: 0n, totalTaxPaise: 0n };
            prevR.taxablePaise += t;
            prevR.totalTaxPaise += cg + sg + ig;
            rateMap.set(rate, prevR);
          }
        }

        const recordedPurchaseTaxPaise = supInvAgg._sum.taxPaise ?? 0n;
        const tcsPaise = settAgg._sum.tcsPaise ?? 0n;
        const tdsPaise = settAgg._sum.tdsPaise ?? 0n;
        const netOutputTaxPaise = outCgst + outSgst + outIgst - cnTax;

        return {
          financialYear: fy,
          month: monthNum,
          inputTaxCreditDisclaimer:
            'Recorded purchase GST reflects supplier invoices in SidOmni; eligible Input Tax Credit (ITC) must be verified against GSTR-2B before statutory filing.',
          summary: {
            outputTaxablePaise: outTaxable,
            outputCgstPaise: outCgst,
            outputSgstPaise: outSgst,
            outputIgstPaise: outIgst,
            creditNoteTaxablePaise: cnTaxable,
            creditNoteTaxPaise: cnTax,
            netOutputTaxablePaise: outTaxable - cnTaxable,
            netOutputTaxPaise,
            inputPurchaseTaxPaise: recordedPurchaseTaxPaise,
            recordedPurchaseTaxPaise,
            tcsPaise,
            tdsPaise,
            invoiceCount: invoices.filter((i) => i.documentType === 'TAX_INVOICE').length,
            creditNoteCount: invoices.filter((i) => i.documentType === 'CREDIT_NOTE').length,
          },
          hsnSummary: Array.from(hsnMap.values()),
          rateSummary: Array.from(rateMap.values()),
        };
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async exportGstCsv(auth: AuthContext, filters: { financialYear?: string; month?: string; locationId?: string }): Promise<string> {
    if (!hasPermission(auth.role, 'export:financial')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires export:financial' });
    }
    const report = (await this.getGstReport(auth, filters)) as {
      hsnSummary: Array<{ hsnCode: string; taxablePaise: string; cgstPaise: string; sgstPaise: string; igstPaise: string }>;
    };
    const header = ['HSN Code', 'Taxable (INR)', 'CGST (INR)', 'SGST (INR)', 'IGST (INR)'].join(',');
    const lines = report.hsnSummary.map((h) =>
      [
        sanitizeSpreadsheetCell(h.hsnCode),
        (Number(h.taxablePaise) / 100).toFixed(2),
        (Number(h.cgstPaise) / 100).toFixed(2),
        (Number(h.sgstPaise) / 100).toFixed(2),
        (Number(h.igstPaise) / 100).toFixed(2),
      ].join(','),
    );
    return [header, ...lines].join('\n');
  }

  async getAnalytics(
    auth: AuthContext,
    filters: { from?: string; to?: string; channelCode?: string; locationId?: string },
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'finance:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires finance:read' });
    }
    try {
      const fromDate = parseIstDateBoundary(filters.from, false);
      const toDate = parseIstDateBoundary(filters.to, true);
      const createdDateFilter =
        fromDate || toDate ? { ...(fromDate ? { gte: fromDate } : {}), ...(toDate ? { lte: toDate } : {}) } : undefined;

      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        if (filters.locationId) {
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, filters.locationId);
        }
        const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
        const allowedIds = filters.locationId
          ? [filters.locationId]
          : scope.locationIds === null
            ? null
            : Array.from(scope.locationIds);

        const orderWhere: Prisma.OrderWhereInput = {
          organizationId: auth.organizationId,
          status: { not: 'CANCELLED' },
          ...(filters.channelCode ? { channelCode: filters.channelCode as never } : {}),
          ...(allowedIds !== null ? { allocatedLocationId: { in: allowedIds } } : {}),
          ...(createdDateFilter ? { createdAt: createdDateFilter } : {}),
        };

        const settlementWhereAn: Prisma.MarketplaceSettlementWhereInput = {
          organizationId: auth.organizationId,
          ...(filters.channelCode ? { platform: filters.channelCode } : {}),
          ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
          ...(createdDateFilter ? { settlementDate: createdDateFilter } : {}),
        };

        const [orders, returns, settlements, balances, inboundMovements, posOrders, posPayments] =
          await Promise.all([
            tx.order.findMany({
              where: orderWhere,
              select: {
                id: true,
                sourceType: true,
                channelCode: true,
                subtotalPaise: true,
                discountPaise: true,
                totalPaise: true,
                createdAt: true,
                items: {
                  select: {
                    skuSnapshot: true,
                    productNameSnapshot: true,
                    quantity: true,
                    cancelledQty: true,
                    taxablePaise: true,
                  },
                },
              },
            }),
            tx.orderReturn.findMany({
              where: {
                organizationId: auth.organizationId,
                status: { not: 'REJECTED' },
                ...(createdDateFilter
                  ? {
                      OR: [
                        { status: 'REFUNDED', refundedAt: createdDateFilter },
                        { status: { not: 'REFUNDED' }, createdAt: createdDateFilter },
                      ],
                    }
                  : {}),
                order: {
                  ...(filters.channelCode ? { channelCode: filters.channelCode as never } : {}),
                  ...(allowedIds !== null ? { allocatedLocationId: { in: allowedIds } } : {}),
                },
              },
              select: {
                id: true,
                orderId: true,
                status: true,
                returnType: true,
                refundAmountPaise: true,
                order: { select: { subtotalPaise: true, discountPaise: true, totalPaise: true } },
                items: {
                  select: {
                    id: true,
                    variantId: true,
                    quantity: true,
                    restockQty: true,
                    damagedQty: true,
                    orderItem: {
                      select: {
                        quantity: true,
                        taxablePaise: true,
                        lineTotalPaise: true,
                        componentSnapshotsJson: true,
                      },
                    },
                  },
                },
              },
            }),
            tx.marketplaceSettlement.findMany({
              where: settlementWhereAn,
              select: {
                status: true,
                netSettlementPaise: true,
                actualPaidPaise: true,
                commissionPaise: true,
                shippingFeePaise: true,
                collectionFeePaise: true,
                adsDeductionPaise: true,
              },
            }),
            tx.inventoryBalance.findMany({
              where: {
                organizationId: auth.organizationId,
                ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
              },
              select: {
                variantId: true,
                locationId: true,
                physicalQty: true,
                reservedQty: true,
                damagedQty: true,
                totalValuePaise: true,
                updatedAt: true,
              },
            }),
            tx.inventoryMovement.findMany({
              where: {
                organizationId: auth.organizationId,
                movementType: { in: ['OPENING_STOCK', 'STOCK_RECEIPT', 'TRANSFER_RECEIPT', 'POSITIVE_ADJUSTMENT'] },
                quantityDelta: { gt: 0 },
                ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
              },
              orderBy: { createdAt: 'desc' },
              select: { variantId: true, locationId: true, quantityDelta: true, createdAt: true },
            }),
            tx.purchaseOrder.findMany({
              where: {
                organizationId: auth.organizationId,
                status: { not: 'CANCELLED' },
                ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
                ...(createdDateFilter ? { createdAt: createdDateFilter } : {}),
              },
              select: {
                supplierId: true,
                status: true,
                totalPaise: true,
                supplier: { select: { name: true } },
              },
            }),
            tx.posPayment.count({
              where: {
                organizationId: auth.organizationId,
                ...(createdDateFilter ? { createdAt: createdDateFilter } : {}),
                ...(allowedIds !== null ? { session: { locationId: { in: allowedIds } } } : {}),
              },
            }),
          ]);

        const orderIdsList = orders.map((o) => o.id);
        const returnIdsList = returns.map((r) => r.id);
        const [issueMovements, restockMovements] = await Promise.all([
          orderIdsList.length > 0
            ? tx.inventoryMovement.findMany({
                where: {
                  organizationId: auth.organizationId,
                  movementType: 'STOCK_ISSUE',
                  referenceId: { in: orderIdsList },
                  ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
                },
                select: { referenceId: true, totalCostPaise: true },
              })
            : Promise.resolve([]),
          returnIdsList.length > 0
            ? tx.inventoryMovement.findMany({
                where: {
                  organizationId: auth.organizationId,
                  movementType: 'STOCK_RECEIPT',
                  referenceType: 'order_return',
                  referenceId: { in: returnIdsList },
                  ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
                },
                select: { idempotencyKey: true, referenceId: true, variantId: true, totalCostPaise: true },
              })
            : Promise.resolve([]),
        ]);

        const orderIds = new Set(orders.map((o) => o.id));
        const returnIds = new Set(returns.map((r) => r.id));
        const totalSalesIncTaxPaise = orders.reduce((acc, o) => acc + o.totalPaise, 0n);
        const totalSalesExTaxPaise = orders.reduce((acc, o) => acc + (o.subtotalPaise - o.discountPaise), 0n);

        // Separate completed financial refund adjustments (REFUNDED) from pending return requests
        const completedRefundReturns = returns.filter((r) => r.status === 'REFUNDED');
        const pendingReturns = returns.filter((r) => r.status !== 'REFUNDED');
        const pendingRefundAmountPaise = pendingReturns.reduce((acc, r) => acc + r.refundAmountPaise, 0n);

        // Compute tax-exclusive refund adjustment from actual returned line items & their GST rates
        const returnRefundExTaxPaise = completedRefundReturns.reduce((acc, r) => {
          let lineTaxableSum = 0n;
          let lineTotalSum = 0n;
          for (const ri of r.items) {
            const oiQty = BigInt(Math.max(1, ri.orderItem.quantity));
            const rQty = BigInt(ri.quantity);
            lineTaxableSum += (ri.orderItem.taxablePaise * rQty) / oiQty;
            lineTotalSum += (ri.orderItem.lineTotalPaise * rQty) / oiQty;
          }
          if (lineTotalSum > 0n) {
            return acc + (r.refundAmountPaise * lineTaxableSum) / lineTotalSum;
          }
          const ordTaxable = r.order.subtotalPaise - r.order.discountPaise;
          if (r.order.totalPaise > 0n && ordTaxable >= 0n) {
            return acc + (r.refundAmountPaise * ordTaxable) / r.order.totalPaise;
          }
          return acc + r.refundAmountPaise;
        }, 0n);
        const netSalesPaise = totalSalesExTaxPaise > returnRefundExTaxPaise ? totalSalesExTaxPaise - returnRefundExTaxPaise : 0n;

        const issuedCogsPaise = issueMovements
          .filter((m) => m.referenceId && orderIds.has(m.referenceId))
          .reduce((acc, m) => acc + (m.totalCostPaise < 0n ? -m.totalCostPaise : m.totalCostPaise), 0n);
        // Attribute restocked COGS strictly per return-item & component (via deterministic ret-rcpt idempotencyKey)
        const receiptByIdempotencyKey = new Map<string, bigint>();
        const receiptByReturnVariantPool = new Map<string, bigint>();
        const receiptByReturn = new Map<string, bigint>();
        for (const m of restockMovements) {
          if (m.referenceId && returnIds.has(m.referenceId)) {
            const cost = m.totalCostPaise < 0n ? -m.totalCostPaise : m.totalCostPaise;
            receiptByIdempotencyKey.set(m.idempotencyKey, cost);
            const rvKey = `${m.referenceId}:${m.variantId}`;
            receiptByReturnVariantPool.set(rvKey, (receiptByReturnVariantPool.get(rvKey) ?? 0n) + cost);
            receiptByReturn.set(m.referenceId, (receiptByReturn.get(m.referenceId) ?? 0n) + cost);
          }
        }
        let restockedCogsPaise = 0n;
        for (const r of returns) {
          const totalRcpt = receiptByReturn.get(r.id) ?? 0n;
          if (totalRcpt === 0n) continue;
          let attributedRcpt = 0n;
          let fallbackRestock = 0;
          let fallbackDamaged = 0;
          for (const ri of r.items) {
            const totalIn = ri.restockQty + ri.damagedQty;
            if (totalIn <= 0) continue;

            const comps = Array.isArray(ri.orderItem.componentSnapshotsJson)
              ? (ri.orderItem.componentSnapshotsJson as Array<{ componentVariantId?: string; variantId?: string }>)
              : [];
            const compVarIds = comps
              .map((c) => c.componentVariantId ?? c.variantId)
              .filter((v): v is string => Boolean(v));
            const targetVarIds = compVarIds.length > 0 ? compVarIds : [ri.variantId];

            let matchedByKey = false;
            for (const cVarId of targetVarIds) {
              const exactKey = deriveSubKey('ret-rcpt', r.id, ri.id, cVarId);
              const exactCost = receiptByIdempotencyKey.get(exactKey);
              if (exactCost !== undefined) {
                matchedByKey = true;
                attributedRcpt += exactCost;
                restockedCogsPaise += (exactCost * BigInt(ri.restockQty)) / BigInt(totalIn);
                const poolKey = `${r.id}:${cVarId}`;
                const curPool = receiptByReturnVariantPool.get(poolKey) ?? 0n;
                receiptByReturnVariantPool.set(poolKey, curPool > exactCost ? curPool - exactCost : 0n);
              }
            }

            if (!matchedByKey) {
              const poolKey = `${r.id}:${ri.variantId}`;
              const poolCost = receiptByReturnVariantPool.get(poolKey) ?? 0n;
              if (poolCost > 0n) {
                receiptByReturnVariantPool.set(poolKey, 0n);
                attributedRcpt += poolCost;
                restockedCogsPaise += (poolCost * BigInt(ri.restockQty)) / BigInt(totalIn);
              } else {
                fallbackRestock += ri.restockQty;
                fallbackDamaged += ri.damagedQty;
              }
            }
          }
          const unattributed = totalRcpt > attributedRcpt ? totalRcpt - attributedRcpt : 0n;
          const fallbackIn = fallbackRestock + fallbackDamaged;
          if (unattributed > 0n && fallbackIn > 0) {
            restockedCogsPaise += (unattributed * BigInt(fallbackRestock)) / BigInt(fallbackIn);
          }
        }
        const historicalCogsPaise = issuedCogsPaise > restockedCogsPaise ? issuedCogsPaise - restockedCogsPaise : 0n;

        const grossProfitPaise = netSalesPaise - historicalCogsPaise;
        const marketplaceFeesPaise = settlements.reduce(
          (acc, s) => acc + s.commissionPaise + s.shippingFeePaise + s.collectionFeePaise + s.adsDeductionPaise,
          0n,
        );
        const contributionMarginPaise = grossProfitPaise - marketplaceFeesPaise;

        const rtoCount = returns.filter((r) => r.returnType === 'RTO').length;
        const orderPopCount = orders.length;
        const returnRatePct = orderPopCount > 0 ? Number(((returns.length * 100) / orderPopCount).toFixed(2)) : 0;
        const rtoRatePct = orderPopCount > 0 ? Number(((rtoCount * 100) / orderPopCount).toFixed(2)) : 0;

        const {
          confirmedSettlementReceivablesPaise,
          estimatedUnsettledOrderReceivablesPaise,
          marketplaceSettlementReceivablesPaise,
        } = await this.computeMarketplaceReceivablesInTx(
          tx,
          auth.organizationId,
          orders.filter((o) => o.sourceType === 'MARKETPLACE').map((o) => ({ id: o.id, totalPaise: o.totalPaise })),
          settlementWhereAn,
        );
        const pendingSettlementsPaise = confirmedSettlementReceivablesPaise;

        const inventoryValuationPaise = balances.reduce((acc, b) => acc + b.totalValuePaise, 0n);

        const channelMap = new Map<string, { channelCode: string; orderCount: number; salesPaise: bigint }>();
        const skuMap = new Map<string, { sku: string; name: string; qtySold: number; revenuePaise: bigint }>();
        for (const o of orders) {
          const c = channelMap.get(o.channelCode) ?? { channelCode: o.channelCode, orderCount: 0, salesPaise: 0n };
          c.orderCount++;
          c.salesPaise += o.subtotalPaise - o.discountPaise;
          channelMap.set(o.channelCode, c);
          for (const it of o.items) {
            const s = skuMap.get(it.skuSnapshot) ?? {
              sku: it.skuSnapshot,
              name: it.productNameSnapshot,
              qtySold: 0,
              revenuePaise: 0n,
            };
            s.qtySold += it.quantity - it.cancelledQty;
            s.revenuePaise += it.taxablePaise;
            skuMap.set(it.skuSnapshot, s);
          }
        }

        const fastMovingSkus = Array.from(skuMap.values()).sort((a, b) => b.qtySold - a.qtySold).slice(0, 10);

        // Reliable FIFO-layer stock ageing from inbound movement history
        const inboundByKey = new Map<string, Array<{ qty: number; createdAt: Date }>>();
        for (const m of inboundMovements) {
          const key = `${m.variantId}:${m.locationId}`;
          const list = inboundByKey.get(key) ?? [];
          list.push({ qty: m.quantityDelta, createdAt: m.createdAt });
          inboundByKey.set(key, list);
        }

        const nowMs = Date.now();
        const ageing = { days0to30: 0, days31to60: 0, days61to90: 0, days90Plus: 0 };
        for (const b of balances) {
          if (b.physicalQty <= 0) continue;
          let remaining = b.physicalQty;
          const layers = inboundByKey.get(`${b.variantId}:${b.locationId}`) ?? [];
          for (const layer of layers) {
            if (remaining <= 0) break;
            const alloc = Math.min(remaining, layer.qty);
            const ageDays = Math.floor((nowMs - layer.createdAt.getTime()) / 86_400_000);
            if (ageDays <= 30) ageing.days0to30 += alloc;
            else if (ageDays <= 60) ageing.days31to60 += alloc;
            else if (ageDays <= 90) ageing.days61to90 += alloc;
            else ageing.days90Plus += alloc;
            remaining -= alloc;
          }
          if (remaining > 0) {
            const fallbackDays = Math.floor((nowMs - b.updatedAt.getTime()) / 86_400_000);
            if (fallbackDays <= 30) ageing.days0to30 += remaining;
            else if (fallbackDays <= 60) ageing.days31to60 += remaining;
            else if (fallbackDays <= 90) ageing.days61to90 += remaining;
            else ageing.days90Plus += remaining;
          }
        }

        const supPerfMap = new Map<string, { supplierName: string; poCount: number; receivedCount: number; totalSpendPaise: bigint }>();
        for (const po of posOrders) {
          const prev = supPerfMap.get(po.supplierId) ?? {
            supplierName: po.supplier.name,
            poCount: 0,
            receivedCount: 0,
            totalSpendPaise: 0n,
          };
          prev.poCount++;
          if (po.status === 'RECEIVED') prev.receivedCount++;
          prev.totalSpendPaise += po.totalPaise;
          supPerfMap.set(po.supplierId, prev);
        }

        const orgSettings = await tx.organizationSettings.findUnique({
          where: { organizationId: auth.organizationId },
          select: {
            lowStockThresholdDefault: true,
            notifyLowStock: true,
            notifyReservationExpiry: true,
            notifyChannelSyncFailure: true,
          },
        });
        const lowThreshold = orgSettings?.lowStockThresholdDefault ?? 5;
        const lowStockCount = balances.filter((b) => {
          const available = Math.max(0, b.physicalQty - b.reservedQty - b.damagedQty);
          return available <= lowThreshold;
        }).length;

        const dailyMap = new Map<string, { date: string; salesPaise: bigint; orderCount: number }>();
        for (const o of orders) {
          const dayKey = o.createdAt.toISOString().slice(0, 10);
          const prev = dailyMap.get(dayKey) ?? { date: dayKey, salesPaise: 0n, orderCount: 0 };
          prev.salesPaise += o.totalPaise;
          prev.orderCount += 1;
          dailyMap.set(dayKey, prev);
        }
        const dailyTrend = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));

        return {
          summary: {
            totalSalesPaise: totalSalesIncTaxPaise,
            totalSalesExTaxPaise,
            netSalesPaise,
            issuedCogsPaise,
            restockedCogsPaise,
            historicalCogsPaise,
            grossProfitPaise,
            marketplaceFeesPaise,
            contributionMarginPaise,
            estimatedNetProfitNote:
              'Gross profit uses tax-exclusive net sales minus historical STOCK_ISSUE COGS (adjusted for restocked returns). Contribution margin deducts imported marketplace fees.',
            returnRatePct,
            rtoRatePct,
            pendingReturnRequestsCount: pendingReturns.length,
            lowStockCount,
            pendingRefundAmountPaise,
            pendingSettlementsPaise,
            confirmedSettlementReceivablesPaise,
            estimatedUnsettledOrderReceivablesPaise,
            marketplaceSettlementReceivablesPaise,
            inventoryValuationPaise,
            posTransactionCount: posPayments,
            stockAgeingMethod: 'MOVEMENT_INBOUND_FIFO',
          },
          notificationPreferences: {
            notifyLowStock: orgSettings?.notifyLowStock ?? true,
            notifyReservationExpiry: orgSettings?.notifyReservationExpiry ?? true,
            notifyChannelSyncFailure: orgSettings?.notifyChannelSyncFailure ?? true,
          },
          channelBreakdown: Array.from(channelMap.values()),
          dailyTrend,
          fastMovingSkus,
          stockAgeing: ageing,
          supplierPerformance: Array.from(supPerfMap.values()),
        };
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }
}
