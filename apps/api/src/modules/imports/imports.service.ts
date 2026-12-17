import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  DomainError,
  Prisma,
  REQUIRED_IMPORT_PERMISSION,
  executeImportRowInTx,
  resolveAuthorizedLocationScope,
} from '@sidomni/database';
import {
  API_ERROR_CODES,
  ROLE_PERMISSIONS,
  detectMagicKind,
  formatCsvCell,
  hasPermission,
  parseInrToPaise,
  sanitizeSpreadsheetCell,
  type PermissionCode,
  type RoleCode,
} from '@sidomni/shared';
import AdmZip from 'adm-zip';
import * as ExcelJS from 'exceljs';
import type { PgBoss } from 'pg-boss';
import { QueueService } from '../../common/queue.service';
import { createHash, randomUUID } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthContext } from '../../security/auth.guard';
import { CatalogueService } from '../catalogue/catalogue.service';
import { InventoryService } from '../inventory/inventory.service';
import { LocationsService } from '../locations/locations.service';

export type ImportType = 'PRODUCTS' | 'VARIANTS' | 'OPENING_STOCK' | 'STOCK_ADJUSTMENTS' | 'LOCATIONS';
export type ImportModeType = 'CREATE_ONLY' | 'UPDATE_EXISTING' | 'UPSERT';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_XLSX_ENTRIES = 100;
const MAX_XLSX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
const MAX_XLSX_COMPRESSION_RATIO = 100;
const MAX_IMPORT_ROWS = 5000;
const MAX_IMPORT_COLUMNS = 50;
const MAX_EXPORT_ROWS = 50_000;
const MAX_EXPORT_BYTES = 50 * 1024 * 1024;
const PARSE_TIMEOUT_MS = 10_000;
const EXPORT_STORAGE_ROOT = path.resolve(process.env.PRIVATE_STORAGE_DIR ?? '.storage', 'exports');

export const IMPORT_TEMPLATES: Record<
  ImportType,
  { headers: string[]; sampleRow: string[] }
> = {
  PRODUCTS: {
    headers: [
      'product_name',
      'product_type',
      'master_sku',
      'variant_name',
      'mrp_inr',
      'selling_price_inr',
      'hsn_code',
      'gst_rate_pct',
      'unit_of_measurement',
      'status',
    ],
    sampleRow: [
      'Organic Cotton T-Shirt',
      'SIMPLE',
      'TSHIRT-ORG-BLK-M',
      'Black / Medium',
      '999.00',
      '799.00',
      '61091000',
      '5',
      'PCS',
      'ACTIVE',
    ],
  },
  VARIANTS: {
    headers: [
      'product_slug',
      'master_sku',
      'variant_name',
      'mrp_inr',
      'selling_price_inr',
      'weight_grams',
      'reorder_level',
      'safety_stock',
    ],
    sampleRow: ['organic-cotton-t-shirt', 'TSHIRT-ORG-BLK-L', 'Black / Large', '999.00', '799.00', '220', '10', '5'],
  },
  OPENING_STOCK: {
    headers: ['master_sku', 'location_code', 'quantity', 'unit_cost_inr', 'reason'],
    sampleRow: ['TSHIRT-ORG-BLK-M', 'WH-BLR-01', '100', '350.00', 'Initial opening stock'],
  },
  STOCK_ADJUSTMENTS: {
    headers: ['master_sku', 'location_code', 'movement_type', 'quantity', 'unit_cost_inr', 'reason'],
    sampleRow: ['TSHIRT-ORG-BLK-M', 'WH-BLR-01', 'POSITIVE_ADJUSTMENT', '10', '350.00', 'Cycle count gain'],
  },
  LOCATIONS: {
    headers: ['code', 'name', 'location_type', 'city', 'state', 'pincode', 'is_active'],
    sampleRow: ['WH-BLR-01', 'Bengaluru Central Warehouse', 'WAREHOUSE', 'Bengaluru', 'Karnataka', '560001', 'true'],
  },
};

export interface ImportRowError {
  row: number;
  field?: string;
  message: string;
}

/**
 * Validates XLSX ZIP archive structure, entry count, macro absence, and enforces
 * bounded streaming decompression limits (max 20 MB total, 100 entries, 100:1 ratio)
 * without buffering unbounded decompressed entries in memory.
 */
async function inflateBounded(compressed: Buffer, maxEntryBytes: number): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const source = Readable.from(compressed);
    const inflate = zlib.createInflateRaw();
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      source.destroy();
      inflate.destroy();
      reject(err);
    };

    inflate.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxEntryBytes) {
        fail(
          new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'XLSX decompressed size exceeds safety limit (20 MB)',
          }),
        );
        return;
      }
      const compressedLen = Math.max(1, compressed.length);
      if (total > 64 * 1024 && total / compressedLen > MAX_XLSX_COMPRESSION_RATIO) {
        fail(
          new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'XLSX archive compression ratio exceeds safety limit',
          }),
        );
      }
    });

    inflate.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(total);
      }
    });

    inflate.on('error', () => {
      fail(
        new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: 'Malformed or corrupt compressed XLSX entry',
        }),
      );
    });

    source.pipe(inflate);
  });
}

export async function validateXlsxZipArchive(buffer: Buffer): Promise<void> {
  let zip: AdmZip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    throw new BadRequestException({
      errorCode: API_ERROR_CODES.VALIDATION_ERROR,
      message: 'Malformed XLSX archive',
    });
  }

  const entries = zip.getEntries();
  if (entries.length === 0) {
    throw new BadRequestException({
      errorCode: API_ERROR_CODES.VALIDATION_ERROR,
      message: 'Empty XLSX archive',
    });
  }
  if (entries.length > MAX_XLSX_ENTRIES) {
    throw new BadRequestException({
      errorCode: API_ERROR_CODES.VALIDATION_ERROR,
      message: `XLSX archive exceeds maximum entry limit (${String(MAX_XLSX_ENTRIES)})`,
    });
  }

  let totalDecompressed = 0;
  for (const entry of entries) {
    if (/vbaProject\.bin$/i.test(entry.entryName) || /\.xlsm$/i.test(entry.entryName)) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Macro-enabled workbooks are not permitted',
      });
    }
    if (entry.isDirectory) continue;

    const remainingBudget = MAX_XLSX_UNCOMPRESSED_BYTES - totalDecompressed;
    if (remainingBudget <= 0) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'XLSX decompressed size exceeds safety limit (20 MB)',
      });
    }

    const compressed = entry.getCompressedData();
    const method = entry.header.method;
    let entryBytes: number;
    if (method === 0) {
      // STORED
      entryBytes = compressed.length;
      if (entryBytes > remainingBudget) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: 'XLSX decompressed size exceeds safety limit (20 MB)',
        });
      }
    } else if (method === 8) {
      // DEFLATE — stream-decompress with live byte counting
      entryBytes = await inflateBounded(compressed, remainingBudget);
    } else {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: `Unsupported XLSX compression method (${String(method)})`,
      });
    }

    totalDecompressed += entryBytes;
    if (totalDecompressed > MAX_XLSX_UNCOMPRESSED_BYTES) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'XLSX decompressed size exceeds safety limit (20 MB)',
      });
    }
  }
}

function validateHeaders(headers: string[]): void {
  if (headers.length === 0 || headers.length > MAX_IMPORT_COLUMNS) {
    throw new BadRequestException({
      errorCode: API_ERROR_CODES.VALIDATION_ERROR,
      message: `Header count must be between 1 and ${String(MAX_IMPORT_COLUMNS)}`,
    });
  }
  const seen = new Set<string>();
  for (const h of headers) {
    if (!h) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Empty column header detected',
      });
    }
    if (!/^[a-zA-Z0-9_ ()./-]{1,64}$/.test(h)) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: `Invalid header name '${h}'`,
      });
    }
    if (seen.has(h)) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: `Duplicate column header '${h}'`,
      });
    }
    seen.add(h);
  }
}

export function parseCsvRecords(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? '';
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  const nonEmpty = rows.filter((r) => r.some((c) => c.trim() !== ''));
  if (nonEmpty.length === 0) return [];
  const firstRow = nonEmpty[0];
  if (!firstRow) return [];
  const headers = firstRow.map((h) => h.trim());
  validateHeaders(headers);

  if (nonEmpty.length < 2) return [];
  const out: Array<Record<string, string>> = [];

  for (let r = 1; r < nonEmpty.length; r++) {
    if (out.length >= MAX_IMPORT_ROWS) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: `Import exceeds maximum row limit (${String(MAX_IMPORT_ROWS)})`,
      });
    }
    const vals = nonEmpty[r] ?? [];
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const h = headers[c];
      if (h) obj[h] = (vals[c] ?? '').trim();
    }
    out.push(obj);
  }
  return out;
}

@Injectable()
export class ImportsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CatalogueService) private readonly catalogueService: CatalogueService,
    @Inject(InventoryService) private readonly inventoryService: InventoryService,
    @Inject(LocationsService) private readonly locationsService: LocationsService,
    @Optional() @Inject(QueueService) private readonly queueService?: QueueService,
  ) {}

  private getBoss(): Promise<PgBoss | null> {
    return (this.queueService ?? QueueService.getSharedFallback()).getBoss();
  }

  private assertImportPermissions(auth: AuthContext, jobType: ImportType): void {
    if (!hasPermission(auth.role, 'import:execute')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Requires import:execute permission',
      });
    }
    const required = REQUIRED_IMPORT_PERMISSION[jobType];
    if (!required || !hasPermission(auth.role, required)) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: `Import of ${jobType} requires ${required ?? 'valid import type'} permission`,
      });
    }
  }

  private assertExportPermissions(auth: AuthContext, exportType: 'PRODUCTS' | 'INVENTORY' | 'LOCATIONS'): void {
    if (!hasPermission(auth.role, 'export:catalogue')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Requires export:catalogue permission',
      });
    }
    const required: PermissionCode = exportType === 'PRODUCTS' ? 'catalogue:read' : 'inventory:read';
    if (!hasPermission(auth.role, required)) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: `Export of ${exportType} requires ${required} permission`,
      });
    }
  }

  private assertJobOwnership(auth: AuthContext, createdByUserId: string): void {
    if (auth.role === 'ORG_OWNER' || auth.role === 'ADMIN') return;
    if (createdByUserId !== auth.userId) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'You can only access import/export jobs you created',
      });
    }
  }

  async generateTemplateBuffer(
    auth: AuthContext,
    jobType: ImportType,
    format: 'csv' | 'xlsx',
  ): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
    this.assertImportPermissions(auth, jobType);
    const tpl = IMPORT_TEMPLATES[jobType];
    if (format === 'csv') {
      const lines = [
        tpl.headers.map((h) => formatCsvCell(h)).join(','),
        tpl.sampleRow.map((s) => formatCsvCell(s)).join(','),
      ];
      return {
        buffer: Buffer.from(lines.join('\r\n'), 'utf8'),
        mimeType: 'text/csv; charset=utf-8',
        fileName: `sidomni-${jobType.toLowerCase()}-template.csv`,
      };
    }

    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet(jobType);
    sheet.addRow(tpl.headers.map((h) => sanitizeSpreadsheetCell(h)));
    sheet.addRow(tpl.sampleRow.map((s) => sanitizeSpreadsheetCell(s)));
    const arr = await wb.xlsx.writeBuffer();
    return {
      buffer: Buffer.from(arr),
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      fileName: `sidomni-${jobType.toLowerCase()}-template.xlsx`,
    };
  }

  private async parseSpreadsheetBuffer(
    buffer: Buffer,
    fileName: string,
    columnMapping?: Record<string, string>,
  ): Promise<Array<Record<string, string>>> {
    if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'File must be between 1 byte and 5 MB',
      });
    }
    if (/\.xlsm$/i.test(fileName)) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Macro-enabled spreadsheets (.xlsm) are not permitted',
      });
    }

    const kind = detectMagicKind(buffer);
    if (kind !== 'csv' && kind !== 'xlsx') {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Unsupported or spoofed file signature; only valid CSV and XLSX files are accepted',
      });
    }

    const startedAt = Date.now();
    let rawRows: Array<Record<string, string>> = [];
    if (kind === 'csv') {
      rawRows = parseCsvRecords(buffer.toString('utf8'));
    } else {
      await validateXlsxZipArchive(buffer);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as unknown as Parameters<typeof wb.xlsx.load>[0]);
      const ws = wb.worksheets[0];
      if (!ws) return [];
      const headers: string[] = [];
      ws.eachRow((row, rowNumber) => {
        if (Date.now() - startedAt > PARSE_TIMEOUT_MS) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'Spreadsheet parsing exceeded time limit',
          });
        }
        if (rowNumber === 1) {
          row.eachCell((cell, colNumber) => {
            const rawVal = cell.value;
            headers[colNumber - 1] =
              typeof rawVal === 'string' || typeof rawVal === 'number' ? String(rawVal).trim() : '';
          });
          validateHeaders(headers);
          return;
        }
        if (rawRows.length >= MAX_IMPORT_ROWS) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: `Import exceeds maximum row limit (${String(MAX_IMPORT_ROWS)})`,
          });
        }
        const obj: Record<string, string> = {};
        for (let c = 0; c < headers.length; c++) {
          const h = headers[c];
          if (!h) continue;
          const cellVal = row.getCell(c + 1).value;
          if (cellVal && typeof cellVal === 'object' && 'formula' in cellVal) {
            throw new BadRequestException({
              errorCode: API_ERROR_CODES.VALIDATION_ERROR,
              message: `Spreadsheet formula detected at row ${String(rowNumber)}; formulas are not permitted`,
            });
          }
          obj[h] =
            typeof cellVal === 'string' || typeof cellVal === 'number' || typeof cellVal === 'boolean'
              ? String(cellVal).trim()
              : '';
        }
        if (Object.values(obj).some((v) => v !== '')) {
          rawRows.push(obj);
        }
      });
    }

    if (!columnMapping || Object.keys(columnMapping).length === 0) {
      return rawRows;
    }
    return rawRows.map((row) => {
      const mapped: Record<string, string> = { ...row };
      for (const [sourceCol, targetField] of Object.entries(columnMapping)) {
        if (sourceCol in row) {
          mapped[targetField] = row[sourceCol] ?? '';
        }
      }
      return mapped;
    });
  }

  async previewImport(
    auth: AuthContext,
    input: {
      jobType: ImportType;
      importMode: ImportModeType;
      fileName: string;
      base64Data: string;
      idempotencyKey: string;
      columnMapping?: Record<string, string>;
    },
  ): Promise<unknown> {
    this.assertImportPermissions(auth, input.jobType);

    const cleanB64 = input.base64Data.replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(cleanB64, 'base64');
    const fileHash = createHash('sha256').update(buffer).digest('hex');

    const existingJob = await this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.importJob.findUnique({
        where: {
          organizationId_idempotencyKey: {
            organizationId: auth.organizationId,
            idempotencyKey: input.idempotencyKey,
          },
        },
      }),
    );
    if (existingJob) {
      this.assertJobOwnership(auth, existingJob.createdByUserId);
      const existingMapping = JSON.stringify(existingJob.columnMappingJson ?? null);
      const incomingMapping = JSON.stringify(input.columnMapping ?? null);
      if (
        existingJob.fileHash !== fileHash ||
        existingJob.jobType !== input.jobType ||
        existingJob.importMode !== input.importMode ||
        existingMapping !== incomingMapping
      ) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.CONFLICT,
          message: 'Idempotency key reused with a different file or import configuration',
        });
      }
      return {
        idempotentReplay: true,
        jobId: existingJob.id,
        status: existingJob.status,
        totalRows: existingJob.totalRows,
        validRows: existingJob.validRows,
        errorRows: existingJob.errorRows,
        errors: existingJob.errorsJson,
        previewRows: [],
      };
    }

    const rows = await this.parseSpreadsheetBuffer(buffer, input.fileName, input.columnMapping);
    const errors: ImportRowError[] = [];
    const seenKeys = new Set<string>();
    const rowRecords: Array<{
      rowNumber: number;
      rowHash: string;
      rowData: Record<string, string>;
      status: 'PENDING' | 'FAILED';
      errorMessage: string | null;
    }> = [];

    const validRows = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const validList: Array<Record<string, string>> = [];

      for (let i = 0; i < rows.length; i++) {
        const rowNum = i + 2;
        const r = rows[i];
        if (!r) continue;
        const rowHash = createHash('sha256').update(JSON.stringify(r)).digest('hex');
        let rowErr: string | null = null;

        const formulaCell = Object.entries(r).find(([, v]) => /^[=+\-@\t\r]/.test(v));
        if (formulaCell) {
          rowErr = `Formula prefix characters (=, +, -, @) are not allowed in '${formulaCell[0]}'`;
        } else if (input.jobType === 'PRODUCTS') {
          const sku = (r.master_sku ?? '').toUpperCase();
          const name = r.product_name ?? '';
          const mrp = parseInrToPaise(r.mrp_inr ?? '');
          const sell = parseInrToPaise(r.selling_price_inr ?? '');
          const gstRaw = (r.gst_rate_pct ?? '0').trim();
          const gstValid = gstRaw === '' || (/^\d+(\.\d{1,2})?$/.test(gstRaw) && Number(gstRaw) >= 0 && Number(gstRaw) <= 100);
          const prodType = (r.product_type ?? 'SIMPLE').trim().toUpperCase();
          const prodStatus = (r.status ?? 'ACTIVE').trim().toUpperCase();
          const hsnRaw = (r.hsn_code ?? '').trim();
          if (
            !name ||
            !sku ||
            mrp === null ||
            sell === null ||
            !gstValid ||
            !['SIMPLE', 'VARIABLE'].includes(prodType) ||
            !['ACTIVE', 'INACTIVE', 'ARCHIVED'].includes(prodStatus) ||
            (hsnRaw !== '' && !/^\d{4,8}$/.test(hsnRaw))
          ) {
            rowErr = 'Valid product_name, product_type, master_sku, prices, hsn_code (4-8 digits), gst_rate_pct (0-100), and status are required';
          } else if (seenKeys.has(sku)) {
            rowErr = `Duplicate SKU '${sku}' in file`;
          } else {
            seenKeys.add(sku);
            const exists = await tx.productVariant.findUnique({
              where: { organizationId_masterSku: { organizationId: auth.organizationId, masterSku: sku } },
            });
            if (input.importMode === 'CREATE_ONLY' && exists) {
              rowErr = `SKU '${sku}' already exists (CREATE_ONLY)`;
            } else if (input.importMode === 'UPDATE_EXISTING' && !exists) {
              rowErr = `SKU '${sku}' not found (UPDATE_EXISTING)`;
            }
          }
        } else if (input.jobType === 'VARIANTS') {
          const slug = (r.product_slug ?? '').toLowerCase();
          const sku = (r.master_sku ?? '').toUpperCase();
          const mrp = parseInrToPaise(r.mrp_inr ?? '');
          const sell = parseInrToPaise(r.selling_price_inr ?? '');
          const wRaw = (r.weight_grams ?? '').trim();
          const rRaw = (r.reorder_level ?? '').trim();
          const sRaw = (r.safety_stock ?? '').trim();
          const wVal = wRaw === '' ? 0 : Number(wRaw);
          const rVal = rRaw === '' ? 0 : Number(rRaw);
          const sVal = sRaw === '' ? 0 : Number(sRaw);
          if (
            !slug ||
            !sku ||
            mrp === null ||
            sell === null ||
            !Number.isInteger(wVal) ||
            wVal < 0 ||
            !Number.isInteger(rVal) ||
            rVal < 0 ||
            !Number.isInteger(sVal) ||
            sVal < 0
          ) {
            rowErr = 'product_slug, master_sku, valid prices, and non-negative integer weight_grams/reorder_level/safety_stock are required';
          } else if (seenKeys.has(sku)) {
            rowErr = `Duplicate SKU '${sku}' in file`;
          } else {
            seenKeys.add(sku);
            const prod = await tx.product.findUnique({
              where: { organizationId_slug: { organizationId: auth.organizationId, slug } },
            });
            if (!prod) {
              rowErr = `Product slug '${slug}' not found`;
            }
          }
        } else if (input.jobType === 'LOCATIONS') {
          const code = (r.code ?? '').toUpperCase();
          const name = r.name ?? '';
          const type = (r.location_type ?? '').toUpperCase();
          if (!code || !name || !['WAREHOUSE', 'RETAIL_STORE', 'STORAGE_LOCATION'].includes(type)) {
            rowErr = 'code, name, and valid location_type are required';
          } else if (seenKeys.has(code)) {
            rowErr = `Duplicate location code '${code}' in file`;
          } else {
            seenKeys.add(code);
          }
        } else {
          // OPENING_STOCK or STOCK_ADJUSTMENTS
          const sku = (r.master_sku ?? '').toUpperCase();
          const locCode = (r.location_code ?? '').toUpperCase();
          const qty = Number(r.quantity);
          const costRaw = (r.unit_cost_inr ?? '').trim();
          const costValid = costRaw === '' || parseInrToPaise(costRaw) !== null;
          if (!sku || !locCode || !Number.isInteger(qty) || qty <= 0 || !costValid) {
            rowErr = 'master_sku, location_code, positive integer quantity, and valid unit_cost_inr are required';
          } else {
            const [variant, location] = await Promise.all([
              tx.productVariant.findUnique({
                where: { organizationId_masterSku: { organizationId: auth.organizationId, masterSku: sku } },
              }),
              tx.location.findUnique({
                where: { organizationId_code: { organizationId: auth.organizationId, code: locCode } },
              }),
            ]);
            if (!variant) {
              rowErr = `SKU '${sku}' not found`;
            } else if (!location || !location.isActive) {
              rowErr = `Active location '${locCode}' not found`;
            } else {
              await this.locationsService.assertLocationAccess(tx, auth, location.id);
            }
          }
        }

        if (rowErr) {
          errors.push({ row: rowNum, message: rowErr });
          rowRecords.push({ rowNumber: rowNum, rowHash, rowData: r, status: 'FAILED', errorMessage: rowErr });
        } else {
          validList.push(r);
          rowRecords.push({ rowNumber: rowNum, rowHash, rowData: r, status: 'PENDING', errorMessage: null });
        }
      }
      return validList;
    });

    const job = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const created = await tx.importJob.create({
        data: {
          organizationId: auth.organizationId,
          jobType: input.jobType,
          importMode: input.importMode,
          status: 'PREVIEWED',
          fileName: path.basename(input.fileName).slice(0, 255),
          fileHash,
          idempotencyKey: input.idempotencyKey,
          totalRows: rows.length,
          validRows: validRows.length,
          errorRows: errors.length,
          failedRows: errors.length,
          errorsJson: errors as unknown as Prisma.InputJsonValue,
          payloadJson: validRows,
          columnMappingJson: (input.columnMapping ?? Prisma.JsonNull) as Prisma.InputJsonValue,
          createdByUserId: auth.userId,
        },
      });
      if (rowRecords.length > 0) {
        await tx.importJobRow.createMany({
          data: rowRecords.map((rr) => ({
            organizationId: auth.organizationId,
            jobId: created.id,
            rowNumber: rr.rowNumber,
            rowHash: rr.rowHash,
            rowData: rr.rowData,
            status: rr.status,
            errorMessage: rr.errorMessage,
          })),
        });
      }
      return created;
    });

    return {
      idempotentReplay: false,
      jobId: job.id,
      status: job.status,
      totalRows: job.totalRows,
      validRows: job.validRows,
      errorRows: job.errorRows,
      errors,
      previewRows: validRows.slice(0, 20),
    };
  }

  /**
   * Executes pending rows for an already-claimed PROCESSING import job.
   * Delegates every row to the shared transactional core (`executeImportRowInTx`)
   * so synchronous API imports and queued worker imports share identical rules.
   */
  async executeClaimedJob(auth: AuthContext, jobId: string, correlationId: string): Promise<unknown> {
    const job = await this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.importJob.findFirst({ where: { id: jobId, organizationId: auth.organizationId } }),
    );
    if (!job) {
      throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Import job not found' });
    }
    this.assertImportPermissions(auth, job.jobType);

    const pendingRows = await this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.importJobRow.findMany({
        where: { organizationId: auth.organizationId, jobId: job.id, status: 'PENDING' },
        orderBy: { rowNumber: 'asc' },
      }),
    );

    let newlyApplied = 0;
    const newlySkipped = 0;
    let newlyFailed = 0;
    const runtimeErrors: ImportRowError[] = [];

    for (const rowRec of pendingRows) {
      const r = rowRec.rowData as Record<string, string>;
      try {
        await this.prisma.runInTenant(auth.organizationId, async (tx) => {
          const reqPerm = REQUIRED_IMPORT_PERMISSION[job.jobType] ?? 'catalogue:write';
          const membership = await tx.orgMembership.findUnique({
            where: { organizationId_userId: { organizationId: auth.organizationId, userId: job.createdByUserId } },
            include: { role: true, user: true },
          });
          const currentRole = membership?.role.code as RoleCode | undefined;
          if (
            !membership ||
            !membership.isActive ||
            !membership.user.isActive ||
            !currentRole ||
            !(currentRole in ROLE_PERMISSIONS) ||
            !hasPermission(currentRole, 'import:execute') ||
            !hasPermission(currentRole, reqPerm)
          ) {
            throw new DomainError(403, API_ERROR_CODES.FORBIDDEN, `Actor membership or permission (${reqPerm}) was revoked`);
          }

          const lockedRows = await tx.$queryRaw<Array<{ id: string; status: string }>>`
            SELECT id, status FROM public.import_job_rows
            WHERE id = ${rowRec.id}::uuid AND organization_id = ${auth.organizationId}::uuid
            FOR UPDATE
          `;
          if (!lockedRows[0] || lockedRows[0].status !== 'PENDING') {
            return;
          }

          await executeImportRowInTx(tx, {
            organizationId: auth.organizationId,
            actorUserId: job.createdByUserId,
            actorRole: currentRole,
            jobId: job.id,
            jobType: job.jobType,
            importMode: job.importMode,
            rowId: rowRec.id,
            rowNumber: rowRec.rowNumber,
            rowData: r,
            correlationId,
          });
          await tx.importJobRow.update({
            where: { id: rowRec.id },
            data: { status: 'APPLIED', errorMessage: null, appliedAt: new Date() },
          });
        });
        newlyApplied++;
      } catch (err) {
        const msg =
          err instanceof DomainError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Row execution failed';
        runtimeErrors.push({ row: rowRec.rowNumber, message: msg });
        await this.prisma.runInTenant(auth.organizationId, (tx) =>
          tx.importJobRow.update({
            where: { id: rowRec.id },
            data: { status: 'FAILED', errorMessage: msg },
          }),
        );
        newlyFailed++;
      }
    }

    const updated = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const counts = await tx.importJobRow.groupBy({
        by: ['status'],
        where: { organizationId: auth.organizationId, jobId: job.id },
        _count: { _all: true },
      });
      const countMap = new Map(counts.map((c) => [c.status, c._count._all]));
      const totalApplied = countMap.get('APPLIED') ?? 0;
      const totalSkipped = countMap.get('SKIPPED') ?? 0;
      const totalFailed = countMap.get('FAILED') ?? 0;

      const finalStatus =
        totalFailed === 0
          ? 'COMPLETED'
          : totalApplied > 0
            ? 'PARTIALLY_FAILED'
            : 'FAILED';

      const existingErrs = (job.errorsJson as ImportRowError[] | null) ?? [];
      const mergedErrors = [...existingErrs, ...runtimeErrors];

      return tx.importJob.update({
        where: { id: job.id },
        data: {
          status: finalStatus,
          appliedRows: totalApplied,
          skippedRows: totalSkipped,
          failedRows: totalFailed,
          errorRows: totalFailed,
          errorsJson: mergedErrors as unknown as Prisma.InputJsonValue,
          lastError: mergedErrors[0]?.message ?? null,
          completedAt: new Date(),
        },
      });
    });

    return { idempotentReplay: false, newlyApplied, newlySkipped, newlyFailed, job: updated };
  }

  async confirmImport(
    auth: AuthContext,
    jobId: string,
    correlationId: string,
    opts: { async?: boolean } = {},
  ): Promise<unknown> {
    const preCheck = await this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.importJob.findFirst({ where: { id: jobId, organizationId: auth.organizationId } }),
    );
    if (!preCheck) {
      throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Import job not found' });
    }
    this.assertImportPermissions(auth, preCheck.jobType);
    this.assertJobOwnership(auth, preCheck.createdByUserId);

    const shouldQueue = Boolean(opts.async) || preCheck.validRows > 100;

    if (shouldQueue) {
      const claimed = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE public.import_jobs
          SET status = 'QUEUED', claimed_at = NOW(), claimed_by = 'api-queue'
          WHERE id = ${jobId}::uuid
            AND organization_id = ${auth.organizationId}::uuid
            AND status = 'PREVIEWED'
          RETURNING id
        `;
        return rows[0] ?? null;
      });
      if (!claimed) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.CONFLICT,
          message: `Import job cannot be queued (current status: ${preCheck.status})`,
        });
      }
      try {
        const boss = await this.getBoss();
        if (!boss) {
          throw new Error('Background job queue is unavailable');
        }
        await boss.createQueue('import.execute');
        await boss.send('import.execute', {
          organizationId: auth.organizationId,
          jobId,
          actorUserId: auth.userId,
        });
        await this.prisma.runInTenant(auth.organizationId, (tx) =>
          tx.importJob.update({
            where: { id: jobId },
            data: {
              outboxDispatchedAt: new Date(),
              outboxAttempts: { increment: 1 },
              lastError: null,
            },
          }),
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Queue dispatch failed';
        await this.prisma.runInTenant(auth.organizationId, (tx) =>
          tx.importJob.update({
            where: { id: jobId },
            data: {
              status: 'FAILED',
              outboxAttempts: { increment: 1 },
              lastError: `Queue dispatch failed: ${msg}`,
              completedAt: new Date(),
            },
          }),
        );
        throw new ServiceUnavailableException({
          errorCode: API_ERROR_CODES.INTERNAL_ERROR,
          message: `Failed to enqueue background import job: ${msg}`,
        });
      }
      const queuedJob = await this.prisma.runInTenant(auth.organizationId, (tx) =>
        tx.importJob.findFirst({ where: { id: jobId, organizationId: auth.organizationId } }),
      );
      return { queued: true, job: queuedJob };
    }

    // Atomic claim for immediate synchronous execution
    const claimed = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE public.import_jobs
        SET status = 'PROCESSING', claimed_at = NOW(), claimed_by = 'api-sync'
        WHERE id = ${jobId}::uuid
          AND organization_id = ${auth.organizationId}::uuid
          AND status = 'PREVIEWED'
        RETURNING id
      `;
      return rows[0] ?? null;
    });
    if (!claimed) {
      throw new ConflictException({
        errorCode: API_ERROR_CODES.CONFLICT,
        message: `Import job has already been confirmed or is ${preCheck.status}`,
      });
    }

    return this.executeClaimedJob(auth, jobId, correlationId);
  }

  async retryImport(auth: AuthContext, jobId: string, correlationId: string): Promise<unknown> {
    const job = await this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.importJob.findFirst({ where: { id: jobId, organizationId: auth.organizationId } }),
    );
    if (!job) {
      throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Import job not found' });
    }
    this.assertImportPermissions(auth, job.jobType);
    this.assertJobOwnership(auth, job.createdByUserId);

    const claimed = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE public.import_jobs
        SET status = 'PROCESSING', claimed_at = NOW(), claimed_by = 'api-retry',
            lease_token = NULL, outbox_attempts = 0, last_error = NULL
        WHERE id = ${jobId}::uuid
          AND organization_id = ${auth.organizationId}::uuid
          AND status IN ('PARTIALLY_FAILED', 'FAILED')
        RETURNING id
      `;
      if (!rows[0]) return null;
      await tx.importJobRow.updateMany({
        where: { organizationId: auth.organizationId, jobId, status: 'FAILED' },
        data: { status: 'PENDING', errorMessage: null },
      });
      return rows[0];
    });
    if (!claimed) {
      throw new ConflictException({
        errorCode: API_ERROR_CODES.CONFLICT,
        message: `Import job is ${job.status}; only FAILED or PARTIALLY_FAILED jobs can be retried`,
      });
    }
    return this.executeClaimedJob(auth, jobId, correlationId);
  }

  async cancelImport(auth: AuthContext, jobId: string): Promise<unknown> {
    const job = await this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.importJob.findFirst({ where: { id: jobId, organizationId: auth.organizationId } }),
    );
    if (!job) {
      throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Import job not found' });
    }
    this.assertImportPermissions(auth, job.jobType);
    this.assertJobOwnership(auth, job.createdByUserId);

    const cancelled = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE public.import_jobs
        SET status = 'CANCELLED', completed_at = NOW()
        WHERE id = ${jobId}::uuid
          AND organization_id = ${auth.organizationId}::uuid
          AND status IN ('PREVIEWED', 'QUEUED')
        RETURNING id
      `;
      return rows[0] ?? null;
    });
    if (!cancelled) {
      throw new ConflictException({
        errorCode: API_ERROR_CODES.CONFLICT,
        message: `Cannot cancel job in ${job.status} state`,
      });
    }
    return { cancelled: true, jobId };
  }

  async listJobs(auth: AuthContext): Promise<unknown[]> {
    if (!hasPermission(auth.role, 'import:execute')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Requires import:execute permission',
      });
    }
    const isAdmin = auth.role === 'ORG_OWNER' || auth.role === 'ADMIN';
    return this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.importJob.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(isAdmin ? {} : { createdByUserId: auth.userId }),
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          id: true,
          jobType: true,
          importMode: true,
          status: true,
          fileName: true,
          totalRows: true,
          validRows: true,
          errorRows: true,
          appliedRows: true,
          skippedRows: true,
          failedRows: true,
          lastError: true,
          createdAt: true,
          completedAt: true,
        },
      }),
    );
  }

  async getErrorsCsv(auth: AuthContext, jobId: string): Promise<string> {
    if (!hasPermission(auth.role, 'import:execute')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Requires import:execute permission',
      });
    }
    const job = await this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.importJob.findFirst({ where: { id: jobId, organizationId: auth.organizationId } }),
    );
    if (!job) {
      throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Import job not found' });
    }
    this.assertJobOwnership(auth, job.createdByUserId);

    const rowErrors = await this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.importJobRow.findMany({
        where: { organizationId: auth.organizationId, jobId, status: 'FAILED' },
        orderBy: { rowNumber: 'asc' },
        select: { rowNumber: true, errorMessage: true },
      }),
    );

    const lines = ['row,message'];
    if (rowErrors.length > 0) {
      for (const re of rowErrors) {
        lines.push([formatCsvCell(re.rowNumber), formatCsvCell(re.errorMessage ?? 'Failed')].join(','));
      }
    } else {
      const errs = (job.errorsJson as ImportRowError[] | null) ?? [];
      for (const e of errs) {
        lines.push([formatCsvCell(e.row), formatCsvCell(e.message)].join(','));
      }
    }
    return lines.join('\r\n');
  }

  /**
   * Complete paginated export (>1,000 records supported without truncation),
   * respecting active filters, location restrictions, and cost permissions.
   */
  async exportRecords(
    auth: AuthContext,
    type: 'PRODUCTS' | 'INVENTORY' | 'LOCATIONS',
    format: 'csv' | 'xlsx',
    filters: {
      locationId?: string;
      q?: string;
      status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
      lowStockOnly?: boolean;
    } = {},
  ): Promise<{ buffer: Buffer; mimeType: string; fileName: string; recordCount: number }> {
    this.assertExportPermissions(auth, type);
    const includeCost = hasPermission(auth.role, 'inventory:cost:read');
    let headers: string[];
    const rows: Array<Array<string | number>> = [];

    if (type === 'PRODUCTS') {
      headers = ['product_name', 'product_type', 'master_sku', 'variant_name', 'mrp_inr', 'selling_price_inr', 'hsn_code', 'gst_rate_pct', 'status'];
      let page = 1;
      let totalPages: number;
      do {
        const res = await this.catalogueService.listProducts(auth, {
          page,
          limit: 100,
          q: filters.q,
          status: filters.status,
        });
        totalPages = res.meta.totalPages;
        for (const p of res.data as Array<{
          name: string;
          productType: string;
          hsnCode: string | null;
          gstRateBps: number;
          status: string;
          variants: Array<Record<string, unknown>>;
        }>) {
          for (const v of p.variants) {
            rows.push([
              p.name,
              p.productType,
              String(v.masterSku),
              String(v.variantName),
              (Number(v.mrpPaise) / 100).toFixed(2),
              (Number(v.sellingPricePaise) / 100).toFixed(2),
              p.hsnCode ?? '',
              (p.gstRateBps / 100).toFixed(2),
              p.status,
            ]);
          }
        }
        page++;
      } while (page <= totalPages);
    } else if (type === 'INVENTORY') {
      headers = [
        'master_sku',
        'location_code',
        'physical_qty',
        'sellable_qty',
        'reserved_qty',
        'damaged_qty',
        'in_transit_qty',
        'available_to_sell_qty',
        ...(includeCost ? ['avg_cost_inr', 'total_value_inr'] : []),
      ];
      let page = 1;
      let totalPages: number;
      do {
        const res = await this.inventoryService.listBalances(auth, {
          page,
          limit: 100,
          locationId: filters.locationId,
          q: filters.q,
          lowStockOnly: filters.lowStockOnly,
        });
        totalPages = res.meta.totalPages;
        for (const b of res.data as unknown as Array<Record<string, unknown>>) {
          const variant = b.variant as { masterSku?: string } | undefined;
          const location = b.location as { code?: string } | undefined;
          rows.push([
            variant?.masterSku ?? '',
            location?.code ?? '',
            Number(b.physicalQty),
            Number(b.sellableQty),
            Number(b.reservedQty),
            Number(b.damagedQty),
            Number(b.inTransitQty),
            Number(b.availableToSellQty),
            ...(includeCost
              ? [
                  (Number(b.avgCostPaise ?? 0) / 100).toFixed(2),
                  (Number(b.totalValuePaise ?? 0) / 100).toFixed(2),
                ]
              : []),
          ]);
        }
        page++;
      } while (page <= totalPages);
    } else {
      const locs = (await this.locationsService.listLocations(auth, true)) as Array<{
        code: string;
        name: string;
        locationType: string;
        city: string | null;
        state: string | null;
        pincode: string | null;
        isActive: boolean;
      }>;
      headers = ['code', 'name', 'location_type', 'city', 'state', 'pincode', 'is_active'];
      for (const l of locs) {
        rows.push([
          l.code,
          l.name,
          l.locationType,
          l.city ?? '',
          l.state ?? '',
          l.pincode ?? '',
          String(l.isActive),
        ]);
      }
    }

    if (format === 'csv') {
      const lines = [
        headers.map((h) => formatCsvCell(h)).join(','),
        ...rows.map((r) => r.map((c) => formatCsvCell(c)).join(',')),
      ];
      return {
        buffer: Buffer.from(lines.join('\r\n'), 'utf8'),
        mimeType: 'text/csv; charset=utf-8',
        fileName: `sidomni-${type.toLowerCase()}-export.csv`,
        recordCount: rows.length,
      };
    }

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(type);
    ws.addRow(headers.map((h) => sanitizeSpreadsheetCell(h)));
    for (const r of rows) {
      ws.addRow(r.map((c) => sanitizeSpreadsheetCell(c)));
    }
    const arr = await wb.xlsx.writeBuffer();
    return {
      buffer: Buffer.from(arr),
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      fileName: `sidomni-${type.toLowerCase()}-export.xlsx`,
      recordCount: rows.length,
    };
  }

  private async cleanupExpiredExports(orgDir: string): Promise<void> {
    try {
      const files = await fs.readdir(orgDir);
      const cutoff = Date.now() - 15 * 60_000;
      for (const f of files) {
        const p = path.join(orgDir, f);
        const st = await fs.stat(p).catch(() => null);
        if (st && st.isFile() && st.mtimeMs < cutoff) {
          await fs.unlink(p).catch(() => undefined);
        }
      }
    } catch {
      // Directory may not exist yet
    }
  }

  private async streamExportToFile(
    auth: AuthContext,
    type: 'PRODUCTS' | 'INVENTORY' | 'LOCATIONS',
    format: 'csv' | 'xlsx',
    filters: { locationId?: string; q?: string; status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'; lowStockOnly?: boolean },
    fullPath: string,
  ): Promise<number> {
    const includeCost = hasPermission(auth.role, 'inventory:cost:read');
    let headers: string[];
    if (type === 'PRODUCTS') {
      headers = ['product_name', 'product_type', 'master_sku', 'variant_name', 'mrp_inr', 'selling_price_inr', 'hsn_code', 'gst_rate_pct', 'status'];
    } else if (type === 'INVENTORY') {
      headers = [
        'master_sku',
        'location_code',
        'physical_qty',
        'sellable_qty',
        'reserved_qty',
        'damaged_qty',
        'in_transit_qty',
        'available_to_sell_qty',
        ...(includeCost ? ['avg_cost_inr', 'total_value_inr'] : []),
      ];
    } else {
      headers = ['code', 'name', 'location_type', 'city', 'state', 'pincode', 'is_active'];
    }

    const csvStream = format === 'csv' ? fsSync.createWriteStream(fullPath, { encoding: 'utf8' }) : null;
    const wbWriter = format === 'xlsx' ? new ExcelJS.stream.xlsx.WorkbookWriter({ filename: fullPath }) : null;
    const wsWriter = wbWriter ? wbWriter.addWorksheet(type) : null;

    let recordCount = 0;
    let approxBytes = 0;
    const writeRow = async (row: Array<string | number>): Promise<void> => {
      if (recordCount >= MAX_EXPORT_ROWS) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: `Export exceeds maximum row limit (${String(MAX_EXPORT_ROWS)})`,
        });
      }
      if (csvStream) {
        const line = `${row.map((c) => formatCsvCell(c)).join(',')}\r\n`;
        approxBytes += Buffer.byteLength(line, 'utf8');
        if (approxBytes > MAX_EXPORT_BYTES) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'Export exceeds maximum size limit (50 MB)',
          });
        }
        if (!csvStream.write(line)) {
          await new Promise<void>((resolve) => csvStream.once('drain', resolve));
        }
      } else if (wsWriter) {
        const sanitized = row.map((c) => sanitizeSpreadsheetCell(c));
        approxBytes += Buffer.byteLength(sanitized.join(','), 'utf8');
        if (approxBytes > MAX_EXPORT_BYTES) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'Export exceeds maximum size limit (50 MB)',
          });
        }
        wsWriter.addRow(sanitized).commit();
      }
    };
    try {
      await writeRow(headers);

      if (type === 'PRODUCTS') {
        let page = 1;
        let totalPages: number;
        do {
          const res = await this.catalogueService.listProducts(auth, {
            page,
            limit: 100,
            q: filters.q,
            status: filters.status,
          });
          totalPages = res.meta.totalPages;
          for (const p of res.data as Array<{
            name: string;
            productType: string;
            hsnCode: string | null;
            gstRateBps: number;
            status: string;
            variants: Array<Record<string, unknown>>;
          }>) {
            for (const v of p.variants) {
              await writeRow([
                p.name,
                p.productType,
                String(v.masterSku),
                String(v.variantName),
                (Number(v.mrpPaise) / 100).toFixed(2),
                (Number(v.sellingPricePaise) / 100).toFixed(2),
                p.hsnCode ?? '',
                (p.gstRateBps / 100).toFixed(2),
                p.status,
              ]);
              recordCount++;
            }
          }
          page++;
        } while (page <= totalPages);
      } else if (type === 'INVENTORY') {
        let page = 1;
        let totalPages: number;
        do {
          const res = await this.inventoryService.listBalances(auth, {
            page,
            limit: 100,
            locationId: filters.locationId,
            q: filters.q,
            lowStockOnly: filters.lowStockOnly,
          });
          totalPages = res.meta.totalPages;
          for (const b of res.data as unknown as Array<Record<string, unknown>>) {
            const variant = b.variant as { masterSku?: string } | undefined;
            const location = b.location as { code?: string } | undefined;
            await writeRow([
              variant?.masterSku ?? '',
              location?.code ?? '',
              Number(b.physicalQty),
              Number(b.sellableQty),
              Number(b.reservedQty),
              Number(b.damagedQty),
              Number(b.inTransitQty),
              Number(b.availableToSellQty),
              ...(includeCost
                ? [
                    (Number(b.avgCostPaise ?? 0) / 100).toFixed(2),
                    (Number(b.totalValuePaise ?? 0) / 100).toFixed(2),
                  ]
                : []),
            ]);
            recordCount++;
          }
          page++;
        } while (page <= totalPages);
      } else {
        const locs = (await this.locationsService.listLocations(auth, true)) as Array<{
          code: string;
          name: string;
          locationType: string;
          city: string | null;
          state: string | null;
          pincode: string | null;
          isActive: boolean;
        }>;
        for (const l of locs) {
          await writeRow([
            l.code,
            l.name,
            l.locationType,
            l.city ?? '',
            l.state ?? '',
            l.pincode ?? '',
            String(l.isActive),
          ]);
          recordCount++;
        }
      }

      if (csvStream) {
        await new Promise<void>((resolve, reject) => {
          csvStream.end(() => {
            resolve();
          });
          csvStream.on('error', reject);
        });
      }
      if (wbWriter) {
        await wbWriter.commit();
      }
      return recordCount;
    } catch (err) {
      if (csvStream) csvStream.destroy();
      await fs.unlink(fullPath).catch(() => undefined);
      throw err;
    }
  }

  async createExportJob(
    auth: AuthContext,
    type: 'PRODUCTS' | 'INVENTORY' | 'LOCATIONS',
    format: 'csv' | 'xlsx',
    filters: { locationId?: string; q?: string; status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'; lowStockOnly?: boolean } = {},
  ): Promise<unknown> {
    this.assertExportPermissions(auth, type);

    const jobId = randomUUID();
    const ext = format === 'xlsx' ? 'xlsx' : 'csv';
    const orgDir = path.join(EXPORT_STORAGE_ROOT, auth.organizationId);
    const storageKey = `${auth.organizationId}/${jobId}.${ext}`;
    const fullPath = path.join(EXPORT_STORAGE_ROOT, storageKey);
    await fs.mkdir(orgDir, { recursive: true });
    await this.cleanupExpiredExports(orgDir);

    const scopeSnapshot = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const resolved = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
      return {
        scope: resolved.scope,
        locationIds: resolved.locationIds ? [...resolved.locationIds] : null,
      };
    });

    const recordCount = await this.streamExportToFile(auth, type, format, filters, fullPath);
    const requiredCostRead = type === 'INVENTORY' && hasPermission(auth.role, 'inventory:cost:read');

    const expiresAt = new Date(Date.now() + 15 * 60_000);
    return this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.exportJob.create({
        data: {
          id: jobId,
          organizationId: auth.organizationId,
          exportType: type,
          format,
          filtersJson: filters,
          status: 'COMPLETED',
          recordCount,
          storageKey,
          requiredCostRead,
          locationScopeSnapshot: scopeSnapshot,
          createdByUserId: auth.userId,
          expiresAt,
          completedAt: new Date(),
        },
        select: {
          id: true,
          exportType: true,
          format: true,
          status: true,
          recordCount: true,
          expiresAt: true,
          createdAt: true,
        },
      }),
    );
  }

  async downloadExportJob(
    auth: AuthContext,
    jobId: string,
  ): Promise<{ stream: fsSync.ReadStream; mimeType: string; fileName: string }> {
    const job = await this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.exportJob.findFirst({ where: { id: jobId, organizationId: auth.organizationId } }),
    );
    if (!job || !job.storageKey) {
      throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Export job not found' });
    }
    this.assertExportPermissions(auth, job.exportType as 'PRODUCTS' | 'INVENTORY' | 'LOCATIONS');
    this.assertJobOwnership(auth, job.createdByUserId);

    if (job.requiredCostRead && !hasPermission(auth.role, 'inventory:cost:read')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Cost read permission was revoked since this export was generated; regenerate export',
      });
    }

    // Reject legacy exports missing authorization metadata, and revalidate current location scope
    const snapshot = job.locationScopeSnapshot as { scope?: string; locationIds?: string[] | null } | null;
    if (!snapshot?.scope) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Legacy export lacks authorization scope metadata; please regenerate the export',
      });
    }
    const currentScope = await this.prisma.runInTenant(auth.organizationId, (tx) =>
      resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role),
    );
    if (snapshot.scope === 'ALL_LOCATIONS' && currentScope.scope !== 'ALL_LOCATIONS') {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Location access scope was narrowed since export generation; regenerate export',
      });
    }
    if (snapshot.scope === 'ASSIGNED_LOCATIONS' && currentScope.scope !== 'ALL_LOCATIONS') {
      if (currentScope.scope === 'NO_LOCATIONS' || !currentScope.locationIds) {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.FORBIDDEN,
          message: 'Location access was revoked since export generation; regenerate export',
        });
      }
      for (const locId of snapshot.locationIds ?? []) {
        if (!currentScope.locationIds.has(locId)) {
          throw new ForbiddenException({
            errorCode: API_ERROR_CODES.FORBIDDEN,
            message: 'Location access was narrowed since export generation; regenerate export',
          });
        }
      }
    }

    const exportRootPrefix = EXPORT_STORAGE_ROOT.endsWith(path.sep)
      ? EXPORT_STORAGE_ROOT
      : `${EXPORT_STORAGE_ROOT}${path.sep}`;
    const resolved = path.resolve(EXPORT_STORAGE_ROOT, job.storageKey);
    if (!resolved.startsWith(exportRootPrefix)) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid storage key' });
    }
    if (job.expiresAt <= new Date()) {
      await fs.unlink(resolved).catch(() => undefined);
      throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Export file has expired' });
    }
    const stream = fsSync.createReadStream(resolved);
    return {
      stream,
      mimeType:
        job.format === 'xlsx'
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'text/csv; charset=utf-8',
      fileName: `sidomni-${job.exportType.toLowerCase()}-${job.id.slice(0, 8)}.${job.format}`,
    };
  }
}
