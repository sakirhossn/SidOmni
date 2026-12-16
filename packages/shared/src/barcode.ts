export const BARCODE_TYPES = [
  'INTERNAL_CODE128',
  'EAN13',
  'UPC_A',
  'MANUFACTURER_CODE128',
] as const;

export type BarcodeTypeCode = (typeof BARCODE_TYPES)[number];

/**
 * Computes GS1 Mod-10 check digit for EAN-13 (first 12 digits) or UPC-A (first 11 digits).
 */
export function computeGs1CheckDigit(digitsWithoutCheck: string): number {
  let sum = 0;
  const len = digitsWithoutCheck.length;
  // Weight 3 from rightmost position of the payload, alternating 3, 1, 3, 1...
  for (let i = 0; i < len; i++) {
    const d = Number(digitsWithoutCheck[len - 1 - i]);
    const weight = i % 2 === 0 ? 3 : 1;
    sum += d * weight;
  }
  return (10 - (sum % 10)) % 10;
}

export function validateEan13(value: string): boolean {
  if (!/^\d{13}$/.test(value)) return false;
  const expected = computeGs1CheckDigit(value.slice(0, 12));
  return Number(value[12]) === expected;
}

export function validateUpcA(value: string): boolean {
  if (!/^\d{12}$/.test(value)) return false;
  const expected = computeGs1CheckDigit(value.slice(0, 11));
  return Number(value[11]) === expected;
}

export function validateCode128(value: string): boolean {
  if (value.length < 1 || value.length > 64) return false;
  // Printable ASCII (0x20..0x7E), no control chars
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

export function validateBarcodeByType(
  barcodeType: BarcodeTypeCode,
  value: string,
): { valid: boolean; reason?: string } {
  const trimmed = value.trim();
  if (!trimmed) {
    return { valid: false, reason: 'Barcode value cannot be empty' };
  }
  switch (barcodeType) {
    case 'EAN13':
      return validateEan13(trimmed)
        ? { valid: true }
        : { valid: false, reason: 'EAN-13 must be 13 digits with a valid GS1 check digit' };
    case 'UPC_A':
      return validateUpcA(trimmed)
        ? { valid: true }
        : { valid: false, reason: 'UPC-A must be 12 digits with a valid GS1 check digit' };
    case 'INTERNAL_CODE128':
    case 'MANUFACTURER_CODE128':
      return validateCode128(trimmed)
        ? { valid: true }
        : { valid: false, reason: 'Code 128 must be 1-64 printable ASCII characters' };
  }
}

/**
 * Generates an internal non-GS1 Code 128 identifier from a master SKU.
 * Never presented as an officially assigned GS1 identifier.
 */
export function generateInternalCode128(masterSku: string, suffix?: string): string {
  const cleanSku = masterSku
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 44);
  const base = `SID-${cleanSku || 'ITEM'}`;
  if (!suffix) return base.slice(0, 64);
  const cleanSuffix = suffix.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16);
  return `${base}-${cleanSuffix}`.slice(0, 64);
}
