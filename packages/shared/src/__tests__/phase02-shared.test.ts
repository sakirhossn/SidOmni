import { describe, expect, it } from 'vitest';
import {
  computeAvailability,
  computeOutgoingCost,
  computeVirtualBundleAvailability,
  computeWeightedAverageCost,
  detectMagicKind,
  formatCsvCell,
  generateInternalCode128,
  hasPermission,
  sanitizeSpreadsheetCell,
  validateBarcodeByType,
  validateEan13,
  validateUpcA,
} from '../index';

describe('Phase 02 barcode validation & internal generation', () => {
  it('validates EAN-13 and UPC-A GS1 check digits accurately', () => {
    expect(validateEan13('4006381333931')).toBe(true);
    expect(validateEan13('4006381333932')).toBe(false);
    expect(validateUpcA('036000291452')).toBe(true);
    expect(validateUpcA('036000291459')).toBe(false);
  });

  it('validates Code 128 and generates non-GS1 internal barcodes', () => {
    const code = generateInternalCode128('sku-101');
    expect(code).toBe('SID-SKU-101');
    expect(validateBarcodeByType('INTERNAL_CODE128', code).valid).toBe(true);
    expect(validateBarcodeByType('MANUFACTURER_CODE128', 'bad\nchar').valid).toBe(false);
  });
});

describe('Phase 02 exact decimal weighted average valuation & availability', () => {
  it('computes weighted average cost without floating-point drift and resets cleanly at zero stock', () => {
    const open = computeWeightedAverageCost({
      currentQty: 0,
      currentTotalValuePaise: 0n,
      addedQty: 10,
      addedUnitCostPaise: 10000n, // ₹100.00
    });
    expect(open.newQty).toBe(10);
    expect(open.newAvgCostPaise).toBe(10000n);
    expect(open.newTotalValuePaise).toBe(100000n);

    // Add 5 units at ₹130.00 -> total 1650.00 / 15 = ₹110.00
    const receipt = computeWeightedAverageCost({
      currentQty: open.newQty,
      currentTotalValuePaise: open.newTotalValuePaise,
      addedQty: 5,
      addedUnitCostPaise: 13000n,
    });
    expect(receipt.newQty).toBe(15);
    expect(receipt.newAvgCostPaise).toBe(11000n);
    expect(receipt.newTotalValuePaise).toBe(165000n);

    // Issue all 15 units -> zero-stock reset
    const issueAll = computeOutgoingCost({
      currentQty: receipt.newQty,
      currentTotalValuePaise: receipt.newTotalValuePaise,
      currentAvgCostExact: receipt.newAvgCostExact,
      removedQty: 15,
    });
    expect(issueAll.newQty).toBe(0);
    expect(issueAll.newTotalValuePaise).toBe(0n);
    expect(issueAll.newAvgCostPaise).toBe(0n);
  });

  it('computes non-overlapping availability and virtual bundle availability', () => {
    const avail = computeAvailability({
      physicalQty: 50,
      reservedQty: 10,
      damagedQty: 5,
      inTransitQty: 12,
      safetyStock: 8,
    });
    expect(avail.sellableQty).toBe(45);
    expect(avail.netUnreservedQty).toBe(35);
    expect(avail.availableToSellQty).toBe(27);
    expect(avail.inTransitQty).toBe(12);

    const bundleQty = computeVirtualBundleAvailability([
      { requiredQty: 2, componentAvailableQty: 9 },
      { requiredQty: 1, componentAvailableQty: 3 },
    ]);
    expect(bundleQty).toBe(3);
  });
});

describe('Phase 02 spreadsheet sanitization, magic bytes & RBAC', () => {
  it('neutralizes CSV formula injection prefixes', () => {
    expect(sanitizeSpreadsheetCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(sanitizeSpreadsheetCell('+cmd|calc')).toBe("'+cmd|calc");
    expect(sanitizeSpreadsheetCell('-1+1')).toBe("'-1+1");
    expect(sanitizeSpreadsheetCell('@SUM(1,1)')).toBe("'@SUM(1,1)");
    expect(formatCsvCell('=1+1')).toBe("'=1+1");
  });

  it('detects magic bytes and rejects spoofed binaries', () => {
    expect(detectMagicKind(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14]))).toBe('xlsx');
    expect(detectMagicKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('png');
    expect(detectMagicKind(new Uint8Array([0x4d, 0x5a, 0x90, 0x00]))).toBeNull(); // MZ executable
  });

  it('protects sensitive cost viewing from WAREHOUSE_STAFF and CASHIER', () => {
    expect(hasPermission('INVENTORY_MANAGER', 'inventory:cost:read')).toBe(true);
    expect(hasPermission('WAREHOUSE_STAFF', 'inventory:cost:read')).toBe(false);
    expect(hasPermission('CASHIER', 'inventory:cost:read')).toBe(false);
    expect(hasPermission('WAREHOUSE_STAFF', 'export:catalogue')).toBe(false);
  });
});
