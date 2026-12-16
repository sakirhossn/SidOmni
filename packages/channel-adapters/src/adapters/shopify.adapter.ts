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
  RateLimitedError,
  SsrfBlockedError,
  isLocalhostTestAllowed,
  safeChannelFetch,
  withRateLimitBackoff,
} from '../security';
import { asStr, getHeader, normalizedOrderSchema, parseMoneyToPaise, validateProviderData, verifyHmacBase64 } from './shared';

export type ShopifyGidKind = 'Order' | 'LineItem' | 'Product' | 'ProductVariant' | 'InventoryItem' | 'Location' | 'Customer';

export function normalizeShopifyGid(raw: unknown, kind: ShopifyGidKind): string {
  const s = asStr(raw).trim();
  if (!s) return '';
  if (s.startsWith('gid://shopify/')) return s;
  if (/^\d+$/.test(s)) return `gid://shopify/${kind}/${s}`;
  return s;
}

function normalizeShopifyDomain(domain: string): string {
  const clean = domain.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!clean) throw new Error('Shopify shopDomain is required');
  return clean;
}

interface GraphQlResponse<T> {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
}

export class ShopifyAdapter implements ChannelAdapter {
  readonly platform = 'SHOPIFY' as const;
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
      createShipment: true,
      fetchShippingLabel: false,
      updateTracking: true,
      supportsWebhooks: true,
      supportsOAuthTokenRefresh: true,
    };
  }

  getDefaultFieldOwnership() {
    return DEFAULT_FIELD_OWNERSHIP_POLICY;
  }

  private buildOrigin(ctx: AdapterCallContext): string {
    const domain = normalizeShopifyDomain(ctx.credentials.shopDomain ?? '');
    const proto =
      isLocalhostTestAllowed(ctx.allowInsecureLocalhostForTest) &&
      (domain.startsWith('localhost') || domain.startsWith('127.0.0.1'))
        ? 'http'
        : 'https';
    return `${proto}://${domain}`;
  }

  private buildGraphQlUrl(ctx: AdapterCallContext): string {
    const apiVer = ctx.credentials.apiVersion?.trim() || '2025-10';
    return `${this.buildOrigin(ctx)}/admin/api/${apiVer}/graphql.json`;
  }

  private async graphql<T>(
    ctx: AdapterCallContext,
    query: string,
    variables: Record<string, unknown> = {},
  ): Promise<T> {
    const token = ctx.credentials.accessToken?.trim();
    if (!token) throw new Error('Shopify accessToken is required');
    const url = this.buildGraphQlUrl(ctx);

    return withRateLimitBackoff(async () => {
      const res = await safeChannelFetch(url, {
        method: 'POST',
        headers: {
          'X-Shopify-Access-Token': token,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ query, variables }),
        timeoutMs: ctx.timeoutMs,
        allowInsecureLocalhostForTest: ctx.allowInsecureLocalhostForTest,
        requiredHostSuffix: '.myshopify.com',
      });
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('Retry-After') ?? '2') || 2;
        throw new RateLimitedError(retryAfter);
      }
      if (!res.ok) {
        throw new Error(`Shopify GraphQL HTTP ${String(res.status)}`);
      }
      const parsed = (await res.json()) as GraphQlResponse<T>;
      if (parsed.errors && parsed.errors.length > 0) {
        const isThrottled = parsed.errors.some((e) => e.extensions?.code === 'THROTTLED');
        if (isThrottled) {
          throw new RateLimitedError(2, 'Shopify GraphQL API throttled');
        }
        throw new Error(`Shopify GraphQL error: ${parsed.errors[0]?.message ?? 'Unknown error'}`);
      }
      if (!parsed.data) {
        throw new Error('Shopify GraphQL response missing data');
      }
      return parsed.data;
    });
  }

  async verifyConnection(ctx: AdapterCallContext): Promise<VerifyConnectionResult> {
    try {
      const data = await this.graphql<{
        shop?: { id?: string; name?: string; myshopifyDomain?: string };
        locations?: { nodes?: Array<{ id: string; name: string; isActive: boolean }> };
      }>(
        ctx,
        `query VerifyShop {
          shop { id name myshopifyDomain }
          locations(first: 10) { nodes { id name isActive } }
        }`,
      );
      if (!data.shop?.id) {
        return { connected: false, errorCode: 'AUTH_INVALID', message: 'Invalid Shopify GraphQL shop response' };
      }
      return {
        connected: true,
        accountLabel: data.shop.name ?? data.shop.myshopifyDomain ?? ctx.credentials.shopDomain,
        externalShopId: data.shop.id,
        locations: (data.locations?.nodes ?? []).map((l) => ({
          id: l.id,
          name: l.name,
          active: l.isActive,
        })),
        message: 'Connected to Shopify GraphQL Admin API',
      };
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        return { connected: false, errorCode: 'SSRF_BLOCKED', message: err.message };
      }
      if (err instanceof RateLimitedError) {
        return { connected: false, errorCode: 'RATE_LIMITED', message: err.message };
      }
      const msg = err instanceof Error ? err.message : 'Shopify connection failed';
      return {
        connected: false,
        errorCode: msg.includes('401') || msg.includes('403') ? 'AUTH_EXPIRED' : 'NETWORK_ERROR',
        message: msg,
      };
    }
  }

  private normalizeGraphQlOrder(o: Record<string, unknown>): NormalizedChannelOrder {
    const lineNodes =
      (o.lineItems as { nodes?: Array<Record<string, unknown>> } | undefined)?.nodes ??
      (o.line_items as Array<Record<string, unknown>> | undefined) ??
      [];
    const addr = (o.shippingAddress ?? o.shipping_address) as Record<string, unknown> | undefined;
    const cust = o.customer as Record<string, unknown> | undefined;

    const moneyAmount = (set: unknown): string | undefined => {
      if (!set || typeof set !== 'object') return undefined;
      const shopMoney = (set as { shopMoney?: { amount?: string }; shop_money?: { amount?: string } }).shopMoney ??
        (set as { shop_money?: { amount?: string } }).shop_money;
      return shopMoney?.amount;
    };

    const finRaw = asStr(o.displayFinancialStatus ?? o.financial_status, 'PENDING').toUpperCase();
    const fulRaw = asStr(o.displayFulfillmentStatus ?? o.fulfillment_status, 'UNFULFILLED').toUpperCase();

    const extOrderId = normalizeShopifyGid(o.id, 'Order');
    const extOrderNum = asStr(o.name ?? o.order_number ?? o.id);
    const fulStatus: NormalizedChannelOrder['fulfilmentStatus'] =
      o.cancelledAt || o.cancelled_at
        ? 'CANCELLED'
        : fulRaw === 'FULFILLED'
          ? 'FULFILLED'
          : fulRaw === 'PARTIALLY_FULFILLED' || fulRaw === 'PARTIAL'
            ? 'PARTIAL'
            : 'UNFULFILLED';

    const normalized: NormalizedChannelOrder = {
      externalOrderId: extOrderId,
      externalOrderNumber: extOrderNum,
      currency: asStr(o.currencyCode ?? o.currency, 'INR'),
      financialStatus:
        finRaw === 'PAID'
          ? 'PAID'
          : finRaw === 'REFUNDED'
            ? 'REFUNDED'
            : finRaw === 'VOIDED'
              ? 'VOIDED'
              : 'PENDING',
      fulfilmentStatus: fulStatus,
      fulfilmentChannel: 'SELLER',
      gstType: 'INTRA_STATE',
      subtotalPaise: parseMoneyToPaise(
        moneyAmount(o.subtotalPriceSet) ?? (o.subtotal_price as string | undefined),
      ),
      discountPaise: parseMoneyToPaise(
        moneyAmount(o.totalDiscountsSet) ?? (o.total_discounts as string | undefined),
      ),
      taxPaise: parseMoneyToPaise(moneyAmount(o.totalTaxSet) ?? (o.total_tax as string | undefined)),
      shippingPaise: parseMoneyToPaise(
        moneyAmount(o.totalShippingPriceSet ?? o.total_shipping_price_set),
      ),
      totalPaise: parseMoneyToPaise(moneyAmount(o.totalPriceSet) ?? (o.total_price as string | undefined)),
      customer: cust
        ? {
            externalCustomerId: cust.id ? normalizeShopifyGid(cust.id, 'Customer') : undefined,
            fullName:
              `${asStr(cust.firstName ?? cust.first_name)} ${asStr(cust.lastName ?? cust.last_name)}`.trim() ||
              'Shopify Customer',
            email: typeof cust.email === 'string' ? cust.email : undefined,
            phone: typeof cust.phone === 'string' ? cust.phone : undefined,
          }
        : undefined,
      shippingAddress: addr
        ? {
            recipientName: asStr(addr.name, 'Recipient'),
            phone: typeof addr.phone === 'string' ? addr.phone : undefined,
            line1: asStr(addr.address1),
            line2: typeof addr.address2 === 'string' ? addr.address2 : undefined,
            city: asStr(addr.city),
            state: asStr(addr.province),
            stateCode:
              typeof addr.provinceCode === 'string'
                ? addr.provinceCode
                : typeof addr.province_code === 'string'
                  ? addr.province_code
                  : undefined,
            pincode: asStr(addr.zip),
            country:
              typeof addr.countryCodeV2 === 'string'
                ? addr.countryCodeV2
                : typeof addr.country_code === 'string'
                  ? addr.country_code
                  : 'IN',
          }
        : undefined,
      items: lineNodes.map((li) => {
        const variant = li.variant as { id?: string; product?: { id?: string } } | undefined;
        const qty = Math.max(1, Number(li.quantity ?? 1));
        const fulfillableRaw = li.fulfillableQuantity ?? li.fulfillable_quantity;
        const fulfilledQty =
          fulStatus === 'FULFILLED'
            ? qty
            : typeof fulfillableRaw === 'number'
              ? Math.max(0, Math.min(qty, qty - fulfillableRaw))
              : 0;
        const taxLines = (li.taxLines ?? li.tax_lines) as Array<Record<string, unknown>> | undefined;
        const itemTaxPaise = Array.isArray(taxLines)
          ? taxLines.reduce((acc, tl) => acc + parseMoneyToPaise(moneyAmount(tl.priceSet) ?? (tl.price as string | undefined)), 0)
          : 0;
        const rawProdId = variant?.product?.id ?? li.product_id;
        const rawVarId = variant?.id ?? li.variant_id;
        return {
          externalLineId: normalizeShopifyGid(li.id, 'LineItem'),
          externalProductId: rawProdId ? normalizeShopifyGid(rawProdId, 'Product') : undefined,
          externalVariantId: rawVarId ? normalizeShopifyGid(rawVarId, 'ProductVariant') : undefined,
          externalSku: asStr(li.sku).trim(),
          title: asStr(li.title ?? li.name, 'Item'),
          quantity: qty,
          fulfilledQuantity: fulfilledQty,
          unitPricePaise: parseMoneyToPaise(
            moneyAmount(li.originalUnitPriceSet) ?? (li.price as string | undefined),
          ),
          discountPaise: parseMoneyToPaise(
            moneyAmount(li.totalDiscountSet) ?? (li.total_discount as string | undefined),
          ),
          taxPaise: itemTaxPaise,
        };
      }),
      createdAt: asStr(o.createdAt ?? o.created_at, new Date().toISOString()),
      updatedAt: asStr(o.updatedAt ?? o.updated_at, new Date().toISOString()),
    };
    return validateProviderData(normalizedOrderSchema, normalized, 'SHOPIFY') as NormalizedChannelOrder;
  }

  async fetchOrders(
    ctx: AdapterCallContext,
    params: { since?: Date; cursor?: string; limit?: number },
  ): Promise<PaginatedResult<NormalizedChannelOrder>> {
    const first = Math.min(250, Math.max(1, params.limit ?? 50));
    const filterQuery = params.since ? `updated_at:>=${params.since.toISOString()}` : undefined;
    const data = await this.graphql<{
      orders?: {
        pageInfo?: { hasNextPage: boolean; endCursor: string | null };
        nodes?: Array<Record<string, unknown>>;
      };
    }>(
      ctx,
      `query FetchOrders($first: Int!, $after: String, $query: String) {
        orders(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id name createdAt updatedAt cancelledAt
            displayFinancialStatus displayFulfillmentStatus currencyCode
            subtotalPriceSet { shopMoney { amount } }
            totalDiscountsSet { shopMoney { amount } }
            totalTaxSet { shopMoney { amount } }
            totalShippingPriceSet { shopMoney { amount } }
            totalPriceSet { shopMoney { amount } }
            customer { id firstName lastName email phone }
            shippingAddress { name phone address1 address2 city province provinceCode zip countryCodeV2 }
            lineItems(first: 100) {
              nodes {
                id sku title quantity fulfillableQuantity
                originalUnitPriceSet { shopMoney { amount } }
                totalDiscountSet { shopMoney { amount } }
                taxLines { priceSet { shopMoney { amount } } }
                variant { id product { id } }
              }
            }
          }
        }
      }`,
      { first, after: params.cursor ?? null, query: filterQuery ?? null },
    );

    const nodes = data.orders?.nodes ?? [];
    const pageInfo = data.orders?.pageInfo;
    return {
      items: nodes.map((o) => this.normalizeGraphQlOrder(o)),
      nextCursor: pageInfo?.hasNextPage ? (pageInfo.endCursor ?? null) : null,
    };
  }

  async fetchListings(
    ctx: AdapterCallContext,
    params: { since?: Date; cursor?: string; limit?: number },
  ): Promise<PaginatedResult<NormalizedChannelListing>> {
    const first = Math.min(100, Math.max(1, params.limit ?? 50));
    const filterQuery = params.since ? `updated_at:>=${params.since.toISOString()}` : undefined;
    const data = await this.graphql<{
      products?: {
        pageInfo?: { hasNextPage: boolean; endCursor: string | null };
        nodes?: Array<{
          id: string;
          title: string;
          updatedAt: string;
          variants?: {
            nodes?: Array<{
              id: string;
              sku?: string;
              title?: string;
              price?: string;
              inventoryQuantity?: number;
              updatedAt?: string;
              inventoryItem?: { id?: string };
            }>;
          };
        }>;
      };
    }>(
      ctx,
      `query FetchProducts($first: Int!, $after: String, $query: String) {
        products(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id title updatedAt
            variants(first: 100) {
              nodes {
                id sku title price inventoryQuantity updatedAt
                inventoryItem { id }
              }
            }
          }
        }
      }`,
      { first, after: params.cursor ?? null, query: filterQuery ?? null },
    );

    const listings: NormalizedChannelListing[] = [];
    for (const p of data.products?.nodes ?? []) {
      for (const v of p.variants?.nodes ?? []) {
        listings.push({
          externalProductId: p.id,
          externalVariantId: v.id,
          externalInventoryItemId: v.inventoryItem?.id,
          externalSku: (v.sku ?? '').trim(),
          title: p.title,
          variantTitle: v.title ?? 'Default',
          pricePaise: parseMoneyToPaise(v.price),
          inventoryQuantity: typeof v.inventoryQuantity === 'number' ? v.inventoryQuantity : null,
          updatedAt: v.updatedAt ?? p.updatedAt,
        });
      }
    }
    const pageInfo = data.products?.pageInfo;
    return {
      items: listings,
      nextCursor: pageInfo?.hasNextPage ? (pageInfo.endCursor ?? null) : null,
    };
  }

  async updateInventory(
    ctx: AdapterCallContext,
    updates: NormalizedChannelInventoryUpdate[],
  ): Promise<SyncOperationResult> {
    if (updates.length === 0) {
      return { success: true, processedCount: 0 };
    }
    const quantities = updates.map((u) => {
      const invItemId = u.externalInventoryItemId
        ? normalizeShopifyGid(u.externalInventoryItemId, 'InventoryItem')
        : u.externalVariantId
          ? normalizeShopifyGid(u.externalVariantId, 'InventoryItem')
          : '';
      const locExtId = u.locationExternalId ? normalizeShopifyGid(u.locationExternalId, 'Location') : '';
      if (!locExtId || !invItemId) {
        throw new Error(
          `Shopify inventorySetQuantities requires locationExternalId and externalInventoryItemId for SKU '${u.externalSku}'`,
        );
      }
      return {
        inventoryItemId: invItemId,
        locationId: locExtId,
        quantity: u.availableQty,
      };
    });

    const data = await this.graphql<{
      inventorySetQuantities?: { userErrors?: Array<{ field?: string[]; message: string }> };
    }>(
      ctx,
      `mutation InventorySet($input: InventorySetQuantitiesInput!) {
        inventorySetQuantities(input: $input) {
          userErrors { field message }
        }
      }`,
      {
        input: {
          reason: 'correction',
          name: 'available',
          ignoreCompareQuantity: true,
          quantities,
        },
      },
    );

    const userErrors = data.inventorySetQuantities?.userErrors ?? [];
    if (userErrors.length > 0) {
      throw new Error(`Shopify inventorySetQuantities failed: ${userErrors.map((e) => e.message).join('; ')}`);
    }
    return { success: true, processedCount: quantities.length };
  }

  async updateTracking(
    ctx: AdapterCallContext,
    shipment: NormalizedChannelShipmentUpdate,
  ): Promise<SyncOperationResult> {
    const orderGid = normalizeShopifyGid(shipment.externalOrderId, 'Order');
    const orderData = await this.graphql<{
      order?: {
        fulfillmentOrders?: {
          nodes?: Array<{
            id: string;
            status: string;
            lineItems?: {
              nodes?: Array<{
                id: string;
                remainingQuantity?: number;
                lineItem?: { id?: string; sku?: string };
              }>;
            };
          }>;
        };
      };
    }>(
      ctx,
      `query GetFulfillmentOrders($id: ID!) {
        order(id: $id) {
          fulfillmentOrders(first: 20) {
            nodes {
              id
              status
              lineItems(first: 100) {
                nodes {
                  id
                  remainingQuantity
                  lineItem { id sku }
                }
              }
            }
          }
        }
      }`,
      { id: orderGid },
    );
    const openFos = (orderData.order?.fulfillmentOrders?.nodes ?? []).filter(
      (fo) => fo.status === 'OPEN' || fo.status === 'IN_PROGRESS',
    );
    const openFo = openFos[0];
    if (!openFo) {
      throw new Error(`No open Shopify FulfillmentOrder found for order ${orderGid}`);
    }

    const lineItemsByFulfillmentOrder: Array<{
      fulfillmentOrderId: string;
      fulfillmentOrderLineItems?: Array<{ id: string; quantity: number }>;
    }> = [];

    if (shipment.items && shipment.items.length > 0) {
      for (const fo of openFos) {
        const foLines = fo.lineItems?.nodes ?? [];
        const matched: Array<{ id: string; quantity: number }> = [];
        for (const reqItem of shipment.items) {
          const reqLineGid = reqItem.externalLineId ? normalizeShopifyGid(reqItem.externalLineId, 'LineItem') : undefined;
          const foLine = foLines.find(
            (l) =>
              (reqLineGid && l.lineItem?.id && normalizeShopifyGid(l.lineItem.id, 'LineItem') === reqLineGid) ||
              (reqItem.externalSku && l.lineItem?.sku?.trim() === reqItem.externalSku.trim()),
          );
          if (foLine) {
            const maxQty = typeof foLine.remainingQuantity === 'number' ? foLine.remainingQuantity : reqItem.quantity;
            const qty = Math.min(reqItem.quantity, maxQty);
            if (qty > 0) {
              matched.push({ id: foLine.id, quantity: qty });
            }
          }
        }
        if (matched.length > 0) {
          lineItemsByFulfillmentOrder.push({ fulfillmentOrderId: fo.id, fulfillmentOrderLineItems: matched });
        }
      }
    }

    if (lineItemsByFulfillmentOrder.length === 0) {
      lineItemsByFulfillmentOrder.push({ fulfillmentOrderId: openFo.id });
    }

    const res = await this.graphql<{
      fulfillmentCreate?: { userErrors?: Array<{ field?: string[]; message: string }> };
    }>(
      ctx,
      `mutation CreateFulfillment($fulfillment: FulfillmentInput!) {
        fulfillmentCreate(fulfillment: $fulfillment) {
          userErrors { field message }
        }
      }`,
      {
        fulfillment: {
          lineItemsByFulfillmentOrder,
          trackingInfo: {
            company: shipment.carrierName,
            number: shipment.trackingNumber,
            ...(shipment.trackingUrl ? { url: shipment.trackingUrl } : {}),
          },
          notifyCustomer: true,
        },
      },
    );
    const errs = res.fulfillmentCreate?.userErrors ?? [];
    if (errs.length > 0) {
      throw new Error(`Shopify fulfillmentCreate failed: ${errs.map((e) => e.message).join('; ')}`);
    }
    return { success: true, processedCount: 1 };
  }

  verifyWebhookSignature(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
    secret: string,
  ): WebhookVerificationResult {
    const hmac = getHeader(headers, 'X-Shopify-Hmac-Sha256');
    const eventId = getHeader(headers, 'X-Shopify-Webhook-Id') ?? getHeader(headers, 'X-Shopify-Event-Id');
    const topic = getHeader(headers, 'X-Shopify-Topic');
    if (!hmac || !secret) {
      return { valid: false, reason: 'Missing X-Shopify-Hmac-Sha256 or webhook secret' };
    }
    if (!verifyHmacBase64(rawBody, secret, hmac)) {
      return { valid: false, reason: 'Invalid Shopify webhook HMAC signature' };
    }
    return { valid: true, externalEventId: eventId, topic };
  }

  parseWebhookEvent(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): NormalizedWebhookEvent {
    const payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
    const rawTopic = (getHeader(headers, 'X-Shopify-Topic') ?? '').toLowerCase();
    const externalEventId =
      getHeader(headers, 'X-Shopify-Webhook-Id') ??
      `${rawTopic || 'event'}:${asStr(payload.id, String(Date.now()))}:${asStr(payload.updated_at)}`;

    const topic: NormalizedWebhookEvent['topic'] =
      rawTopic === 'orders/create'
        ? 'ORDER_CREATED'
        : rawTopic === 'orders/cancelled'
          ? 'ORDER_CANCELLED'
          : rawTopic.startsWith('orders/')
            ? 'ORDER_UPDATED'
            : rawTopic.startsWith('products/')
              ? 'PRODUCT_UPDATED'
              : 'UNKNOWN';

    return {
      externalEventId,
      topic,
      occurredAt: asStr(payload.updated_at ?? payload.created_at, new Date().toISOString()),
      externalOrderId: payload.id ? normalizeShopifyGid(payload.id, 'Order') : undefined,
      order:
        topic === 'ORDER_CREATED' || topic === 'ORDER_UPDATED' || topic === 'ORDER_CANCELLED'
          ? this.normalizeGraphQlOrder(payload)
          : undefined,
    };
  }
}
