const FORMULA_PREFIXES = ['=', '+', '-', '@', '\t', '\r'];

/**
 * Neutralizes spreadsheet formula injection (CSV/Excel) per OWASP CSV Injection guidance.
 */
export function sanitizeSpreadsheetCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str =
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint'
        ? String(value)
        : JSON.stringify(value);
  const firstChar = str[0];
  if (firstChar !== undefined && FORMULA_PREFIXES.includes(firstChar)) {
    str = `'${str}`;
  }
  return str;
}

export function formatCsvCell(value: unknown): string {
  const safe = sanitizeSpreadsheetCell(value);
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export type SupportedUploadKind = 'xlsx' | 'csv' | 'png' | 'jpeg' | 'webp';

/**
 * Validates file signature (magic bytes) so spoofed extensions/MIME types are rejected.
 */
export function detectMagicKind(buffer: Uint8Array): SupportedUploadKind | null {
  if (buffer.length >= 4) {
    // ZIP/XLSX: PK\x03\x04 or PK\x05\x06
    if (
      buffer[0] === 0x50 &&
      buffer[1] === 0x4b &&
      ((buffer[2] === 0x03 && buffer[3] === 0x04) || (buffer[2] === 0x05 && buffer[3] === 0x06))
    ) {
      return 'xlsx';
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    ) {
      return 'png';
    }
    // JPEG: FF D8 FF
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return 'jpeg';
    }
    // WEBP: RIFF....WEBP
    if (
      buffer.length >= 12 &&
      buffer[0] === 0x52 &&
      buffer[1] === 0x49 &&
      buffer[2] === 0x46 &&
      buffer[3] === 0x46 &&
      buffer[8] === 0x57 &&
      buffer[9] === 0x45 &&
      buffer[10] === 0x42 &&
      buffer[11] === 0x50
    ) {
      return 'webp';
    }
  }

  // CSV check: must not contain NUL bytes or binary control chars (except \t, \r, \n)
  if (buffer.length > 0) {
    const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
    let isText = true;
    for (let i = 0; i < sample.length; i++) {
      const b = sample[i];
      if (b === undefined || b === 0 || (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d)) {
        isText = false;
        break;
      }
    }
    if (isText) return 'csv';
  }

  return null;
}
