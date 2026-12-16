/**
 * Exact decimal arithmetic for SidOmni inventory valuation and availability.
 * All intermediate per-unit costs use 1e-6 paise scaling (DECIMAL(18,6)) via BigInt
 * so JavaScript floating-point numbers are NEVER used in financial calculations.
 */

const COST_SCALE = 1_000_000n;

/**
 * Parses a decimal string (up to 6 decimal places) into scaled BigInt (value * 10^6).
 */
export function parseScaledDecimal(input: string | bigint | number): bigint {
  if (typeof input === 'bigint') {
    return input * COST_SCALE;
  }
  const str = String(input).trim();
  if (!/^-?\d+(\.\d+)?$/.test(str)) {
    throw new Error(`Invalid decimal value: ${str}`);
  }
  const negative = str.startsWith('-');
  const unsigned = negative ? str.slice(1) : str;
  const [intPart = '0', fracPart = ''] = unsigned.split('.');
  const paddedFrac = (fracPart + '000000').slice(0, 6);
  const scaled = BigInt(intPart) * COST_SCALE + BigInt(paddedFrac);
  return negative ? -scaled : scaled;
}

/**
 * Formats a scaled BigInt (value * 10^6) into a fixed 6-decimal string for DECIMAL(18,6).
 */
export function formatScaledDecimal(scaled: bigint): string {
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  const intPart = abs / COST_SCALE;
  const fracPart = (abs % COST_SCALE).toString().padStart(6, '0');
  return `${negative ? '-' : ''}${intPart.toString()}.${fracPart}`;
}

/**
 * Rounds a scaled BigInt (10^-6 units) to nearest integer paise using ROUND_HALF_UP.
 */
export function roundHalfUpFromScaled(scaled: bigint): bigint {
  if (scaled >= 0n) {
    return (scaled + COST_SCALE / 2n) / COST_SCALE;
  }
  return -((-scaled + COST_SCALE / 2n) / COST_SCALE);
}

/**
 * Divides numerator / denominator with 6-decimal precision using ROUND_HALF_UP.
 */
export function divideToScaled(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) return 0n;
  const negative = (numerator < 0n) !== (denominator < 0n);
  const absNum = (numerator < 0n ? -numerator : numerator) * COST_SCALE;
  const absDen = denominator < 0n ? -denominator : denominator;
  const quotient = (absNum + absDen / 2n) / absDen;
  return negative ? -quotient : quotient;
}

export interface WeightedAverageInput {
  currentQty: number;
  currentTotalValuePaise: bigint;
  addedQty: number;
  addedUnitCostPaise?: bigint;
  addedTotalCostPaise?: bigint;
}

export interface WeightedAverageResult {
  newQty: number;
  newTotalValuePaise: bigint;
  newAvgCostExact: string;
  newAvgCostPaise: bigint;
  addedTotalCostPaise: bigint;
  addedUnitCostExact: string;
}

/**
 * Computes weighted average cost for incoming stock (opening stock, receipt, positive adjustment, transfer receipt).
 * When newQty == 0, resets average cost and total value to 0.
 */
export function computeWeightedAverageCost(input: WeightedAverageInput): WeightedAverageResult {
  if (!Number.isInteger(input.currentQty) || input.currentQty < 0) {
    throw new Error('currentQty must be a non-negative integer');
  }
  if (!Number.isInteger(input.addedQty) || input.addedQty <= 0) {
    throw new Error('addedQty must be a positive integer');
  }

  const addedQtyBig = BigInt(input.addedQty);
  const addedTotal =
    input.addedTotalCostPaise !== undefined
      ? input.addedTotalCostPaise
      : (input.addedUnitCostPaise ?? 0n) * addedQtyBig;

  if (addedTotal < 0n) {
    throw new Error('Incoming stock cost cannot be negative');
  }

  const newQty = input.currentQty + input.addedQty;
  const newTotalValuePaise = input.currentTotalValuePaise + addedTotal;
  const newAvgScaled = newQty === 0 ? 0n : divideToScaled(newTotalValuePaise, BigInt(newQty));
  const newAvgCostPaise = roundHalfUpFromScaled(newAvgScaled);
  const addedUnitScaled = divideToScaled(addedTotal, addedQtyBig);

  return {
    newQty,
    newTotalValuePaise,
    newAvgCostExact: formatScaledDecimal(newAvgScaled),
    newAvgCostPaise,
    addedTotalCostPaise: addedTotal,
    addedUnitCostExact: formatScaledDecimal(addedUnitScaled),
  };
}

export interface OutgoingCostInput {
  currentQty: number;
  currentTotalValuePaise: bigint;
  currentAvgCostExact: string;
  removedQty: number;
}

export interface OutgoingCostResult {
  newQty: number;
  newTotalValuePaise: bigint;
  newAvgCostExact: string;
  newAvgCostPaise: bigint;
  removedUnitCostExact: string;
  removedUnitCostPaise: bigint;
  removedTotalCostPaise: bigint;
}

/**
 * Computes outgoing stock cost at current weighted average cost.
 * If all stock is removed (newQty == 0), consumes remaining totalValuePaise exactly to avoid 1-paise rounding residue.
 */
export function computeOutgoingCost(input: OutgoingCostInput): OutgoingCostResult {
  if (!Number.isInteger(input.removedQty) || input.removedQty <= 0) {
    throw new Error('removedQty must be a positive integer');
  }
  if (input.removedQty > input.currentQty) {
    throw new Error('Insufficient physical quantity for outgoing cost calculation');
  }

  const avgScaled = parseScaledDecimal(input.currentAvgCostExact);
  const removedQtyBig = BigInt(input.removedQty);
  const newQty = input.currentQty - input.removedQty;

  let removedTotalCostPaise: bigint;
  if (newQty === 0) {
    // Consume exact remaining valuation so zero-stock balances always have 0 total_value_paise
    removedTotalCostPaise = input.currentTotalValuePaise;
  } else {
    removedTotalCostPaise = roundHalfUpFromScaled(avgScaled * removedQtyBig);
    if (removedTotalCostPaise > input.currentTotalValuePaise) {
      removedTotalCostPaise = input.currentTotalValuePaise;
    }
  }

  const newTotalValuePaise = input.currentTotalValuePaise - removedTotalCostPaise;
  const newAvgScaled = newQty === 0 ? 0n : divideToScaled(newTotalValuePaise, BigInt(newQty));

  return {
    newQty,
    newTotalValuePaise,
    newAvgCostExact: formatScaledDecimal(newAvgScaled),
    newAvgCostPaise: roundHalfUpFromScaled(newAvgScaled),
    removedUnitCostExact: formatScaledDecimal(avgScaled),
    removedUnitCostPaise: roundHalfUpFromScaled(avgScaled),
    removedTotalCostPaise,
  };
}

export interface AvailabilityInput {
  physicalQty: number;
  reservedQty: number;
  damagedQty: number;
  inTransitQty: number;
  safetyStock: number;
}

export interface AvailabilityBreakdown {
  physicalQty: number;
  sellableQty: number;
  reservedQty: number;
  damagedQty: number;
  inTransitQty: number;
  safetyStock: number;
  netUnreservedQty: number;
  availableToSellQty: number;
}

/**
 * Non-overlapping stock semantics:
 * - physicalQty = total physical units on hand (undamaged unreserved + reserved + damaged)
 * - sellableQty = physicalQty - damagedQty
 * - netUnreservedQty = physicalQty - reservedQty - damagedQty (>= 0)
 * - availableToSellQty = max(0, physicalQty - reservedQty - damagedQty - safetyStock)
 * - safetyStock is an availability buffer, never a separate physical quantity
 * - inTransitQty is tracked separately at destination and never counted in physicalQty
 */
export function computeAvailability(input: AvailabilityInput): AvailabilityBreakdown {
  const sellableQty = Math.max(0, input.physicalQty - input.damagedQty);
  const netUnreservedQty = Math.max(0, input.physicalQty - input.reservedQty - input.damagedQty);
  const availableToSellQty = Math.max(0, netUnreservedQty - input.safetyStock);
  return {
    physicalQty: input.physicalQty,
    sellableQty,
    reservedQty: input.reservedQty,
    damagedQty: input.damagedQty,
    inTransitQty: input.inTransitQty,
    safetyStock: input.safetyStock,
    netUnreservedQty,
    availableToSellQty,
  };
}

export function computeVirtualBundleAvailability(
  components: ReadonlyArray<{ requiredQty: number; componentAvailableQty: number }>,
): number {
  if (components.length === 0) return 0;
  let minBundles = Number.MAX_SAFE_INTEGER;
  for (const comp of components) {
    if (comp.requiredQty <= 0) return 0;
    const possible = Math.floor(Math.max(0, comp.componentAvailableQty) / comp.requiredQty);
    if (possible < minBundles) {
      minBundles = possible;
    }
  }
  return minBundles === Number.MAX_SAFE_INTEGER ? 0 : minBundles;
}

/**
 * Authoritative BigInt ROUND_HALF_UP GST line calculation shared across Orders, Purchasing, POS, and UI.
 */
export function computeGstLine(params: {
  quantity: number;
  unitPricePaise: number;
  discountPaise: number;
  gstRateBps: number;
  gstType: 'INTRA_STATE' | 'INTER_STATE';
}) {
  const gross = BigInt(params.quantity) * BigInt(params.unitPricePaise);
  const disc = BigInt(params.discountPaise);
  if (disc < 0n || disc > gross) {
    throw new Error('Line discount cannot be negative or exceed gross line amount');
  }
  const taxable = gross - disc;
  // ROUND_HALF_UP: (taxable * gstRateBps + 5000) / 10000
  const totalTax = (taxable * BigInt(params.gstRateBps) + 5000n) / 10000n;
  const cgst = params.gstType === 'INTRA_STATE' ? totalTax / 2n : 0n;
  const sgst = params.gstType === 'INTRA_STATE' ? totalTax - cgst : 0n;
  const igst = params.gstType === 'INTER_STATE' ? totalTax : 0n;
  const lineTotal = taxable + totalTax;
  return { taxable, cgst, sgst, igst, totalTax, lineTotal };
}

/**
 * Authoritative INR string (e.g. "1234.56") to integer paise conversion.
 * Returns null if invalid or out of bounds.
 */
export function parseInrToPaise(raw: string, options?: { allowNegative?: boolean }): number | null {
  const cleaned = raw.trim();
  const pattern = options?.allowNegative ? /^-?\d+(\.\d{1,2})?$/ : /^\d+(\.\d{1,2})?$/;
  if (!pattern.test(cleaned)) return null;
  const neg = cleaned.startsWith('-');
  const unsigned = neg ? cleaned.slice(1) : cleaned;
  const [rupees = '0', paise = ''] = unsigned.split('.');
  const val = BigInt(rupees) * 100n + BigInt((paise + '00').slice(0, 2));
  if (val > 100_000_000_00n) return null;
  return neg ? -Number(val) : Number(val);
}
