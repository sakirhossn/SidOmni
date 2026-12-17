import {
  AmazonAdapter,
  FlipkartAdapter,
  ShopifyAdapter,
  SsrfBlockedError,
  normalizeMeeshoOrderRow,
  validateSafeChannelUrl,
} from '@sidomni/channel-adapters';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../../security/auth.guard';
import type { PrismaService } from '../../prisma/prisma.service';
import type { LocationsService } from '../locations/locations.service';
import { InventoryService } from '../inventory/inventory.service';
import { receiveReturnSchema } from '../orders/orders.controller';

const TEST_AUTH: AuthContext = {
  userId: '11111111-1111-4111-8111-111111111111',
  email: 'ops@sidomni.test',
  organizationId: '22222222-2222-4222-8222-222222222222',
  role: 'ORG_OWNER',
  permissions: [],
  providerSessionId: 'prov-1',
  accessToken: 'tok-1',
  aal: 'aal2',
  sessionId: 'sess-1',
  stepUpVerifiedAt: new Date(),
};

describe('Final Remediation — Security & Data Integrity Regression Tests', () => {
  it('rejects negative or fractional quantities via production receiveReturnSchema', () => {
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

  it('InventoryService.reverseMovement keeps inventory_movements totalCostPaise consistent with clamped balance totalValuePaise', async () => {
    const movementId = '33333333-3333-4333-8333-333333333333';
    const variantId = '44444444-4444-4444-8444-444444444444';
    const locationId = '55555555-5555-4555-8555-555555555555';

    const balanceUpdate = vi.fn(() => Promise.resolve({}));
    const movementCreate = vi.fn((args: { data: Record<string, unknown> }) =>
      Promise.resolve({
        id: '66666666-6666-4666-8666-666666666666',
        ...args.data,
      }),
    );

    let queryCount = 0;
    const mockTx = {
      inventoryMovement: {
        findFirst: vi.fn(() => Promise.resolve(null)),
        findUnique: vi.fn(() => Promise.resolve(null)),
        create: movementCreate,
      },
      inventoryBalance: {
        update: balanceUpdate,
      },
      auditLog: {
        create: vi.fn(() => Promise.resolve({})),
      },
      $executeRaw: vi.fn(() => Promise.resolve(1)),
      $queryRaw: vi.fn(() => {
        queryCount++;
        if (queryCount === 1) {
          // Original movement being reversed (quantity_delta = +1, total_cost_paise = +1200n)
          return Promise.resolve([
            {
              id: movementId,
              organization_id: TEST_AUTH.organizationId,
              variant_id: variantId,
              location_id: locationId,
              bin_id: null,
              related_location_id: null,
              movement_type: 'STOCK_RECEIPT',
              quantity_delta: 1,
              reserved_delta: 0,
              damaged_delta: 0,
              in_transit_delta: 0,
              unit_cost_exact: '1200.000000',
              unit_cost_paise: 1200n,
              total_cost_paise: 1200n,
              reversed_movement_id: null,
            },
          ]);
        }
        // Locked balance before reversal: physical_qty = 2, total_value_paise = 1000n
        return Promise.resolve([
          {
            id: 'bal-1',
            physical_qty: 2,
            reserved_qty: 0,
            damaged_qty: 0,
            in_transit_qty: 0,
            total_value_paise: 1000n,
            avg_cost_paise: 500n,
          },
        ]);
      }),
    };

    const mockPrisma = {
      runInTenant: vi.fn(
        (_orgId: string, fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
      ),
    } as unknown as PrismaService;

    const mockLocations = {
      assertLocationAccess: vi.fn(() => Promise.resolve(undefined)),
    } as unknown as LocationsService;

    const service = new InventoryService(mockPrisma, mockLocations);
    await service.reverseMovement(
      TEST_AUTH,
      movementId,
      {
        reason: 'Clamped reversal test',
        idempotencyKey: 'rev-clamp-1',
      },
      'corr-rev-clamp',
    );

    expect(balanceUpdate).toHaveBeenCalledTimes(1);
    const balArgs = (balanceUpdate.mock.calls[0] as unknown[])[0] as {
      data: { physicalQty: number; totalValuePaise: bigint };
    };
    expect(balArgs.data.physicalQty).toBe(1);
    expect(balArgs.data.totalValuePaise).toBe(0n);

    expect(movementCreate).toHaveBeenCalledTimes(1);
    const movArgs = (movementCreate.mock.calls[0] as unknown[])[0] as {
      data: { totalCostPaise: bigint };
    };
    // 1000n + (-1000n) === 0n (no ledger divergence)
    expect(movArgs.data.totalCostPaise).toBe(-1000n);
  });
});
