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
import { RateLimitedError, SsrfBlockedError, safeChannelFetch, withRateLimitBackoff } from '../security';
import { asStr, getHeader, normalizedOrderSchema, parseMoneyToPaise, validateProviderData, verifyHmacBase64 } from './shared';

export class WooCommerceAdapter implements ChannelAdapter {
  readonly platform = 'WOOCOMMERCE' as const;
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
      fetchReturns: false,
      fetchSettlements: false,
      createShipment: false,
      fetchShippingLabel: false,
      updateTracking: true,
      supportsWebhooks: true,
      supportsOAuthTokenRefresh: false,
    };
  }

  getDefaultFieldOwnership() {
    return DEFAULT_FIELD_OWNERSHIP_POLICY;
  }

  private buildBaseUrl(ctx: AdapterCallContext): string {
    const raw = (ctx.credentials.storeUrl ?? '').trim().replace(/\/+$/, '');
    if (!raw) throw new Error('WooCommerce storeUrl is required');
    return `${raw}/wp-json/wc/v3`;
  }

  private async requestJson<T>(ctx: AdapterCallContext, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
    const key = ctx.credentials.consumerKey?.trim();
    const secret = ctx.credentials.consumerSecret?.trim();
    if (!key || !secret) throw new Error('WooCommerce consumerKey and consumerSecret are required');
    const authHeader = `Basic ${Buffer.from(`${key}:${secret}`, 'utf8').toString('base64')}`;
    const url = `${this.buildBaseUrl(ctx)}${path}`;

    return withRateLimitBackoff(async () => {
      const res = await safeChannelFetch(url, {
        method: init?.method ?? 'GET',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: init?.body ? JSON.stringify(init.body) : undefined,
        timeoutMs: ctx.timeoutMs,
        allowInsecureLocalhostForTest: ctx.allowInsecureLocalhostForTest,
      });
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('Retry-After') ?? '2') || 2;
        throw new RateLimitedError(retryAfter);
      }
      if (!res.ok) {
        throw new Error(`WooCommerce HTTP ${String(res.status)}`);
      }
      return (await res.json()) as T;
    });
  }

  async verifyConnection(ctx: AdapterCallContext): Promise<VerifyConnectionResult> {
    try {
      await this.requestJson<unknown[]>(ctx, '/orders?per_page=1');
      return {
        connected: true,
        accountLabel: ctx.credentials.storeUrl,
        message: 'Connected to WooCommerce REST API v3',
      };
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        return { connected: false, errorCode: 'SSRF_BLOCKED', message: err.message };
      }
      if (err instanceof RateLimitedError) {
        return { connected: false, errorCode: 'RATE_LIMITED', message: err.message };
      }
      const msg = err instanceof Error ? err.message : 'WooCommerce connection failed';
      return {
        connected: false,
        errorCode: msg.includes('401') || msg.includes('403') ? 'AUTH_INVALID' : 'NETWORK_ERROR',
        message: msg,
      };
    }
  }

  private normalizeOrder(o: Record<string, unknown>): NormalizedChannelOrder {
    const lineItems = (o.line_items as Array<Record<string, unknown>> | undefined) ?? [];
    const shipping = (o.shipping as Record<string, unknown> | undefined) ?? undefined;
    const billing = (o.billing as Record<string, unknown> | undefined) ?? undefined;
    const status = asStr(o.status, 'pending').toLowerCase();

    const norm: NormalizedChannelOrder = {
      externalOrderId: asStr(o.id),
      externalOrderNumber: asStr(o.number ?? o.id),
      currency: asStr(o.currency, 'INR'),
      financialStatus: o.date_paid ? 'PAID' : status === 'refunded' ? 'REFUNDED' : 'PENDING',
      fulfilmentStatus: status === 'cancelled' ? 'CANCELLED' : status === 'completed' ? 'FULFILLED' : 'UNFULFILLED',
      gstType: 'INTRA_STATE',
      subtotalPaise: parseMoneyToPaise(o.total as string | undefined) - parseMoneyToPaise(o.total_tax as string | undefined),
      discountPaise: parseMoneyToPaise(o.discount_total as string | undefined),
      taxPaise: parseMoneyToPaise(o.total_tax as string | undefined),
      shippingPaise: parseMoneyToPaise(o.shipping_total as string | undefined),
      totalPaise: parseMoneyToPaise(o.total as string | undefined),
      customer: billing
        ? {
            externalCustomerId: o.customer_id ? asStr(o.customer_id) : undefined,
            fullName: `${asStr(billing.first_name)} ${asStr(billing.last_name)}`.trim() || 'WooCommerce Customer',
            email: typeof billing.email === 'string' ? billing.email : undefined,
            phone: typeof billing.phone === 'string' ? billing.phone : undefined,
          }
        : undefined,
      shippingAddress: shipping
        ? {
            recipientName: `${asStr(shipping.first_name)} ${asStr(shipping.last_name)}`.trim() || 'Recipient',
            line1: asStr(shipping.address_1),
            line2: typeof shipping.address_2 === 'string' ? shipping.address_2 : undefined,
            city: asStr(shipping.city),
            state: asStr(shipping.state),
            pincode: asStr(shipping.postcode),
            country: typeof shipping.country === 'string' ? shipping.country : 'IN',
          }
        : undefined,
      items: lineItems.map((li) => ({
        externalLineId: asStr(li.id),
        externalProductId: li.product_id ? asStr(li.product_id) : undefined,
        externalVariantId: li.variation_id ? asStr(li.variation_id) : undefined,
        externalSku: asStr(li.sku).trim(),
        title: asStr(li.name, 'Item'),
        quantity: Number(li.quantity ?? 1),
        unitPricePaise: parseMoneyToPaise(li.price as string | number | undefined),
        discountPaise: 0,
        taxPaise: parseMoneyToPaise(li.total_tax as string | undefined),
      })),
      createdAt: asStr(o.date_created_gmt ?? o.date_created, new Date().toISOString()),
      updatedAt: asStr(o.date_modified_gmt ?? o.date_modified, new Date().toISOString()),
    };
    return validateProviderData<NormalizedChannelOrder>(normalizedOrderSchema, norm, 'WOOCOMMERCE');
  }

  async fetchOrders(
    ctx: AdapterCallContext,
    params: { since?: Date; cursor?: string; limit?: number },
  ): Promise<PaginatedResult<NormalizedChannelOrder>> {
    const page = Number(params.cursor ?? '1') || 1;
    const perPage = Math.min(100, params.limit ?? 50);
    const qs = new URLSearchParams({
      page: String(page),
      per_page: String(perPage),
      ...(params.since ? { modified_after: params.since.toISOString() } : {}),
    });
    const rows = await this.requestJson<Array<Record<string, unknown>>>(ctx, `/orders?${qs.toString()}`);
    return {
      items: rows.map((r) => this.normalizeOrder(r)),
      nextCursor: rows.length >= perPage ? String(page + 1) : null,
    };
  }

  async fetchListings(
    ctx: AdapterCallContext,
    params: { since?: Date; cursor?: string; limit?: number },
  ): Promise<PaginatedResult<NormalizedChannelListing>> {
    const page = Number(params.cursor ?? '1') || 1;
    const perPage = Math.min(100, params.limit ?? 50);
    const qs = new URLSearchParams({ page: String(page), per_page: String(perPage) });
    const rows = await this.requestJson<Array<Record<string, unknown>>>(ctx, `/products?${qs.toString()}`);
    const items: NormalizedChannelListing[] = [];

    for (const p of rows) {
      const pId = asStr(p.id);
      const pType = asStr(p.type, 'simple').toLowerCase();
      if (pType === 'variable') {
        for (let varPage = 1; ; varPage++) {
          const vars = await this.requestJson<Array<Record<string, unknown>>>(
            ctx,
            `/products/${encodeURIComponent(pId)}/variations?page=${String(varPage)}&per_page=100`,
          );
          for (const v of vars) {
            items.push({
              externalProductId: pId,
              externalVariantId: asStr(v.id),
              externalSku: asStr(v.sku).trim(),
              title: asStr(p.name),
              variantTitle: asStr(v.name, `Variation ${asStr(v.id)}`),
              pricePaise: parseMoneyToPaise(v.price as string | undefined),
              inventoryQuantity: typeof v.stock_quantity === 'number' ? v.stock_quantity : null,
              updatedAt: asStr(v.date_modified_gmt ?? p.date_modified_gmt, new Date().toISOString()),
            });
          }
          if (vars.length < 100) break;
        }
      } else {
        items.push({
          externalProductId: pId,
          externalVariantId: pId,
          externalSku: asStr(p.sku).trim(),
          title: asStr(p.name),
          variantTitle: 'Default',
          pricePaise: parseMoneyToPaise(p.price as string | undefined),
          inventoryQuantity: typeof p.stock_quantity === 'number' ? p.stock_quantity : null,
          updatedAt: asStr(p.date_modified_gmt, new Date().toISOString()),
        });
      }
    }

    return {
      items,
      nextCursor: rows.length >= perPage ? String(page + 1) : null,
    };
  }

  async updateInventory(
    ctx: AdapterCallContext,
    updates: NormalizedChannelInventoryUpdate[],
  ): Promise<SyncOperationResult> {
    let processed = 0;
    for (const u of updates) {
      const targetId = u.externalVariantId ?? u.externalProductId;
      if (!targetId) {
        throw new Error(`WooCommerce updateInventory missing externalProductId/externalVariantId for SKU '${u.externalSku}'`);
      }
      const isVariation =
        Boolean(u.externalProductId) &&
        Boolean(u.externalVariantId) &&
        u.externalProductId !== u.externalVariantId;
      const endpoint = isVariation
        ? `/products/${encodeURIComponent(u.externalProductId ?? '')}/variations/${encodeURIComponent(u.externalVariantId ?? '')}`
        : `/products/${encodeURIComponent(targetId)}`;
      await this.requestJson(ctx, endpoint, {
        method: 'PUT',
        body: { manage_stock: true, stock_quantity: u.availableQty },
      });
      processed++;
    }
    return { success: true, processedCount: processed };
  }

  async updateTracking(
    ctx: AdapterCallContext,
    shipment: NormalizedChannelShipmentUpdate,
  ): Promise<SyncOperationResult> {
    await this.requestJson(ctx, `/orders/${encodeURIComponent(shipment.externalOrderId)}/notes`, {
      method: 'POST',
      body: {
        note: `Shipped via ${shipment.carrierName}. Tracking #: ${shipment.trackingNumber}`,
        customer_note: true,
      },
    });
    return { success: true, processedCount: 1 };
  }

  verifyWebhookSignature(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
    secret: string,
  ): WebhookVerificationResult {
    const sig = getHeader(headers, 'X-WC-Webhook-Signature');
    const eventId = getHeader(headers, 'X-WC-Webhook-Delivery-ID') ?? getHeader(headers, 'X-WC-Webhook-ID');
    const topic = getHeader(headers, 'X-WC-Webhook-Topic');
    if (!sig || !secret) {
      return { valid: false, reason: 'Missing X-WC-Webhook-Signature or webhook secret' };
    }
    if (!verifyHmacBase64(rawBody, secret, sig)) {
      return { valid: false, reason: 'Invalid WooCommerce webhook signature' };
    }
    return { valid: true, externalEventId: eventId, topic };
  }

  parseWebhookEvent(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): NormalizedWebhookEvent {
    const payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
    const rawTopic = (getHeader(headers, 'X-WC-Webhook-Topic') ?? '').toLowerCase();
    const externalEventId =
      getHeader(headers, 'X-WC-Webhook-Delivery-ID') ??
      `${rawTopic || 'wc'}:${asStr(payload.id, String(Date.now()))}:${asStr(payload.date_modified_gmt)}`;

    const topic: NormalizedWebhookEvent['topic'] =
      rawTopic === 'order.created'
        ? 'ORDER_CREATED'
        : rawTopic === 'order.deleted'
          ? 'ORDER_CANCELLED'
          : rawTopic.startsWith('order.')
            ? 'ORDER_UPDATED'
            : rawTopic.startsWith('product.')
              ? 'PRODUCT_UPDATED'
              : 'UNKNOWN';

    return {
      externalEventId,
      topic,
      occurredAt: asStr(payload.date_modified_gmt ?? payload.date_created_gmt, new Date().toISOString()),
      externalOrderId: payload.id ? asStr(payload.id) : undefined,
      order: topic === 'ORDER_CREATED' || topic === 'ORDER_UPDATED' || topic === 'ORDER_CANCELLED'
        ? this.normalizeOrder(payload)
        : undefined,
    };
  }
}
