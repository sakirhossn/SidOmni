export const CHANNEL_ADAPTER_CONTRACT_VERSION = '2026-12-01' as const;

export type ChannelPlatform = 'SHOPIFY' | 'WOOCOMMERCE' | 'CUSTOM_WEB' | 'AMAZON' | 'FLIPKART' | 'MEESHO';

export interface ChannelCapabilities {
  verifyConnection: boolean;
  fetchOrders: boolean;
  fetchOrderDetails: boolean;
  fetchListings: boolean;
  publishListing: boolean;
  updateListing: boolean;
  updateInventory: boolean;
  updatePrice: boolean;
  fetchReturns: boolean;
  fetchSettlements: boolean;
  createShipment: boolean;
  fetchShippingLabel: boolean;
  updateTracking: boolean;
  supportsWebhooks: boolean;
  supportsOAuthTokenRefresh: boolean;
}

export type FieldOwner = 'SIDOMNI' | 'CHANNEL' | 'CHANNEL_INITIAL_ONLY';

export interface FieldOwnershipPolicy {
  orders: FieldOwner;
  customerAndAddress: FieldOwner;
  inventoryQty: FieldOwner;
  orderFulfilmentStatus: FieldOwner;
  trackingAndShipment: FieldOwner;
  catalogueTitleAndSku: FieldOwner;
  sellingPrice: FieldOwner;
}

export const DEFAULT_FIELD_OWNERSHIP_POLICY: FieldOwnershipPolicy = {
  orders: 'CHANNEL',
  customerAndAddress: 'CHANNEL',
  inventoryQty: 'SIDOMNI',
  orderFulfilmentStatus: 'SIDOMNI',
  trackingAndShipment: 'SIDOMNI',
  catalogueTitleAndSku: 'CHANNEL_INITIAL_ONLY',
  sellingPrice: 'CHANNEL_INITIAL_ONLY',
};

export interface ChannelCredentialsPayload {
  // Shopify
  shopDomain?: string;
  accessToken?: string;
  apiVersion?: string;
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
  // WooCommerce
  storeUrl?: string;
  consumerKey?: string;
  consumerSecret?: string;
  // Custom Website
  baseUrl?: string;
  apiKey?: string;
  healthPath?: string;
  ordersPath?: string;
  listingsPath?: string;
  inventoryPath?: string;
  trackingPath?: string;
  // Amazon SP-API (LWA OAuth)
  lwaClientId?: string;
  lwaClientSecret?: string;
  lwaRefreshToken?: string;
  sellerId?: string;
  marketplaceId?: string;
  spApiRegion?: 'IN' | 'EU' | 'NA' | 'FE';
  spApiEndpoint?: string;
  lwaTokenUrl?: string;
  // Flipkart Seller API
  flipkartAppId?: string;
  flipkartAppSecret?: string;
  flipkartAccessToken?: string;
  flipkartRefreshToken?: string;
  flipkartLocationId?: string;
  flipkartBaseUrl?: string;
  // Meesho
  supplierId?: string;
  apiAccessApproved?: boolean;
  apiAccessStatus?: 'FILE_BASED' | 'API_ACCESS_PENDING' | 'APPROVED';
  // Shared webhook secret
  webhookSecret?: string;
}

export interface AdapterCallContext {
  organizationId: string;
  accountId: string;
  platform: ChannelPlatform;
  credentials: ChannelCredentialsPayload;
  allowInsecureLocalhostForTest?: boolean;
  timeoutMs?: number;
}

export interface VerifyConnectionResult {
  connected: boolean;
  accountLabel?: string;
  externalShopId?: string;
  locations?: Array<{ id: string; name: string; active: boolean }>;
  scopes?: string[];
  errorCode?: 'AUTH_EXPIRED' | 'AUTH_INVALID' | 'RATE_LIMITED' | 'SSRF_BLOCKED' | 'NETWORK_ERROR';
  message: string;
}

export interface NormalizedChannelOrderItem {
  externalLineId: string;
  externalProductId?: string;
  externalVariantId?: string;
  externalSku: string;
  title: string;
  quantity: number;
  fulfilledQuantity?: number;
  unitPricePaise: number;
  discountPaise: number;
  taxPaise: number;
}

export interface NormalizedChannelOrder {
  externalOrderId: string;
  externalOrderNumber: string;
  currency: string;
  financialStatus: 'PENDING' | 'PAID' | 'REFUNDED' | 'VOIDED';
  fulfilmentStatus: 'UNFULFILLED' | 'PARTIAL' | 'FULFILLED' | 'CANCELLED';
  fulfilmentChannel?: 'MFN' | 'AFN' | 'SELLER' | 'MARKETPLACE';
  gstType: 'INTRA_STATE' | 'INTER_STATE';
  subtotalPaise: number;
  discountPaise: number;
  taxPaise: number;
  shippingPaise: number;
  totalPaise: number;
  customer?: {
    externalCustomerId?: string;
    fullName: string;
    email?: string;
    phone?: string;
  };
  shippingAddress?: {
    recipientName: string;
    phone?: string;
    line1: string;
    line2?: string;
    city: string;
    state: string;
    stateCode?: string;
    pincode: string;
    country?: string;
  };
  items: NormalizedChannelOrderItem[];
  createdAt: string;
  updatedAt: string;
}

export interface NormalizedChannelListing {
  externalProductId: string;
  externalVariantId: string;
  externalInventoryItemId?: string;
  externalSku: string;
  title: string;
  variantTitle: string;
  pricePaise: number;
  inventoryQuantity: number | null;
  updatedAt: string;
}

export interface NormalizedChannelInventoryUpdate {
  externalProductId?: string;
  externalVariantId?: string;
  externalInventoryItemId?: string;
  externalSku: string;
  availableQty: number;
  locationExternalId?: string;
}

export interface NormalizedChannelShipmentUpdate {
  externalOrderId: string;
  carrierName: string;
  trackingNumber: string;
  trackingUrl?: string;
  items?: Array<{ externalLineId?: string; externalSku: string; quantity: number }>;
}

export interface PaginatedResult<T> {
  items: T[];
  nextCursor: string | null;
}

export interface SyncOperationResult {
  success: boolean;
  processedCount: number;
  retryAfterSeconds?: number;
  errorCode?: 'AUTH_EXPIRED' | 'RATE_LIMITED' | 'VALIDATION_ERROR' | 'UPSTREAM_ERROR';
  message?: string;
}

export interface WebhookVerificationResult {
  valid: boolean;
  reason?: string;
  externalEventId?: string;
  topic?: string;
}

export interface NormalizedWebhookEvent {
  externalEventId: string;
  topic: 'ORDER_CREATED' | 'ORDER_UPDATED' | 'ORDER_CANCELLED' | 'PRODUCT_UPDATED' | 'UNKNOWN';
  occurredAt: string;
  order?: NormalizedChannelOrder;
  externalOrderId?: string;
}

export interface ChannelAdapter {
  readonly platform: ChannelPlatform;
  readonly contractVersion: string;
  getCapabilities(): ChannelCapabilities;
  getDefaultFieldOwnership(): FieldOwnershipPolicy;
  verifyConnection(ctx: AdapterCallContext): Promise<VerifyConnectionResult>;
  fetchOrders(
    ctx: AdapterCallContext,
    params: { since?: Date; cursor?: string; limit?: number },
  ): Promise<PaginatedResult<NormalizedChannelOrder>>;
  fetchListings(
    ctx: AdapterCallContext,
    params: { since?: Date; cursor?: string; limit?: number },
  ): Promise<PaginatedResult<NormalizedChannelListing>>;
  updateInventory(
    ctx: AdapterCallContext,
    updates: NormalizedChannelInventoryUpdate[],
  ): Promise<SyncOperationResult>;
  updateTracking(
    ctx: AdapterCallContext,
    shipment: NormalizedChannelShipmentUpdate,
  ): Promise<SyncOperationResult>;
  verifyWebhookSignature(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
    secret: string,
  ): WebhookVerificationResult;
  parseWebhookEvent(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): NormalizedWebhookEvent;
}
