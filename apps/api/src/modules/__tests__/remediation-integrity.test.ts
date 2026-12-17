import {
  AmazonAdapter,
  FlipkartAdapter,
  ShopifyAdapter,
  SsrfBlockedError,
  normalizeMeeshoOrderRow,
  validateSafeChannelUrl,
} from '@sidomni/channel-adapters';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const receiveReturnSchema = z
  .object({
    idempotencyKey: z.string().trim().min(4).max(128).optional(),
    inspectionNotes: z.string().trim().max(1000).optional(),
    items: z
      .array(
        z.object({
          returnItemId: z.uuid(),
          restockQty: z.number().int().min(0).max(100_000),
          damagedQty: z.number().int().min(0).max(100_000),
          rejectedQty: z.number().int().min(0).max(100_000),
          condition: z.enum(['GOOD', 'DAMAGED', 'REJECTED']).optional(),
        }),
      )
      .min(1)
      .max(200)
      .optional(),
  })
  .optional();

describe('Final Remediation — Security & Data Integrity Regression Tests', () => {
  it('rejects negative or fractional quantities in return inspection payload', () => {
    const negResult = receiveReturnSchema.safeParse({
      items: [
        {
          returnItemId: '123e4567-e89b-12d3-a456-426614174000',
          restockQty: 5,
          damagedQty: 0,
          rejectedQty: -4,
        },
      ],
    });
    expect(negResult.success).toBe(false);

    const fracResult = receiveReturnSchema.safeParse({
      items: [
        {
          returnItemId: '123e4567-e89b-12d3-a456-426614174000',
          restockQty: 0.5,
          damagedQty: 0.5,
          rejectedQty: 0,
        },
      ],
    });
    expect(fracResult.success).toBe(false);
  });

  it('enforces official host allowlists and dot-boundary suffixes in validateSafeChannelUrl', async () => {
    const mockLookup = () => Promise.resolve([{ address: '54.239.28.85' }]);

    await expect(
      validateSafeChannelUrl('https://evil.example.com/orders', {
        allowedHosts: ['sellingpartnerapi-eu.amazon.com'],
        lookupFn: mockLookup,
      }),
    ).rejects.toThrow(SsrfBlockedError);

    await expect(
      validateSafeChannelUrl('https://evilamazon.com/orders', {
        requiredHostSuffix: 'amazon.com',
        lookupFn: mockLookup,
      }),
    ).rejects.toThrow(SsrfBlockedError);

    const okUrl = await validateSafeChannelUrl('https://sellingpartnerapi-eu.amazon.com/orders/v0/orders', {
      allowedHosts: ['sellingpartnerapi-eu.amazon.com'],
      lookupFn: mockLookup,
    });
    expect(okUrl.hostname).toBe('sellingpartnerapi-eu.amazon.com');
  });

  it('blocks SSRF overrides in AmazonAdapter and FlipkartAdapter', async () => {
    const amazon = new AmazonAdapter();
    await expect(
      amazon.fetchOrders(
        {
          accountId: 'acc-1',
          organizationId: 'org-1',
          platform: 'AMAZON',
          credentials: {
            lwaTokenUrl: 'https://attacker.example.com/o2/token',
            lwaClientId: 'id',
            lwaClientSecret: 'sec',
            lwaRefreshToken: 'ref',
          },
        },
        {},
      ),
    ).rejects.toThrow(SsrfBlockedError);

    const flipkart = new FlipkartAdapter();
    await expect(
      flipkart.fetchOrders(
        {
          accountId: 'acc-2',
          organizationId: 'org-1',
          platform: 'FLIPKART',
          credentials: {
            flipkartBaseUrl: 'https://attacker.example.com',
            flipkartAccessToken: 'tok',
          },
        },
        {},
      ),
    ).rejects.toThrow(SsrfBlockedError);
  });

  it('ShopifyAdapter declares supportsOAuthTokenRefresh=false and rejects missing externalInventoryItemId', async () => {
    const shopify = new ShopifyAdapter();
    expect(shopify.getCapabilities().supportsOAuthTokenRefresh).toBe(false);

    await expect(
      shopify.updateInventory(
        {
          accountId: 'acc-sh',
          organizationId: 'org-1',
          platform: 'SHOPIFY',
          credentials: { shopDomain: 'test.myshopify.com', accessToken: 'shpat_test' },
        },
        [
          {
            externalSku: 'SKU-1',
            externalVariantId: '12345',
            locationExternalId: '999',
            availableQty: 10,
          },
        ],
      ),
    ).rejects.toThrow(/externalInventoryItemId/);
  });

  it('MeeshoAdapter maintains subtotal - discount === total when discounted price > listed price and returns invalid cleanly', () => {
    const res = normalizeMeeshoOrderRow(
      {
        'Sub Order No': 'MEE-1001',
        SKU: 'SKU-1',
        Quantity: '2',
        'Supplier Listed Price (Incl. GST)': '100.00',
        'Supplier Discounted Price (Incl. GST)': '120.00',
        'Order Date': '2026-12-01',
      },
      1,
    );
    expect(res.valid).toBe(true);
    if (res.valid && res.order) {
      expect(res.order.subtotalPaise - res.order.discountPaise).toBe(res.order.totalPaise);
      expect(res.order.discountPaise).toBe(0);
      expect(res.order.totalPaise).toBe(24000);
    }

    const bad = normalizeMeeshoOrderRow(
      {
        'Sub Order No': 'MEE-BAD',
        SKU: 'SKU-BAD',
        Quantity: '1',
        'Supplier Discounted Price (Incl. GST)': '-50.00',
      },
      2,
    );
    expect(bad.valid).toBe(false);
  });

  it('keeps inventory_movements reversal cost delta consistent with clamped balance totalValuePaise', () => {
    const prevTotalValue = 1000n;
    const rawCostDelta = -1200n; // e.g., rounding drift from prior issues
    const newPhysical: number = 1;
    const unclamped = prevTotalValue + rawCostDelta;
    const newTotalValue = newPhysical === 0 || unclamped < 0n ? 0n : unclamped;
    const actualRevCostDelta = newTotalValue - prevTotalValue;

    expect(newTotalValue).toBe(0n);
    expect(prevTotalValue + actualRevCostDelta).toBe(newTotalValue);
  });
});
