import { BadRequestException } from '@nestjs/common';
import {
  API_ERROR_CODES,
  computeGstLine as computeSharedGstLine,
  getIndianFinancialYear,
  parseInrToPaise as sharedParseInrToPaise,
  serializeCanonicalPayload,
} from '@sidomni/shared';
import { createHash } from 'node:crypto';

export type OrderSourceType =
  | 'MANUAL'
  | 'LOCAL_SHOP'
  | 'WHOLESALE'
  | 'WEBSITE'
  | 'MARKETPLACE'
  | 'BULK_IMPORT';

export type OrderChannelCode =
  | 'DIRECT'
  | 'LOCAL_SHOP'
  | 'WHOLESALE'
  | 'SHOPIFY'
  | 'WOOCOMMERCE'
  | 'CUSTOM_WEB'
  | 'AMAZON'
  | 'FLIPKART'
  | 'MEESHO';

export const VALID_ORDER_CHANNEL_CODES = new Set<OrderChannelCode>([
  'DIRECT',
  'LOCAL_SHOP',
  'WHOLESALE',
  'SHOPIFY',
  'WOOCOMMERCE',
  'CUSTOM_WEB',
  'AMAZON',
  'FLIPKART',
  'MEESHO',
]);

export const CHANNEL_ADAPTER_CAPABILITIES: Record<
  OrderChannelCode,
  { adapterType: string; supportsLiveSync: boolean; notes: string }
> = {
  DIRECT: { adapterType: 'INTERNAL_MANUAL', supportsLiveSync: true, notes: 'Direct manual & phone orders' },
  LOCAL_SHOP: { adapterType: 'INTERNAL_RETAIL', supportsLiveSync: true, notes: 'Walk-in physical store orders' },
  WHOLESALE: { adapterType: 'INTERNAL_B2B', supportsLiveSync: true, notes: 'B2B wholesale & GST orders' },
  SHOPIFY: { adapterType: 'SHOPIFY_ADAPTER_STUB', supportsLiveSync: false, notes: 'Adapter interface ready (Phase 04)' },
  WOOCOMMERCE: { adapterType: 'WOOCOMMERCE_ADAPTER_STUB', supportsLiveSync: false, notes: 'Adapter interface ready (Phase 04)' },
  CUSTOM_WEB: { adapterType: 'WEBHOOK_WEB_STUB', supportsLiveSync: false, notes: 'Adapter interface ready (Phase 04)' },
  AMAZON: { adapterType: 'AMAZON_SPAPI_STUB', supportsLiveSync: false, notes: 'Adapter interface ready (Phase 04)' },
  FLIPKART: { adapterType: 'FLIPKART_SELLER_STUB', supportsLiveSync: false, notes: 'Adapter interface ready (Phase 04)' },
  MEESHO: { adapterType: 'MEESHO_SUPPLIER_STUB', supportsLiveSync: false, notes: 'Adapter interface ready (Phase 04)' },
};

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export { getIndianFinancialYear };

export const parseInrToPaise = (raw: string): number | null => sharedParseInrToPaise(raw);

export function formatPaise(paise: bigint | number | string): string {
  const n = typeof paise === 'bigint' ? Number(paise) : Number(paise);
  return `₹${(n / 100).toFixed(2)}`;
}

export function computeGstLine(params: {
  quantity: number;
  unitPricePaise: number;
  discountPaise: number;
  gstRateBps: number;
  gstType: 'INTRA_STATE' | 'INTER_STATE';
}) {
  try {
    return computeSharedGstLine(params);
  } catch (err) {
    throw new BadRequestException({
      errorCode: API_ERROR_CODES.VALIDATION_ERROR,
      message: err instanceof Error ? err.message : 'Invalid GST line parameters',
    });
  }
}

export function computeOmsPayloadHash(operation: string, payload: unknown): string {
  const canonical = serializeCanonicalPayload(operation, payload);
  return `v2:${createHash('sha256').update(canonical).digest('hex').slice(0, 61)}`;
}

export function matchesOmsPayloadHash(storedHash: string, operation: string, payload: unknown): boolean {
  const canonical = serializeCanonicalPayload(operation, payload);
  const digest = createHash('sha256').update(canonical).digest('hex');
  if (storedHash.startsWith('v2:')) {
    return storedHash === `v2:${digest.slice(0, 61)}`;
  }
  // Backward compatibility for pre-v2 64-hex hashes computed with recursive canonicalization
  return storedHash === digest;
}

export { deriveSubKey } from '@sidomni/database';

export function serializeBigInts<T>(obj: T): T {
  return JSON.parse(
    JSON.stringify(obj, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
  ) as T;
}

export interface InvoiceItemSnapshot {
  orderItemId: string;
  sku: string;
  productName: string;
  hsnCode: string | null;
  gstRateBps: number;
  quantity: number;
  unitPricePaise: string;
  discountPaise: string;
  taxablePaise: string;
  cgstPaise: string;
  sgstPaise: string;
  igstPaise: string;
  lineTotalPaise: string;
}

export function buildInvoiceHtmlDocument(params: {
  documentType: 'TAX_INVOICE' | 'CREDIT_NOTE';
  invoiceNumber: string;
  orderNumber: string;
  financialYear: string;
  status: string;
  issuedAt: Date;
  sellerName: string;
  sellerGstin?: string | null;
  customerName: string;
  customerGstin?: string | null;
  addressText?: string | null;
  items: InvoiceItemSnapshot[];
  subtotalPaise: bigint;
  discountPaise: bigint;
  cgstPaise: bigint;
  sgstPaise: bigint;
  igstPaise: bigint;
  shippingPaise: bigint;
  totalPaise: bigint;
}): string {
  const titleLabel = params.documentType === 'CREDIT_NOTE' ? 'Credit Note' : 'Tax Invoice';
  const rowsHtml = params.items
    .map(
      (it) =>
        `<tr><td>${escapeHtml(it.sku)}</td><td>${escapeHtml(it.productName)}</td><td>${escapeHtml(it.hsnCode ?? '—')}</td><td style="text-align:right">${String(it.quantity)}</td><td style="text-align:right">${formatPaise(it.taxablePaise)}</td><td style="text-align:right">${(it.gstRateBps / 100).toFixed(2)}%</td><td style="text-align:right">${formatPaise(it.lineTotalPaise)}</td></tr>`,
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
  <title>${escapeHtml(titleLabel)} ${escapeHtml(params.invoiceNumber)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #151918; margin: 32px; font-size: 13px; }
    h1 { font-size: 20px; margin: 0 0 6px; }
    .meta { margin: 4px 0; color: #303A34; }
    table { width: 100%; border-collapse: collapse; margin-top: 16px; }
    th, td { border: 1px solid #E2E8E5; padding: 8px; text-align: left; }
    th { background: #EDF2EF; }
    .totals { margin-top: 16px; text-align: right; }
    .notice { margin-top: 24px; font-size: 11px; color: #64706B; }
  </style>
</head>
<body>
  <h1>${escapeHtml(params.sellerName)} — ${escapeHtml(titleLabel)}</h1>
  <p class="meta"><strong>Document #:</strong> ${escapeHtml(params.invoiceNumber)} | <strong>Order #:</strong> ${escapeHtml(params.orderNumber)} | <strong>FY:</strong> ${escapeHtml(params.financialYear)} | <strong>Status:</strong> ${escapeHtml(params.status)}</p>
  <p class="meta"><strong>Issued:</strong> ${escapeHtml(params.issuedAt.toISOString())}${params.sellerGstin ? ` | <strong>Seller GSTIN:</strong> ${escapeHtml(params.sellerGstin)}` : ''}</p>
  <p class="meta"><strong>Customer:</strong> ${escapeHtml(params.customerName)}${params.customerGstin ? ` | <strong>Customer GSTIN:</strong> ${escapeHtml(params.customerGstin)}` : ''}</p>
  ${params.addressText ? `<p class="meta"><strong>Shipping Address:</strong> ${escapeHtml(params.addressText)}</p>` : ''}
  <table>
    <thead><tr><th>SKU</th><th>Item</th><th>HSN</th><th>Qty</th><th>Taxable</th><th>GST</th><th>Total</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="totals">
    <p>Subtotal: ${formatPaise(params.subtotalPaise)} | Discount: ${formatPaise(params.discountPaise)}</p>
    <p>CGST: ${formatPaise(params.cgstPaise)} | SGST: ${formatPaise(params.sgstPaise)} | IGST: ${formatPaise(params.igstPaise)} | Shipping: ${formatPaise(params.shippingPaise)}</p>
    <p><strong>Grand Total: ${formatPaise(params.totalPaise)}</strong></p>
  </div>
  <p class="notice">Note: GST computations are provisional and subject to chartered accountant / tax advisor validation prior to statutory filing.</p>
</body>
</html>`;
}

export function buildPackingSlipHtmlDocument(params: {
  sellerName: string;
  shipmentNumber: string;
  orderNumber: string;
  locationLabel: string;
  carrierName: string | null;
  trackingNumber: string | null;
  dispatchedAt: Date | null;
  customerName: string;
  addressText: string | null;
  items: Array<{ sku: string; productName: string; quantity: number }>;
}): string {
  const rowsHtml = params.items
    .map(
      (it) =>
        `<tr><td>${escapeHtml(it.sku)}</td><td>${escapeHtml(it.productName)}</td><td style="text-align:right">${String(it.quantity)}</td></tr>`,
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
  <title>Packing Slip ${escapeHtml(params.shipmentNumber)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #151918; margin: 32px; font-size: 13px; }
    h1 { font-size: 20px; margin: 0 0 6px; }
    .meta { margin: 4px 0; color: #303A34; }
    table { width: 100%; border-collapse: collapse; margin-top: 16px; }
    th, td { border: 1px solid #E2E8E5; padding: 8px; text-align: left; }
    th { background: #EDF2EF; }
  </style>
</head>
<body>
  <h1>${escapeHtml(params.sellerName)} — Packing Slip</h1>
  <p class="meta"><strong>Shipment #:</strong> ${escapeHtml(params.shipmentNumber)} | <strong>Order #:</strong> ${escapeHtml(params.orderNumber)}</p>
  <p class="meta"><strong>Warehouse:</strong> ${escapeHtml(params.locationLabel)} | <strong>Carrier:</strong> ${escapeHtml(params.carrierName ?? 'Direct')} | <strong>Tracking:</strong> ${escapeHtml(params.trackingNumber ?? '—')}</p>
  <p class="meta"><strong>Dispatched:</strong> ${escapeHtml(params.dispatchedAt ? params.dispatchedAt.toISOString() : 'Pending')}</p>
  <p class="meta"><strong>Recipient:</strong> ${escapeHtml(params.customerName)}${params.addressText ? ` — ${escapeHtml(params.addressText)}` : ''}</p>
  <table>
    <thead><tr><th>SKU</th><th>Product</th><th style="text-align:right">Qty</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</body>
</html>`;
}
