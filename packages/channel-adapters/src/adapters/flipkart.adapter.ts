import { z } from 'zod';
import {
  CHANNEL_ADAPTER_CONTRACT_VERSION,
  DEFAULT_FIELD_OWNERSHIP_POLICY,
  type AdapterCallContext,
  type ChannelAdapter,
  type ChannelCapabilities,
  type NormalizedChannelInventoryUpdate,
  type NormalizedChannelListing,
  type NormalizedChannelOrder,
  type NormalizedChannelShipmentUpdate,
  type NormalizedWebhookEvent,
  type PaginatedResult,
  type SyncOperationResult,
  type VerifyConnectionResult,
  type WebhookVerificationResult,
} from '../contracts';
import {
  FLIPKART_API_HOSTS,
  RateLimitedError,
  SsrfBlockedError,
  isLocalhostTestAllowed,
  safeChannelFetch,
  withRateLimitBackoff,
} from '../security';
import {
  ProviderSchemaError,
  asStr,
  normalizedOrderSchema,
  parseMoneyToPaise,
  validateProviderData,
} from './shared';

const fkTokenSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().positive(),
});

const fkTokenCache = new Map<string, { accessToken: string; expiresAtMs: number }>();

export function clearFlipkartTokenCache(accountId?: string): void {
  if (!accountId) {
    fkTokenCache.clear();
    return;
  }
  for (const key of fkTokenCache.keys()) {
    if (key.startsWith(`${accountId}:`)) {
      fkTokenCache.delete(key);
    }
  }
}

export class FlipkartAdapter implements ChannelAdapter {
  readonly platform = 'FLIPKART' as const;
  readonly contractVersion = CHANNEL_ADAPTER_CONTRACT_VERSION;

  getCapabilities(): ChannelCapabilities {
    return {
      verifyConnection: true,
      fetchOrders: true,
      fetchOrderDetails: true,
      fetchListings: true,
      publishListing: false,
      updateListing: false,
      updateInventory: true,
      updatePrice: false,
      fetchReturns: true,
      fetchSettlements: false,
      createShipment: true,
      fetchShippingLabel: false,
      updateTracking: true,
      supportsWebhooks: false,
      supportsOAuthTokenRefresh: true,
    };
  }

  getDefaultFieldOwnership() {
    return DEFAULT_FIELD_OWNERSHIP_POLICY;
  }

  private resolveBaseUrl(ctx: AdapterCallContext): string {
    const override = ctx.credentials.flipkartBaseUrl?.trim().replace(/\/+$/, '');
    if (override) {
      if (isLocalhostTestAllowed(ctx.allowInsecureLocalhostForTest) || override.startsWith('https://')) {
        return override;
      }
      throw new Error('Flipkart Seller API baseUrl must use HTTPS');
    }
    return 'https://api.flipkart.net/sellers';
  }

  private async getAccessToken(ctx: AdapterCallContext): Promise<string> {
    const directToken = ctx.credentials.flipkartAccessToken?.trim();
    const appId = ctx.credentials.flipkartAppId?.trim();
    const appSecret = ctx.credentials.flipkartAppSecret?.trim();

    if (appId && appSecret) {
      const cacheKey = `${ctx.accountId}:${appId}`;
      const cached = fkTokenCache.get(cacheKey);
      if (cached && cached.expiresAtMs > Date.now() + 60_000) {
        return cached.accessToken;
      }
      const baseUrl = this.resolveBaseUrl(ctx);
      const tokenUrl = `${baseUrl}/oauth-service/oauth/token?grant_type=client_credentials&scope=Seller_Api`;
      const basic = Buffer.from(`${appId}:${appSecret}`, 'utf8').toString('base64');
      const res = await safeChannelFetch(tokenUrl, {
        method: 'GET',
        headers: { Authorization: `Basic ${basic}`, Accept: 'application/json' },
        timeoutMs: ctx.timeoutMs,
        allowInsecureLocalhostForTest: ctx.allowInsecureLocalhostForTest,
        allowedHosts: FLIPKART_API_HOSTS,
      });
      if (res.status === 401 || res.status === 403) {
        fkTokenCache.delete(cacheKey);
        throw new Error(`AUTH_EXPIRED: Flipkart OAuth failed (${String(res.status)})`);
      }
      if (!res.ok) {
        throw new Error(`Flipkart OAuth HTTP ${String(res.status)}`);
      }
      const parsed = validateProviderData(fkTokenSchema, await res.json(), 'FLIPKART');
      fkTokenCache.set(cacheKey, {
        accessToken: parsed.access_token,
        expiresAtMs: Date.now() + parsed.expires_in * 1000,
      });
      return parsed.access_token;
    }

    if (directToken) return directToken;
    throw new Error('AUTH_INVALID: Flipkart appId/appSecret or accessToken is required');
  }

  private async fkRequest<T>(
    ctx: AdapterCallContext,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const baseUrl = this.resolveBaseUrl(ctx);
    const url = path.startsWith('http') ? path : `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`;

    return withRateLimitBackoff(async () => {
      for (let authAttempt = 0; authAttempt < 2; authAttempt++) {
        const token = await this.getAccessToken(ctx);
        const res = await safeChannelFetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          timeoutMs: ctx.timeoutMs,
          allowInsecureLocalhostForTest: ctx.allowInsecureLocalhostForTest,
          allowedHosts: FLIPKART_API_HOSTS,
        });

        if (res.status === 429) {
          const retryAfter = Number(res.headers.get('Retry-After') ?? '2') || 2;
          throw new RateLimitedError(retryAfter, 'Flipkart Seller API rate limit exceeded');
        }
        if (res.status === 401 || res.status === 403) {
          clearFlipkartTokenCache(ctx.accountId);
          if (authAttempt === 0) {
            continue;
          }
          throw new Error(`AUTH_EXPIRED: Flipkart Seller API unauthorized (${String(res.status)})`);
        }
        if (!res.ok) {
          throw new Error(`Flipkart Seller API HTTP ${String(res.status)}`);
        }
        const json = (await res.json()) as T;
        if (json === null || typeof json !== 'object') {
          throw new ProviderSchemaError('FLIPKART', 'Expected JSON object response');
        }
        return json;
      }
      throw new Error('AUTH_EXPIRED: Flipkart Seller API unauthorized');
    });
  }

  async verifyConnection(ctx: AdapterCallContext): Promise<VerifyConnectionResult> {
    try {
      const res = await this.fkRequest<{
        shipments?: Array<Record<string, unknown>>;
        hasMore?: boolean;
      }>(ctx, 'POST', '/v3/shipments/filter', {
        filter: { type: 'preDispatch', states: ['APPROVED', 'PACKED'] },
        pagination: { pageSize: 1 },
      });
      if (!Array.isArray(res.shipments)) {
        return { connected: false, errorCode: 'AUTH_INVALID', message: 'Invalid Flipkart shipments filter response' };
      }
      const locId = ctx.credentials.flipkartLocationId?.trim() || 'FK-LOC-DEFAULT';
      return {
        connected: true,
        accountLabel: `Flipkart Seller (${ctx.credentials.sellerId?.trim() || locId})`,
        externalShopId: ctx.credentials.sellerId?.trim() || locId,
        locations: [{ id: locId, name: 'Flipkart Seller Location', active: true }],
        message: 'Connected to Flipkart Seller API v3',
      };
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        return { connected: false, errorCode: 'SSRF_BLOCKED', message: err.message };
      }
      if (err instanceof RateLimitedError) {
        return { connected: false, errorCode: 'RATE_LIMITED', message: err.message };
      }
      const msg = err instanceof Error ? err.message : 'Flipkart connection failed';
      return {
        connected: false,
        errorCode: msg.includes('AUTH_EXPIRED')
          ? 'AUTH_EXPIRED'
          : msg.includes('AUTH_INVALID')
            ? 'AUTH_INVALID'
            : 'NETWORK_ERROR',
        message: msg,
      };
    }
  }

  async fetchOrders(
    ctx: AdapterCallContext,
    params: { since?: Date; cursor?: string; limit?: number },
  ): Promise<PaginatedResult<NormalizedChannelOrder>> {
    const path = params.cursor ? params.cursor : '/v3/shipments/filter';
    const body = params.cursor
      ? undefined
      : {
          filter: {
            type: 'preDispatch',
            ...(params.since ? { orderDate: { fromDate: params.since.toISOString() } } : {}),
          },
          pagination: { pageSize: Math.min(20, Math.max(1, params.limit ?? 20)) },
        };

    const res = await this.fkRequest<{
      shipments?: Array<Record<string, unknown>>;
      hasMore?: boolean;
      nextPageUrl?: string | null;
    }>(ctx, params.cursor ? 'GET' : 'POST', path, body);

    const shipments = res.shipments ?? [];
    const orders: NormalizedChannelOrder[] = [];

    for (const s of shipments) {
      const orderItems = (s.orderItems as Array<Record<string, unknown>> | undefined) ?? [];
      const firstItem = orderItems[0];
      const extOrderId = asStr(s.orderId ?? firstItem?.orderId ?? s.shipmentId);
      if (!extOrderId) continue;

      const rawStatus = asStr(firstItem?.status ?? s.status, 'APPROVED').toUpperCase();
      const fulfilmentStatus: NormalizedChannelOrder['fulfilmentStatus'] =
        rawStatus === 'CANCELLED'
          ? 'CANCELLED'
          : rawStatus === 'DELIVERED' || rawStatus === 'SHIPPED'
            ? 'FULFILLED'
            : 'UNFULFILLED';

      let subtotalPaise = 0;
      let discountPaise = 0;
      let shippingPaise = 0;
      let totalPaise = 0;

      const items = orderItems.map((oi) => {
        const qty = Math.max(1, Number(oi.quantity ?? 1));
        const price = (oi.priceComponents as Record<string, unknown> | undefined) ?? {};
        const sellingPrice = parseMoneyToPaise(price.sellingPrice as number | string | undefined);
        const shipCharge = parseMoneyToPaise(price.shippingCharge as number | string | undefined);
        const disc = parseMoneyToPaise(price.flipkartDiscount as number | string | undefined);
        const lineTotal = parseMoneyToPaise(price.totalPrice as number | string | undefined) || sellingPrice * qty;

        subtotalPaise += sellingPrice * qty;
        discountPaise += disc;
        shippingPaise += shipCharge;
        totalPaise += lineTotal;

        return {
          externalLineId: asStr(oi.orderItemId, extOrderId),
          externalProductId: oi.fsn ? asStr(oi.fsn) : undefined,
          externalVariantId: oi.listingId ? asStr(oi.listingId) : undefined,
          externalSku: asStr(oi.sku).trim(),
          title: asStr(oi.title, 'Flipkart Item'),
          quantity: qty,
          fulfilledQuantity: fulfilmentStatus === 'FULFILLED' ? qty : 0,
          unitPricePaise: sellingPrice,
          discountPaise: disc,
          taxPaise: 0,
        };
      });

      const buyer = s.buyerDetails as Record<string, unknown> | undefined;
      const addr = (s.deliveryAddress ?? buyer) as Record<string, unknown> | undefined;
      const fulType = asStr(s.fulfilmentType ?? firstItem?.fulfilmentType, 'NON_FBF').toUpperCase();

      const normOrder: NormalizedChannelOrder = {
        externalOrderId: extOrderId,
        externalOrderNumber: asStr(s.shipmentId, extOrderId),
        currency: 'INR',
        financialStatus: rawStatus === 'CANCELLED' ? 'VOIDED' : 'PAID',
        fulfilmentStatus,
        fulfilmentChannel: fulType === 'FBF' ? 'AFN' : 'SELLER',
        gstType: 'INTRA_STATE',
        subtotalPaise,
        discountPaise,
        taxPaise: 0,
        shippingPaise,
        totalPaise: totalPaise || subtotalPaise - discountPaise + shippingPaise,
        customer: buyer?.firstName || addr?.firstName
          ? {
              externalCustomerId: asStr(buyer?.contactNumber ?? extOrderId),
              fullName: `${asStr(buyer?.firstName ?? addr?.firstName)} ${asStr(buyer?.lastName ?? addr?.lastName)}`.trim(),
            }
          : undefined,
        shippingAddress: addr
          ? {
              recipientName: asStr(addr.firstName, 'Flipkart Customer'),
              line1: asStr(addr.addressLine1, ''),
              line2: typeof addr.addressLine2 === 'string' ? addr.addressLine2 : undefined,
              city: asStr(addr.city, ''),
              state: asStr(addr.state, ''),
              pincode: asStr(addr.pinCode ?? addr.pincode, ''),
              country: 'IN',
            }
          : undefined,
        items,
        createdAt: asStr(firstItem?.orderDate ?? s.dispatchByDate, new Date().toISOString()),
        updatedAt: asStr(s.updatedAt ?? firstItem?.orderDate, new Date().toISOString()),
      };

      orders.push(validateProviderData<NormalizedChannelOrder>(normalizedOrderSchema, normOrder, 'FLIPKART'));
    }

    return {
      items: orders,
      nextCursor: res.hasMore && res.nextPageUrl ? res.nextPageUrl : null,
    };
  }

  async fetchListings(
    ctx: AdapterCallContext,
    params: { since?: Date; cursor?: string; limit?: number },
  ): Promise<PaginatedResult<NormalizedChannelListing>> {
    const res = await this.fkRequest<{
      available?: Record<string, {
        listing_id?: string;
        product_id?: string;
        price?: { selling_price?: number };
        locations?: Array<{ id?: string; inventory?: number }>;
      }>;
      nextPageUrl?: string | null;
    }>(ctx, 'POST', '/listings/v3/search', {
      pageSize: Math.min(50, Math.max(1, params.limit ?? 20)),
      ...(params.cursor ? { nextPageUrl: params.cursor } : {}),
    });

    const listings: NormalizedChannelListing[] = Object.entries(res.available ?? {}).map(([sku, info]) => ({
      externalProductId: info.product_id ?? sku,
      externalVariantId: info.listing_id ?? sku,
      externalSku: sku.trim(),
      title: sku.trim(),
      variantTitle: info.product_id ? `FSN ${info.product_id}` : 'Default',
      pricePaise: parseMoneyToPaise(info.price?.selling_price),
      inventoryQuantity: info.locations?.[0]?.inventory ?? null,
      updatedAt: new Date().toISOString(),
    }));

    return {
      items: listings,
      nextCursor: res.nextPageUrl ?? null,
    };
  }

  async updateInventory(
    ctx: AdapterCallContext,
    updates: NormalizedChannelInventoryUpdate[],
  ): Promise<SyncOperationResult> {
    if (updates.length === 0) return { success: true, processedCount: 0 };
    const defaultLoc = ctx.credentials.flipkartLocationId?.trim() || updates[0]?.locationExternalId;
    if (!defaultLoc) {
      throw new Error('Flipkart locationId is required for inventory updates');
    }

    const payload: Record<string, unknown> = {};
    for (const u of updates) {
      if (!u.externalProductId) {
        throw new Error(`Flipkart updateInventory requires FSN (externalProductId) for SKU '${u.externalSku}'`);
      }
      payload[u.externalSku] = {
        product_id: u.externalProductId,
        locations: [{ id: u.locationExternalId || defaultLoc, inventory: Math.max(0, u.availableQty) }],
      };
    }

    const res = await this.fkRequest<Record<string, { status?: string; errors?: unknown[] }>>(
      ctx,
      'POST',
      '/listings/v3/update/inventory',
      payload,
    );

    const failed = Object.entries(res).filter(([, v]) => v.status && v.status.toUpperCase() === 'FAILURE');
    if (failed.length > 0) {
      throw new Error(`Flipkart inventory update failed for ${failed.map(([sku]) => sku).join(', ')}`);
    }
    return { success: true, processedCount: updates.length };
  }

  async updateTracking(
    ctx: AdapterCallContext,
    shipment: NormalizedChannelShipmentUpdate,
  ): Promise<SyncOperationResult> {
    await this.fkRequest<Record<string, unknown>>(ctx, 'POST', '/v3/shipments/dispatch', {
      shipmentIds: [shipment.externalOrderId],
      trackingNumber: shipment.trackingNumber,
      carrierName: shipment.carrierName,
    });
    return { success: true, processedCount: 1 };
  }

  verifyWebhookSignature(): WebhookVerificationResult {
    return { valid: false, reason: 'Flipkart Seller API uses authorized polling rather than inbound webhooks' };
  }

  parseWebhookEvent(): NormalizedWebhookEvent {
    throw new Error('Flipkart Seller API webhook parsing is not supported');
  }
}
