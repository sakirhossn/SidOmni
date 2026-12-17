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
  AMAZON_LWA_HOSTS,
  AMAZON_SP_API_HOSTS,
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

const SP_API_REGIONS: Record<string, string> = {
  IN: 'https://sellingpartnerapi-eu.amazon.com',
  EU: 'https://sellingpartnerapi-eu.amazon.com',
  NA: 'https://sellingpartnerapi-na.amazon.com',
  FE: 'https://sellingpartnerapi-fe.amazon.com',
};

const lwaTokenSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().positive(),
});

const tokenCache = new Map<string, { accessToken: string; expiresAtMs: number }>();

export function clearAmazonTokenCache(accountId?: string): void {
  if (!accountId) {
    tokenCache.clear();
    return;
  }
  for (const key of tokenCache.keys()) {
    if (key.startsWith(`${accountId}:`)) {
      tokenCache.delete(key);
    }
  }
}

export class AmazonAdapter implements ChannelAdapter {
  readonly platform = 'AMAZON' as const;
  readonly contractVersion = CHANNEL_ADAPTER_CONTRACT_VERSION;

  getCapabilities(): ChannelCapabilities {
    return {
      verifyConnection: true,
      fetchOrders: true,
      fetchOrderDetails: true,
      fetchListings: true,
      publishListing: false,
      updateListing: true,
      updateInventory: true,
      updatePrice: false,
      fetchReturns: false,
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
    const override = ctx.credentials.spApiEndpoint?.trim().replace(/\/+$/, '');
    if (override) {
      if (isLocalhostTestAllowed(ctx.allowInsecureLocalhostForTest) || override.startsWith('https://')) {
        return override;
      }
      throw new Error('Amazon SP-API endpoint must use HTTPS');
    }
    const region = (ctx.credentials.spApiRegion ?? 'IN').toUpperCase();
    return SP_API_REGIONS[region] ?? 'https://sellingpartnerapi-eu.amazon.com';
  }

  private async getLwaAccessToken(ctx: AdapterCallContext): Promise<string> {
    const clientId = ctx.credentials.lwaClientId?.trim();
    const clientSecret = ctx.credentials.lwaClientSecret?.trim();
    const refreshToken = ctx.credentials.lwaRefreshToken?.trim();
    if (!clientId || !clientSecret || !refreshToken) {
      throw new Error('AUTH_INVALID: Amazon LWA clientId, clientSecret, and refreshToken are required');
    }

    const cacheKey = `${ctx.accountId}:${refreshToken.slice(-8)}`;
    const cached = tokenCache.get(cacheKey);
    if (cached && cached.expiresAtMs > Date.now() + 60_000) {
      return cached.accessToken;
    }

    const tokenUrl = ctx.credentials.lwaTokenUrl?.trim() || 'https://api.amazon.com/auth/o2/token';
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }).toString();

    const res = await safeChannelFetch(tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body,
      timeoutMs: ctx.timeoutMs,
      allowInsecureLocalhostForTest: ctx.allowInsecureLocalhostForTest,
      allowedHosts: AMAZON_LWA_HOSTS,
    });

    if (res.status === 400 || res.status === 401 || res.status === 403) {
      tokenCache.delete(cacheKey);
      throw new Error(`AUTH_EXPIRED: Amazon LWA token exchange failed (${String(res.status)})`);
    }
    if (!res.ok) {
      throw new Error(`Amazon LWA HTTP ${String(res.status)}`);
    }

    const parsed = validateProviderData(lwaTokenSchema, await res.json(), 'AMAZON');
    tokenCache.set(cacheKey, {
      accessToken: parsed.access_token,
      expiresAtMs: Date.now() + parsed.expires_in * 1000,
    });
    return parsed.access_token;
  }

  private async spRequest<T>(
    ctx: AdapterCallContext,
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const baseUrl = this.resolveBaseUrl(ctx);
    const url = `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`;

    return withRateLimitBackoff(async () => {
      for (let authAttempt = 0; authAttempt < 2; authAttempt++) {
        const accessToken = await this.getLwaAccessToken(ctx);
        const res = await safeChannelFetch(url, {
          method,
          headers: {
            'x-amz-access-token': accessToken,
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          timeoutMs: ctx.timeoutMs,
          allowInsecureLocalhostForTest: ctx.allowInsecureLocalhostForTest,
          allowedHosts: AMAZON_SP_API_HOSTS,
        });

        if (res.status === 429 || res.status === 503) {
          const retryAfter = Number(res.headers.get('Retry-After') ?? '2') || 2;
          throw new RateLimitedError(retryAfter, `Amazon SP-API throttled (${String(res.status)})`);
        }
        if (res.status === 401 || res.status === 403) {
          clearAmazonTokenCache(ctx.accountId);
          if (authAttempt === 0) {
            continue;
          }
          throw new Error(`AUTH_EXPIRED: Amazon SP-API unauthorized (${String(res.status)})`);
        }
        if (!res.ok) {
          throw new Error(`Amazon SP-API HTTP ${String(res.status)}`);
        }
        const json = (await res.json()) as { errors?: Array<{ code?: string; message?: string }> } & T;
        if (Array.isArray(json.errors) && json.errors.length > 0) {
          throw new ProviderSchemaError('AMAZON', json.errors[0]?.message ?? 'SP-API returned errors');
        }
        return json;
      }
      throw new Error('AUTH_EXPIRED: Amazon SP-API unauthorized');
    });
  }

  async verifyConnection(ctx: AdapterCallContext): Promise<VerifyConnectionResult> {
    try {
      const data = await this.spRequest<{
        payload?: Array<{
          marketplace?: { id?: string; name?: string; countryCode?: string; defaultCurrencyCode?: string };
          participation?: { isParticipating?: boolean; hasSuspendedListings?: boolean };
        }>;
      }>(ctx, 'GET', '/sellers/v1/marketplaceParticipations');

      const participations = data.payload ?? [];
      if (!Array.isArray(participations) || participations.length === 0) {
        return { connected: false, errorCode: 'AUTH_INVALID', message: 'No Amazon marketplace participations found' };
      }

      const targetMkt = ctx.credentials.marketplaceId?.trim() || 'A21TJRUUN4KGV';
      const active =
        participations.find((p) => p.marketplace?.id === targetMkt) ?? participations[0];

      return {
        connected: true,
        accountLabel: `${active?.marketplace?.name ?? 'Amazon Seller'} (${ctx.credentials.sellerId ?? 'SP-API'})`,
        externalShopId: ctx.credentials.sellerId?.trim() || active?.marketplace?.id,
        locations: participations.map((p) => ({
          id: p.marketplace?.id ?? 'A21TJRUUN4KGV',
          name: p.marketplace?.name ?? 'Amazon Marketplace',
          active: p.participation?.isParticipating ?? true,
        })),
        message: 'Connected to Amazon Selling Partner API (LWA OAuth)',
      };
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        return { connected: false, errorCode: 'SSRF_BLOCKED', message: err.message };
      }
      if (err instanceof RateLimitedError) {
        return { connected: false, errorCode: 'RATE_LIMITED', message: err.message };
      }
      const msg = err instanceof Error ? err.message : 'Amazon connection failed';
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
    const marketplaceId = ctx.credentials.marketplaceId?.trim() || 'A21TJRUUN4KGV';
    const qs = new URLSearchParams({ MarketplaceIds: marketplaceId });
    if (params.cursor) {
      qs.set('NextToken', params.cursor);
    } else if (params.since) {
      qs.set('LastUpdatedAfter', params.since.toISOString());
    }
    if (params.limit) {
      qs.set('MaxResultsPerPage', String(Math.min(100, Math.max(1, params.limit))));
    }

    const res = await this.spRequest<{
      payload?: {
        NextToken?: string;
        Orders?: Array<Record<string, unknown>>;
      };
    }>(ctx, 'GET', `/orders/v0/orders?${qs.toString()}`);

    const rawOrders = res.payload?.Orders ?? [];
    const items: NormalizedChannelOrder[] = [];

    for (const o of rawOrders) {
      const orderId = asStr(o.AmazonOrderId);
      if (!orderId) continue;

      const itemsRes = await this.spRequest<{
        payload?: { OrderItems?: Array<Record<string, unknown>> };
      }>(ctx, 'GET', `/orders/v0/orders/${encodeURIComponent(orderId)}/orderItems`);

      const rawItems = itemsRes.payload?.OrderItems ?? [];
      const orderStatus = asStr(o.OrderStatus, 'Unshipped').toUpperCase();
      const fulChannel = asStr(o.FulfillmentChannel, 'MFN').toUpperCase() === 'AFN' ? 'AFN' : 'MFN';

      let subtotalPaise = 0;
      let discountPaise = 0;
      let taxPaise = 0;
      let shippingPaise = 0;

      const normItems = rawItems.map((li) => {
        const qty = Math.max(1, Number(li.QuantityOrdered ?? 1));
        const shipped = Math.max(0, Math.min(qty, Number(li.QuantityShipped ?? 0)));
        const itemPrice = (li.ItemPrice as { Amount?: string } | undefined)?.Amount;
        const itemTax = (li.ItemTax as { Amount?: string } | undefined)?.Amount;
        const promoDisc = (li.PromotionDiscount as { Amount?: string } | undefined)?.Amount;
        const shipPrice = (li.ShippingPrice as { Amount?: string } | undefined)?.Amount;

        const lineGrossPaise = parseMoneyToPaise(itemPrice);
        const unitPricePaise = qty > 0 ? Math.round(lineGrossPaise / qty) : lineGrossPaise;
        const lineTaxPaise = parseMoneyToPaise(itemTax);
        const lineDiscountPaise = parseMoneyToPaise(promoDisc);
        const lineShipPaise = parseMoneyToPaise(shipPrice);

        subtotalPaise += unitPricePaise * qty;
        discountPaise += lineDiscountPaise;
        taxPaise += lineTaxPaise;
        shippingPaise += lineShipPaise;

        return {
          externalLineId: asStr(li.OrderItemId, asStr(li.SellerSKU, orderId)),
          externalProductId: li.ASIN ? asStr(li.ASIN) : undefined,
          externalVariantId: li.ASIN ? asStr(li.ASIN) : undefined,
          externalSku: asStr(li.SellerSKU).trim(),
          title: asStr(li.Title, 'Amazon Item'),
          quantity: qty,
          fulfilledQuantity: orderStatus === 'SHIPPED' ? qty : shipped,
          unitPricePaise,
          discountPaise: lineDiscountPaise,
          taxPaise: lineTaxPaise,
        };
      });

      const orderTotalObj = o.OrderTotal as { Amount?: string; CurrencyCode?: string } | undefined;
      const totalPaise = orderTotalObj?.Amount
        ? parseMoneyToPaise(orderTotalObj.Amount)
        : subtotalPaise - discountPaise + taxPaise + shippingPaise;

      const addr = o.ShippingAddress as Record<string, unknown> | undefined;
      const buyerInfo = o.BuyerInfo as Record<string, unknown> | undefined;

      const fulfilmentStatus: NormalizedChannelOrder['fulfilmentStatus'] =
        orderStatus === 'CANCELED' || orderStatus === 'CANCELLED'
          ? 'CANCELLED'
          : orderStatus === 'SHIPPED'
            ? 'FULFILLED'
            : orderStatus === 'PARTIALLYSHIPPED'
              ? 'PARTIAL'
              : 'UNFULFILLED';

      const normOrder: NormalizedChannelOrder = {
        externalOrderId: orderId,
        externalOrderNumber: orderId,
        currency: asStr(orderTotalObj?.CurrencyCode, 'INR'),
        financialStatus:
          orderStatus === 'CANCELED' || orderStatus === 'CANCELLED'
            ? 'VOIDED'
            : orderStatus === 'PENDING'
              ? 'PENDING'
              : 'PAID',
        fulfilmentStatus,
        fulfilmentChannel: fulChannel,
        gstType: 'INTRA_STATE',
        subtotalPaise,
        discountPaise,
        taxPaise,
        shippingPaise,
        totalPaise,
        customer: buyerInfo?.BuyerName || addr?.Name
          ? {
              externalCustomerId: asStr(buyerInfo?.BuyerEmail ?? orderId),
              fullName: asStr(buyerInfo?.BuyerName ?? addr?.Name, 'Amazon Buyer'),
            }
          : undefined,
        shippingAddress: addr
          ? {
              recipientName: asStr(addr.Name, 'Amazon Recipient'),
              line1: asStr(addr.AddressLine1, 'Restricted / Masked'),
              line2: typeof addr.AddressLine2 === 'string' ? addr.AddressLine2 : undefined,
              city: asStr(addr.City, ''),
              state: asStr(addr.StateOrRegion, ''),
              pincode: asStr(addr.PostalCode, ''),
              country: asStr(addr.CountryCode, 'IN'),
            }
          : undefined,
        items: normItems,
        createdAt: asStr(o.PurchaseDate, new Date().toISOString()),
        updatedAt: asStr(o.LastUpdateDate ?? o.PurchaseDate, new Date().toISOString()),
      };

      items.push(validateProviderData<NormalizedChannelOrder>(normalizedOrderSchema, normOrder, 'AMAZON'));
    }

    return {
      items,
      nextCursor: res.payload?.NextToken ?? null,
    };
  }

  async fetchListings(
    ctx: AdapterCallContext,
    params: { since?: Date; cursor?: string; limit?: number },
  ): Promise<PaginatedResult<NormalizedChannelListing>> {
    const sellerId = ctx.credentials.sellerId?.trim();
    if (!sellerId) {
      throw new Error('Amazon sellerId is required for fetchListings');
    }
    const marketplaceId = ctx.credentials.marketplaceId?.trim() || 'A21TJRUUN4KGV';
    const qs = new URLSearchParams({
      marketplaceIds: marketplaceId,
      includedData: 'summaries,attributes,fulfillmentAvailability',
      pageSize: String(Math.min(20, Math.max(1, params.limit ?? 20))),
    });
    if (params.cursor) qs.set('pageToken', params.cursor);

    const res = await this.spRequest<{
      items?: Array<{
        sku?: string;
        summaries?: Array<{ asin?: string; itemName?: string; lastUpdatedDate?: string }>;
        fulfillmentAvailability?: Array<{ quantity?: number }>;
      }>;
      pagination?: { nextToken?: string };
    }>(ctx, 'GET', `/listings/2021-08-01/items/${encodeURIComponent(sellerId)}?${qs.toString()}`);

    const listings: NormalizedChannelListing[] = (res.items ?? []).map((item) => {
      const summary = item.summaries?.[0];
      const qty = item.fulfillmentAvailability?.[0]?.quantity;
      return {
        externalProductId: summary?.asin ?? item.sku ?? '',
        externalVariantId: summary?.asin ?? item.sku ?? '',
        externalSku: (item.sku ?? '').trim(),
        title: summary?.itemName ?? item.sku ?? 'Amazon Listing',
        variantTitle: summary?.asin ? `ASIN ${summary.asin}` : 'Default',
        pricePaise: 0,
        inventoryQuantity: typeof qty === 'number' ? qty : null,
        updatedAt: summary?.lastUpdatedDate ?? new Date().toISOString(),
      };
    });

    return {
      items: listings,
      nextCursor: res.pagination?.nextToken ?? null,
    };
  }

  async updateInventory(
    ctx: AdapterCallContext,
    updates: NormalizedChannelInventoryUpdate[],
  ): Promise<SyncOperationResult> {
    if (updates.length === 0) return { success: true, processedCount: 0 };
    const sellerId = ctx.credentials.sellerId?.trim();
    if (!sellerId) {
      throw new Error('Amazon sellerId is required for inventory updates');
    }
    const marketplaceId = ctx.credentials.marketplaceId?.trim() || 'A21TJRUUN4KGV';

    let processed = 0;
    for (const u of updates) {
      const res = await this.spRequest<{ status?: string }>(
        ctx,
        'PATCH',
        `/listings/2021-08-01/items/${encodeURIComponent(sellerId)}/${encodeURIComponent(u.externalSku)}?marketplaceIds=${encodeURIComponent(marketplaceId)}`,
        {
          productType: 'PRODUCT',
          patches: [
            {
              op: 'replace',
              path: '/attributes/fulfillment_availability',
              value: [{ fulfillment_channel_code: 'DEFAULT', quantity: Math.max(0, u.availableQty) }],
            },
          ],
        },
      );
      if (res.status && !['ACCEPTED', 'VALID'].includes(res.status.toUpperCase())) {
        throw new Error(`Amazon Listings PATCH rejected for SKU ${u.externalSku}: ${res.status}`);
      }
      processed++;
    }
    return { success: true, processedCount: processed };
  }

  async updateTracking(
    ctx: AdapterCallContext,
    shipment: NormalizedChannelShipmentUpdate,
  ): Promise<SyncOperationResult> {
    const marketplaceId = ctx.credentials.marketplaceId?.trim() || 'A21TJRUUN4KGV';
    const orderItems = (shipment.items ?? [])
      .filter((i): i is typeof i & { externalLineId: string } => Boolean(i.externalLineId))
      .map((i) => ({ orderItemId: i.externalLineId, quantity: i.quantity }));

    await this.spRequest<Record<string, unknown>>(
      ctx,
      'POST',
      `/orders/v0/orders/${encodeURIComponent(shipment.externalOrderId)}/shipmentConfirmation`,
      {
        marketplaceId,
        packageDetail: {
          packageReferenceId: '1',
          carrierCode: shipment.carrierName,
          trackingNumber: shipment.trackingNumber,
          shipDate: new Date().toISOString(),
          orderItems,
        },
      },
    );
    return { success: true, processedCount: 1 };
  }

  verifyWebhookSignature(): WebhookVerificationResult {
    return { valid: false, reason: 'Amazon SP-API uses LWA OAuth polling / SQS notifications rather than direct HTTP webhooks' };
  }

  parseWebhookEvent(): NormalizedWebhookEvent {
    throw new Error('Amazon SP-API direct HTTP webhook parsing is not supported');
  }
}
