export const DEFAULT_BUSINESS_CONFIG = {
  currency: 'INR',
  businessTimezone: 'Asia/Kolkata',
  databaseTimestampTimezone: 'UTC',
  financialYearStartMonth: 4, // April
  financialYearEndMonth: 3, // March
  inventoryValuationMethod: 'WEIGHTED_AVERAGE',
  monetaryStorageUnit: 'PAISE',
  intermediateDecimalScale: 6,
  roundingMode: 'ROUND_HALF_UP',
  posMode: 'ONLINE_FIRST',
  allowNegativeInventory: false,
} as const;

export type BusinessConfigDefaults = typeof DEFAULT_BUSINESS_CONFIG;

/**
 * Formats integer paise into locale-aware INR currency string.
 * Underlying storage remains exact integer paise (BIGINT).
 */
export function formatInrFromPaise(paise: bigint | number): string {
  const numericPaise = typeof paise === 'bigint' ? Number(paise) : paise;
  const rupees = numericPaise / 100;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(rupees);
}

/**
 * Computes Indian Financial Year label (e.g., "FY2026-27") in Asia/Kolkata.
 */
export function getIndianFinancialYear(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: DEFAULT_BUSINESS_CONFIG.businessTimezone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date);

  const year = Number(parts.find((p) => p.type === 'year')?.value ?? date.getUTCFullYear());
  const month = Number(parts.find((p) => p.type === 'month')?.value ?? date.getUTCMonth() + 1);

  const startYear = month >= 4 ? year : year - 1;
  const endYearShort = String((startYear + 1) % 100).padStart(2, '0');
  return `FY${String(startYear)}-${endYearShort}`;
}
