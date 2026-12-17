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
import { getHeader, normalizedOrderSchema, validateProviderData, verifyHmacHex } from './shared';

export class CustomWebAdapter implements ChannelAdapter {
  readonly platform = 'CUSTOM_WEB' as const;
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
      supportsOAuthTokenRefresh: false,
    };
  }

  getDefaultFieldOwnership() {
    return DEFAULT_FIELD_OWNERSHIP_POLICY;
  }

  private buildUrl(ctx: AdapterCallContext, path: string): string {
    const base = (ctx.credentials.baseUrl ?? '').trim().replace(/\/+$/, '');
    if (!base) throw new Error('Custom website baseUrl is required');
    return `${base}${path}`;
  }

  private async requestJson<T>(ctx: AdapterCallContext, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
    const apiKey = ctx.credentials.apiKey?.trim();
    if (!apiKey) throw new Error('Custom website apiKey is required');
    const url = this.buildUrl(ctx, path);

    return withRateLimitBackoff(async () => {
      const res = await safeChannelFetch(url, {
        method: init?.method ?? 'GET',
        headers: {
          'X-Api-Key': apiKey,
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
        throw new Error(`Custom website HTTP ${String(res.status)}`);
      }
      return (await res.json()) as T;
    });
  }

  async verifyConnection(ctx: AdapterCallContext): Promise<VerifyConnectionResult> {
    try {
      const healthPath = ctx.credentials.healthPath?.trim() || '/sidomni/health';
      const data = await this.requestJson<{ ok?: boolean; storeName?: string }>(ctx, healthPath);
      if (data.ok === false) {
        return { connected: false, errorCode: 'AUTH_INVALID', message: 'Custom website health check returned ok=false' };
      }
      return {
        connected: true,
        accountLabel: data.storeName ?? ctx.credentials.baseUrl,
        message: 'Connected to Custom Website integration endpoint',
      };
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        return { connected: false, errorCode: 'SSRF_BLOCKED', message: err.message };
      }
      if (err instanceof RateLimitedError) {
        return { connected: false, errorCode: 'RATE_LIMITED', message: err.message };
      }
      const msg = err instanceof Error ? err.message : 'Custom website connection failed';
      return {
        connected: false,
        errorCode: msg.includes('401') || msg.includes('403') ? 'AUTH_INVALID' : 'NETWORK_ERROR',
        message: msg,
      };
    }
  }

  async fetchOrders(
    ctx: AdapterCallContext,
    params: { since?: Date; cursor?: string; limit?: number },
  ): Promise<PaginatedResult<NormalizedChannelOrder>> {
    const ordersPath = ctx.credentials.ordersPath?.trim() || '/sidomni/orders';
    const qs = new URLSearchParams({
      limit: String(params.limit ?? 50),
      ...(params.since ? { since: params.since.toISOString() } : {}),
      ...(params.cursor ? { cursor: params.cursor } : {}),
    });
    const res = await this.requestJson<{ items?: NormalizedChannelOrder[]; nextCursor?: string | null }>(
      ctx,
      `${ordersPath}?${qs.toString()}`,
    );
    const items = (res.items ?? []).map((item) =>
      validateProviderData<NormalizedChannelOrder>(normalizedOrderSchema, item, 'CUSTOM_WEB'),
    );
    return { items, nextCursor: res.nextCursor ?? null };
  }

  async fetchListings(
    ctx: AdapterCallContext,
    params: { since?: Date; cursor?: string; limit?: number },
  ): Promise<PaginatedResult<NormalizedChannelListing>> {
    const listingsPath = ctx.credentials.listingsPath?.trim() || '/sidomni/listings';
    const qs = new URLSearchParams({
      limit: String(params.limit ?? 50),
      ...(params.cursor ? { cursor: params.cursor } : {}),
    });
    const res = await this.requestJson<{ items?: NormalizedChannelListing[]; nextCursor?: string | null }>(
      ctx,
      `${listingsPath}?${qs.toString()}`,
    );
    return { items: res.items ?? [], nextCursor: res.nextCursor ?? null };
  }

  async updateInventory(
    ctx: AdapterCallContext,
    updates: NormalizedChannelInventoryUpdate[],
  ): Promise<SyncOperationResult> {
    const inventoryPath = ctx.credentials.inventoryPath?.trim() || '/sidomni/inventory';
    await this.requestJson(ctx, inventoryPath, { method: 'POST', body: { updates } });
    return { success: true, processedCount: updates.length };
  }

  async updateTracking(
    ctx: AdapterCallContext,
    shipment: NormalizedChannelShipmentUpdate,
  ): Promise<SyncOperationResult> {
    const trackingPath = ctx.credentials.trackingPath?.trim() || '/sidomni/tracking';
    await this.requestJson(ctx, trackingPath, { method: 'POST', body: shipment });
    return { success: true, processedCount: 1 };
  }

  /**
   * Verifies `X-SidOmni-Signature` (HMAC-SHA256 over `${timestamp}.${rawBody}`)
   * and enforces a ±5 minute replay window on `X-SidOmni-Timestamp`.
   */
  verifyWebhookSignature(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
    secret: string,
  ): WebhookVerificationResult {
    const sig = getHeader(headers, 'X-SidOmni-Signature');
    const tsRaw = getHeader(headers, 'X-SidOmni-Timestamp');
    const eventId = getHeader(headers, 'X-SidOmni-Event-Id');
    const topic = getHeader(headers, 'X-SidOmni-Topic');
    if (!sig || !tsRaw || !secret) {
      return { valid: false, reason: 'Missing X-SidOmni-Signature, X-SidOmni-Timestamp, or webhook secret' };
    }
    const tsSec = Number(tsRaw);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(tsSec) || Math.abs(nowSec - tsSec) > 300) {
      return { valid: false, reason: 'Webhook timestamp outside ±5 minute replay window' };
    }
    const signedPayload = Buffer.concat([Buffer.from(`${tsRaw}.`, 'utf8'), rawBody]);
    if (!verifyHmacHex(signedPayload, secret, sig)) {
      return { valid: false, reason: 'Invalid SidOmni custom webhook signature' };
    }
    return { valid: true, externalEventId: eventId, topic };
  }

  parseWebhookEvent(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): NormalizedWebhookEvent {
    const payload = JSON.parse(rawBody.toString('utf8')) as {
      eventId?: string;
      topic?: NormalizedWebhookEvent['topic'];
      occurredAt?: string;
      order?: NormalizedChannelOrder;
      externalOrderId?: string;
    };
    const eventId =
      getHeader(headers, 'X-SidOmni-Event-Id') ?? payload.eventId ?? `custom:${String(Date.now())}`;
    const topic = payload.topic ?? 'ORDER_CREATED';
    const order = payload.order
      ? validateProviderData<NormalizedChannelOrder>(normalizedOrderSchema, payload.order, 'CUSTOM_WEB')
      : undefined;
    return {
      externalEventId: eventId,
      topic,
      occurredAt: payload.occurredAt ?? new Date().toISOString(),
      order,
      externalOrderId: payload.externalOrderId ?? order?.externalOrderId,
    };
  }
}
