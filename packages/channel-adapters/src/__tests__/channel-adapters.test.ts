import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  SsrfBlockedError,
  decryptChannelCredentials,
  encryptChannelCredentials,
  getChannelAdapter,
  isBlockedIpAddress,
  normalizeMeeshoOrderRow,
  normalizeShopifyGid,
  redactCredentials,
  validateSafeChannelUrl,
} from '../index';

describe('channel-adapters security & contracts', () => {
  const env = {
    CREDENTIALS_ENCRYPTION_KEY_V1: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    CREDENTIALS_ENCRYPTION_KEY_V2: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
  };

  it('encrypts & decrypts credentials with AES-256-GCM, unique nonces, AAD, and key rotation', () => {
    const orgA = '11111111-1111-4111-8111-111111111111';
    const orgB = '22222222-2222-4222-8222-222222222222';
    const acct = '33333333-3333-4333-8333-333333333333';

    const env1 = encryptChannelCredentials(orgA, acct, { accessToken: 'shpat_secret_123' }, 'v1', env);
    const env2 = encryptChannelCredentials(orgA, acct, { accessToken: 'shpat_secret_123' }, 'v1', env);
    expect(env1.iv).not.toEqual(env2.iv);

    const dec = decryptChannelCredentials(orgA, acct, env1, env);
    expect(dec.accessToken).toBe('shpat_secret_123');

    // Cross-tenant AAD tamper must fail
    expect(() => decryptChannelCredentials(orgB, acct, env1, env)).toThrow();

    // Key rotation v2
    const envV2 = encryptChannelCredentials(orgA, acct, { accessToken: 'rotated_tok' }, 'v2', env);
    expect(envV2.keyVersion).toBe('v2');
    expect(decryptChannelCredentials(orgA, acct, envV2, env).accessToken).toBe('rotated_tok');

    // Strict version-specific key check: must NOT silently fall back to V1 when V2 is missing
    expect(() =>
      decryptChannelCredentials(orgA, acct, envV2, { CREDENTIALS_ENCRYPTION_KEY_V1: env.CREDENTIALS_ENCRYPTION_KEY_V1 }),
    ).toThrow();
  });

  it('enforces 16-byte AES-256-GCM authTagLength, preserves legacy compatibility, and rejects tampered/malformed payloads', () => {
    const orgA = '11111111-1111-4111-8111-111111111111';
    const acct = '33333333-3333-4333-8333-333333333333';
    const valid = encryptChannelCredentials(orgA, acct, { accessToken: 'shpat_compat_456' }, 'v1', env);
    expect(Buffer.from(valid.authTag, 'base64').length).toBe(16);

    // Existing encrypted envelopes (default 16-byte GCM tag) remain decryptable
    expect(decryptChannelCredentials(orgA, acct, valid, env)).toEqual({ accessToken: 'shpat_compat_456' });

    // Modified ciphertext must fail authentication
    const ctBuf = Buffer.from(valid.ciphertext, 'base64');
    ctBuf[0] = (ctBuf[0] ?? 0) ^ 0xff;
    expect(() =>
      decryptChannelCredentials(orgA, acct, { ...valid, ciphertext: ctBuf.toString('base64') }, env),
    ).toThrow();

    // Incorrect authentication tag (flipped byte) must fail
    const tagBuf = Buffer.from(valid.authTag, 'base64');
    tagBuf[0] = (tagBuf[0] ?? 0) ^ 0xff;
    expect(() =>
      decryptChannelCredentials(orgA, acct, { ...valid, authTag: tagBuf.toString('base64') }, env),
    ).toThrow();

    // Truncated authentication tag (< 16 bytes) must be rejected by authTagLength: 16
    expect(() =>
      decryptChannelCredentials(orgA, acct, { ...valid, authTag: tagBuf.subarray(0, 8).toString('base64') }, env),
    ).toThrow();

    // Incorrect key must fail
    expect(() =>
      decryptChannelCredentials(orgA, acct, valid, {
        CREDENTIALS_ENCRYPTION_KEY_V1: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      }),
    ).toThrow();

    // Malformed payloads must fail
    expect(() =>
      decryptChannelCredentials(orgA, acct, { ...valid, iv: 'not-valid-iv' }, env),
    ).toThrow();
    expect(() =>
      decryptChannelCredentials(orgA, acct, { ...valid, keyVersion: 'invalid' }, env),
    ).toThrow();
    expect(() =>
      decryptChannelCredentials(orgA, acct, { ciphertext: '', iv: '', authTag: '', keyVersion: 'v1' }, env),
    ).toThrow();
  });

  it('redacts all secret fields recursively', () => {
    const clean = redactCredentials({
      shopDomain: 'demo.myshopify.com',
      accessToken: 'shpat_123',
      nested: { consumerSecret: 'cs_456', webhookSecret: 'wh_789' },
    }) as { shopDomain: string; accessToken: string; nested: { consumerSecret: string; webhookSecret: string } };
    expect(clean.shopDomain).toBe('demo.myshopify.com');
    expect(clean.accessToken).toBe('[REDACTED]');
    expect(clean.nested.consumerSecret).toBe('[REDACTED]');
    expect(clean.nested.webhookSecret).toBe('[REDACTED]');
  });

  it('blocks private/loopback/metadata IPs and DNS-rebinding targets', async () => {
    expect(isBlockedIpAddress('127.0.0.1')).toBe(true);
    expect(isBlockedIpAddress('169.254.169.254')).toBe(true);
    expect(isBlockedIpAddress('10.0.0.5')).toBe(true);
    expect(isBlockedIpAddress('::1')).toBe(true);
    expect(isBlockedIpAddress('8.8.8.8')).toBe(false);

    await expect(validateSafeChannelUrl('http://example.com')).rejects.toThrow(SsrfBlockedError);
    await expect(validateSafeChannelUrl('https://169.254.169.254/latest')).rejects.toThrow(SsrfBlockedError);
    await expect(
      validateSafeChannelUrl('https://evil-rebind.example.com', {
        lookupFn: () => Promise.resolve([{ address: '127.0.0.1' }]),
      }),
    ).rejects.toThrow(SsrfBlockedError);
  });

  it('verifies Shopify, WooCommerce, and Custom Web webhook signatures and replay windows', () => {
    const raw = Buffer.from(JSON.stringify({ id: 42, updated_at: '2026-12-15T00:00:00Z' }), 'utf8');
    const secret = 'super-webhook-secret';

    const shopify = getChannelAdapter('SHOPIFY');
    const shopifySig = createHmac('sha256', secret).update(raw).digest('base64');
    expect(shopify.verifyWebhookSignature(raw, { 'x-shopify-hmac-sha256': shopifySig }, secret).valid).toBe(true);
    expect(shopify.verifyWebhookSignature(raw, { 'x-shopify-hmac-sha256': 'bad' }, secret).valid).toBe(false);

    const woo = getChannelAdapter('WOOCOMMERCE');
    expect(woo.verifyWebhookSignature(raw, { 'x-wc-webhook-signature': shopifySig }, secret).valid).toBe(true);

    const custom = getChannelAdapter('CUSTOM_WEB');
    const nowTs = String(Math.floor(Date.now() / 1000));
    const customSig = createHmac('sha256', secret).update(`${nowTs}.${raw.toString('utf8')}`).digest('hex');
    expect(
      custom.verifyWebhookSignature(raw, { 'x-sidomni-signature': customSig, 'x-sidomni-timestamp': nowTs }, secret)
        .valid,
    ).toBe(true);

    // Stale timestamp (>5 min) must fail replay check
    const oldTs = String(Math.floor(Date.now() / 1000) - 600);
    const oldSig = createHmac('sha256', secret).update(`${oldTs}.${raw.toString('utf8')}`).digest('hex');
    expect(
      custom.verifyWebhookSignature(raw, { 'x-sidomni-signature': oldSig, 'x-sidomni-timestamp': oldTs }, secret)
        .valid,
    ).toBe(false);
  });

  it('normalizes Shopify numeric and GraphQL IDs consistently across imports and webhooks', () => {
    expect(normalizeShopifyGid(5001, 'Order')).toBe('gid://shopify/Order/5001');
    expect(normalizeShopifyGid('5001', 'Order')).toBe('gid://shopify/Order/5001');
    expect(normalizeShopifyGid('gid://shopify/Order/5001', 'Order')).toBe('gid://shopify/Order/5001');

    const shopify = getChannelAdapter('SHOPIFY');
    const rawRest = Buffer.from(
      JSON.stringify({
        id: 777123,
        name: '#777123',
        currency: 'INR',
        financial_status: 'paid',
        fulfillment_status: 'partial',
        subtotal_price: '1000.00',
        total_discounts: '0.00',
        total_tax: '180.00',
        total_price: '1180.00',
        customer: { id: 888, first_name: 'Asha', last_name: 'Rao' },
        line_items: [
          {
            id: 9991,
            product_id: 111,
            variant_id: 222,
            sku: 'SKU-1',
            title: 'Shirt',
            quantity: 2,
            fulfillable_quantity: 1,
            price: '500.00',
            total_discount: '0.00',
            tax_lines: [{ price: '180.00' }],
          },
        ],
        created_at: '2026-12-15T00:00:00Z',
        updated_at: '2026-12-15T00:00:00Z',
      }),
      'utf8',
    );
    const ev = shopify.parseWebhookEvent(rawRest, { 'x-shopify-topic': 'orders/updated' });
    expect(ev.externalOrderId).toBe('gid://shopify/Order/777123');
    expect(ev.order?.externalOrderId).toBe('gid://shopify/Order/777123');
    expect(ev.order?.customer?.externalCustomerId).toBe('gid://shopify/Customer/888');
    expect(ev.order?.items[0]?.externalLineId).toBe('gid://shopify/LineItem/9991');
    expect(ev.order?.items[0]?.taxPaise).toBe(18000);
    expect(ev.order?.items[0]?.fulfilledQuantity).toBe(1);
    expect(ev.order?.fulfilmentStatus).toBe('PARTIAL');
  });

  it('declares Amazon, Flipkart, and Meesho capabilities accurately and normalizes Meesho CSV rows', async () => {
    const amazon = getChannelAdapter('AMAZON');
    expect(amazon.getCapabilities().supportsOAuthTokenRefresh).toBe(true);
    expect(amazon.getCapabilities().supportsWebhooks).toBe(false);

    const flipkart = getChannelAdapter('FLIPKART');
    expect(flipkart.getCapabilities().fetchOrders).toBe(true);
    expect(flipkart.getCapabilities().supportsWebhooks).toBe(false);

    const meesho = getChannelAdapter('MEESHO');
    expect(meesho.getCapabilities().verifyConnection).toBe(false);
    expect(meesho.getCapabilities().fetchOrders).toBe(false);
    const ver = await meesho.verifyConnection({
      organizationId: 'org',
      accountId: 'acct',
      platform: 'MEESHO',
      credentials: {},
    });
    expect(ver.connected).toBe(false);

    const row = normalizeMeeshoOrderRow(
      {
        'Sub Order No': 'MEE-1001',
        SKU: 'TEE-BLK-M',
        'Product Name': 'Black Tee',
        Quantity: '2',
        'Supplier Listed Price (Incl. GST)': '500',
        'Supplier Discounted Price (Incl. GST)': '450',
        'Reason for Credit Entry': 'READY_TO_SHIP',
        'Order Date': '2026-12-15',
        'Customer State': 'Karnataka',
      },
      2,
    );
    expect(row.valid).toBe(true);
    expect(row.order?.externalOrderId).toBe('MEE-1001');
    expect(row.order?.totalPaise).toBe(90000);
    expect(row.order?.discountPaise).toBe(10000);
  });
});
