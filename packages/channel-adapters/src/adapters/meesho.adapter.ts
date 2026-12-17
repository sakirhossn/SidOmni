import {
  CHANNEL_ADAPTER_CONTRACT_VERSION,
  DEFAULT_FIELD_OWNERSHIP_POLICY,
  type AdapterCallContext,
  type ChannelAdapter,
  type ChannelCapabilities,
  type NormalizedChannelOrder,
  type NormalizedWebhookEvent,
  type PaginatedResult,
  type SyncOperationResult,
  type VerifyConnectionResult,
  type WebhookVerificationResult,
} from '../contracts';
import { normalizedOrderSchema, parseMoneyToPaise, validateProviderData } from './shared';

export interface MeeshoParsedOrderRow {
  rowNumber: number;
  subOrderNo: string;
  sku: string;
  productName: string;
  quantity: number;
  unitPricePaise: number;
  discountPaise: number;
  taxPaise: number;
  shippingPaise: number;
  reasonForCreditEntry: string;
  orderDate: string;
  customerState: string;
  city: string;
  pincode: string;
  awbNumber?: string;
  courierPartner?: string;
}

/**
 * Normalizes a Meesho Orders CSV/Excel row into a SidOmni NormalizedChannelOrder.
 * Supports standard Meesho Supplier Panel export columns:
 * - "Sub Order No" / "sub_order_no"
 * - "SKU" / "sku"
 * - "Product Name" / "product_name"
 * - "Quantity" / "quantity"
 * - "Supplier Listed Price (Incl. GST)" / "Listed Price" / "unit_price"
 * - "Supplier Discounted Price (Incl. GST)" / "discounted_price"
 * - "Reason for Credit Entry" / "Order Status" / "status" (DELIVERED, SHIPPED, READY_TO_SHIP, CANCELLED, RTO, RETURN)
 * - "Order Date" / "order_date"
 * - "Customer State" / "state"
 */
export function normalizeMeeshoOrderRow(raw: Record<string, string>, rowNumber: number): {
  valid: boolean;
  error?: string;
  order?: NormalizedChannelOrder;
  statusTag?: string;
  awbNumber?: string;
  courierPartner?: string;
} {
  const getCol = (...names: string[]): string => {
    for (const n of names) {
      for (const [k, v] of Object.entries(raw)) {
        if (k.trim().toLowerCase() === n.toLowerCase()) return v.trim();
      }
    }
    return '';
  };

  const subOrderNo = getCol('Sub Order No', 'sub_order_no', 'Order ID', 'order_id');
  const sku = getCol('SKU', 'sku', 'Supplier SKU', 'supplier_sku');
  if (!subOrderNo) {
    return { valid: false, error: `Row ${String(rowNumber)}: Missing Sub Order No` };
  }
  if (!sku) {
    return { valid: false, error: `Row ${String(rowNumber)}: Missing SKU for ${subOrderNo}` };
  }

  const qtyRaw = Number(getCol('Quantity', 'quantity', 'Qty') || '1');
  if (!Number.isInteger(qtyRaw) || qtyRaw <= 0) {
    return { valid: false, error: `Row ${String(rowNumber)}: Invalid quantity for ${subOrderNo}` };
  }

  const listedPriceStr = getCol(
    'Supplier Listed Price (Incl. GST)',
    'Listed Price',
    'Unit Price',
    'unit_price',
    'Price',
  );
  const discountedPriceStr = getCol(
    'Supplier Discounted Price (Incl. GST)',
    'Discounted Price',
    'discounted_price',
  );
  const unitPricePaise = parseMoneyToPaise(discountedPriceStr || listedPriceStr || '0');
  const rawListedPaise = parseMoneyToPaise(listedPriceStr || discountedPriceStr || '0');
  const listedPaise = Math.max(rawListedPaise, unitPricePaise);
  const discountPaise = Math.max(0, (listedPaise - unitPricePaise) * qtyRaw);

  const statusRaw = getCol('Reason for Credit Entry', 'Order Status', 'status', 'Status').toUpperCase();
  const isCancelled = statusRaw.includes('CANCEL');
  const isDelivered = statusRaw.includes('DELIVERED');
  const isShipped = statusRaw.includes('SHIPPED') || statusRaw.includes('DISPATCH');
  const isReturned = statusRaw.includes('RTO') || statusRaw.includes('RETURN');

  const fulfilmentStatus: NormalizedChannelOrder['fulfilmentStatus'] = isCancelled
    ? 'CANCELLED'
    : isDelivered || isShipped || isReturned
      ? 'FULFILLED'
      : 'UNFULFILLED';

  const orderDateRaw = getCol('Order Date', 'order_date', 'Created At');
  const parsedDate = orderDateRaw && !Number.isNaN(Date.parse(orderDateRaw))
    ? new Date(orderDateRaw).toISOString()
    : new Date().toISOString();

  const productName = getCol('Product Name', 'product_name', 'Title', 'title') || sku;
  const state = getCol('Customer State', 'State', 'state') || 'Unknown';
  const city = getCol('City', 'city') || '';
  const pincode = getCol('Pincode', 'pincode', 'Pin Code') || '';
  const awbNumber = getCol('AWB Number', 'awb_number', 'Tracking Number', 'tracking_number') || undefined;
  const courierPartner = getCol('Courier Partner', 'courier_partner', 'Carrier') || undefined;

  const subtotalPaise = listedPaise * qtyRaw;
  const totalPaise = unitPricePaise * qtyRaw;

  const norm: NormalizedChannelOrder = {
    externalOrderId: subOrderNo,
    externalOrderNumber: subOrderNo,
    currency: 'INR',
    financialStatus: isCancelled ? 'VOIDED' : 'PAID',
    fulfilmentStatus,
    fulfilmentChannel: 'MARKETPLACE',
    gstType: 'INTRA_STATE',
    subtotalPaise,
    discountPaise,
    taxPaise: 0,
    shippingPaise: 0,
    totalPaise,
    customer: {
      externalCustomerId: subOrderNo,
      fullName: `Meesho Buyer (${subOrderNo})`,
    },
    shippingAddress: {
      recipientName: `Meesho Buyer (${subOrderNo})`,
      line1: city ? `${city}, ${state}` : state,
      city,
      state,
      pincode,
      country: 'IN',
    },
    items: [
      {
        externalLineId: `${subOrderNo}:1`,
        externalSku: sku,
        title: productName,
        quantity: qtyRaw,
        fulfilledQuantity: fulfilmentStatus === 'FULFILLED' ? qtyRaw : 0,
        unitPricePaise: listedPaise,
        discountPaise,
        taxPaise: 0,
      },
    ],
    createdAt: parsedDate,
    updatedAt: parsedDate,
  };

  try {
    validateProviderData(normalizedOrderSchema, norm, 'MEESHO');
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : 'Invalid Meesho order row',
    };
  }
  return {
    valid: true,
    order: norm,
    statusTag: statusRaw || 'PENDING',
    awbNumber,
    courierPartner,
  };
}

export class MeeshoAdapter implements ChannelAdapter {
  readonly platform = 'MEESHO' as const;
  readonly contractVersion = CHANNEL_ADAPTER_CONTRACT_VERSION;

  getCapabilities(): ChannelCapabilities {
    return {
      verifyConnection: false,
      fetchOrders: false,
      fetchOrderDetails: false,
      fetchListings: false,
      publishListing: false,
      updateListing: false,
      updateInventory: false,
      updatePrice: false,
      fetchReturns: false,
      fetchSettlements: false,
      createShipment: false,
      fetchShippingLabel: false,
      updateTracking: false,
      supportsWebhooks: false,
      supportsOAuthTokenRefresh: false,
    };
  }

  getDefaultFieldOwnership() {
    return DEFAULT_FIELD_OWNERSHIP_POLICY;
  }

  verifyConnection(_ctx: AdapterCallContext): Promise<VerifyConnectionResult> {
    return Promise.resolve({
      connected: false,
      errorCode: 'AUTH_INVALID',
      message: 'Meesho does not provide a public self-serve Seller API; use structured CSV/Excel file-based integration unless partner API access is approved.',
    });
  }

  fetchOrders(): Promise<PaginatedResult<NormalizedChannelOrder>> {
    return Promise.reject(
      new Error('Meesho live API order polling is unavailable without approved partner API access; use Meesho CSV/Excel import.'),
    );
  }

  fetchListings(): Promise<PaginatedResult<never>> {
    return Promise.reject(
      new Error('Meesho live API listing pull is unavailable without approved partner API access; use Meesho CSV/Excel import.'),
    );
  }

  updateInventory(): Promise<SyncOperationResult> {
    return Promise.resolve({
      success: false,
      processedCount: 0,
      errorCode: 'VALIDATION_ERROR',
      message: 'Meesho live API inventory push is unavailable; export Meesho inventory update CSV/Excel instead.',
    });
  }

  updateTracking(): Promise<SyncOperationResult> {
    return Promise.resolve({
      success: false,
      processedCount: 0,
      errorCode: 'VALIDATION_ERROR',
      message: 'Meesho live API tracking push is unavailable; import/export Meesho shipment files instead.',
    });
  }

  verifyWebhookSignature(): WebhookVerificationResult {
    return { valid: false, reason: 'Meesho does not support inbound webhooks' };
  }

  parseWebhookEvent(): NormalizedWebhookEvent {
    throw new Error('Meesho does not support inbound webhooks');
  }
}
