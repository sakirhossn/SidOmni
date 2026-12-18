import type { StatusTone } from '@/components/ui/badge';

const INR_FORMATTER = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * Formats integer paise into Indian Rupee notation (e.g. ₹12,600.00).
 */
export function formatInrFromPaise(paise: number | string | bigint | null | undefined): string {
  if (paise === null || paise === undefined || paise === '') return '₹0.00';
  const num = typeof paise === 'bigint' ? Number(paise) : Number(paise);
  if (!Number.isFinite(num)) return '₹0.00';
  return INR_FORMATTER.format(num / 100);
}

const ENUM_LABELS: Record<string, string> = {
  // Channels & integration modes
  LOCAL_SHOP: 'Local Shop',
  CUSTOM_WEB: 'Custom Website',
  FILE_BASED: 'File-Based',
  API_ACCESS_PENDING: 'Credentials Required',
  SYNC_FAILED: 'Sync Failed',
  AUTH_EXPIRED: 'Auth Expired',
  PARTIALLY_SYNCED: 'Partially Synced',
  SYNCHRONIZING: 'Syncing',
  CONNECTED: 'Connected',
  DISCONNECTED: 'Disconnected',
  PAUSED: 'Paused',
  REVOKED: 'Revoked',

  // Orders & fulfilment
  DRAFT: 'Draft',
  CONFIRMED: 'Confirmed',
  ALLOCATED: 'Allocated',
  PARTIALLY_SHIPPED: 'Partially Shipped',
  SHIPPED: 'Shipped',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
  RETURN_REQUESTED: 'Return Requested',
  RETURNED: 'Returned',

  // Returns
  CUSTOMER_RETURN: 'Customer Return',
  RTO: 'Return to Origin (RTO)',
  DAMAGED_IN_TRANSIT: 'Damaged in Transit',
  REFUNDED: 'Refunded',
  INSPECTED: 'Inspected',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',

  // Inventory & valuation
  WEIGHTED_AVERAGE: 'Weighted Average',
  FIFO: 'First-In, First-Out',
  OPENING_STOCK: 'Opening Stock',
  STOCK_RECEIPT: 'Stock Receipt',
  STOCK_ISSUE: 'Stock Issue',
  POSITIVE_ADJUSTMENT: 'Positive Adjustment',
  NEGATIVE_ADJUSTMENT: 'Negative Adjustment',
  DAMAGE_MARK: 'Damaged Stock',
  DAMAGE_RECOVER: 'Damaged Recovery',
  TRANSFER_DISPATCH: 'Transfer Dispatch',
  TRANSFER_RECEIPT: 'Transfer Receipt',
  RESERVE: 'Order Reservation',
  RELEASE: 'Reservation Release',
  REVERSAL: 'Reversal',

  // Payments & settlements
  CASH: 'Cash',
  UPI: 'UPI',
  CARD_REF: 'Card / Reference',
  RECONCILED: 'Reconciled',
  PENDING_RECONCILIATION: 'Pending Reconciliation',
};

/**
 * Converts backend enum tokens (e.g. LOCAL_SHOP, PARTIALLY_SHIPPED) into readable UI labels
 * without modifying backend contracts.
 */
export function formatStatusLabel(value: string | null | undefined): string {
  if (!value) return '—';
  const trimmed = value.trim();
  if (ENUM_LABELS[trimmed]) return ENUM_LABELS[trimmed];
  return trimmed
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Maps common business statuses to accessible semantic StatusIndicator tones.
 */
export function getStatusTone(status: string | null | undefined): StatusTone {
  const s = (status ?? '').toUpperCase();
  if (['CONNECTED', 'DELIVERED', 'SHIPPED', 'COMPLETED', 'RECONCILED', 'APPROVED', 'ACTIVE', 'OPEN', 'PAID', 'REFUNDED'].includes(s)) {
    return 'success';
  }
  if (['ALLOCATED', 'PARTIALLY_SHIPPED', 'PARTIALLY_SYNCED', 'IN_PROGRESS', 'PICKED', 'PACKED', 'DISPATCHED', 'INSPECTED'].includes(s)) {
    return 'info';
  }
  if (['SYNCHRONIZING', 'QUEUED', 'PROCESSING'].includes(s)) {
    return 'automation';
  }
  if (['API_ACCESS_PENDING', 'PENDING', 'CONFIRMED', 'QC_PENDING', 'PENDING_APPROVAL', 'RETURN_REQUESTED', 'PAUSED', 'AUTH_EXPIRED'].includes(s)) {
    return 'warning';
  }
  if (['SYNC_FAILED', 'FAILED', 'DEAD_LETTER', 'CANCELLED', 'REJECTED', 'REVOKED', 'EXPIRED'].includes(s)) {
    return 'error';
  }
  return 'neutral';
}

const BREADCRUMB_LABELS: Record<string, string> = {
  overview: 'Overview',
  orders: 'Orders',
  returns: 'Returns & RTO',
  customers: 'Customers',
  pos: 'Point of Sale',
  catalogue: 'Products',
  categories: 'Categories',
  brands: 'Brands',
  barcodes: 'Barcode Labels',
  inventory: 'Inventory',
  movements: 'Stock Movements',
  adjustments: 'Adjustments',
  transfers: 'Transfers',
  locations: 'Locations',
  wms: 'Warehouse (WMS)',
  purchasing: 'Purchasing',
  channels: 'Sales Channels',
  imports: 'Import & Export',
  finance: 'Finance & GST',
  analytics: 'Analytics',
  settings: 'Settings',
  security: 'Security & MFA',
  roles: 'Roles & Access',
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function formatBreadcrumbSegment(segment: string): string {
  if (UUID_REGEX.test(segment)) return 'Details';
  const lower = segment.toLowerCase();
  if (BREADCRUMB_LABELS[lower]) return BREADCRUMB_LABELS[lower];
  return segment
    .split('-')
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}
