export type PosPaymentMethod = 'CASH' | 'UPI' | 'CARD_REF';

export interface PosPaymentLineInput {
  paymentMethod: PosPaymentMethod;
  amountPaise: number;
  referenceNumber?: string | null;
}

const GENERIC_PLACEHOLDER_REFS = new Set([
  'UPI',
  'CARD',
  'CARD_REF',
  'CASH',
  'NA',
  'N/A',
  'NONE',
  'NULL',
  'TEST',
  '0000',
  '000000',
  '1234',
]);

const VALID_PAYMENT_REF_RE = /^[A-Za-z0-9\-_/]{4,64}$/;

export function validatePosPaymentLine(line: PosPaymentLineInput): string | null {
  if (!Number.isInteger(line.amountPaise) || line.amountPaise <= 0) {
    return 'Payment amount must be greater than ₹0.00.';
  }

  const ref = (line.referenceNumber ?? '').trim();
  if (line.paymentMethod === 'CASH') {
    if (ref.length > 64) {
      return 'Cash reference note cannot exceed 64 characters.';
    }
    return null;
  }

  const label = line.paymentMethod === 'UPI' ? 'UPI UTR / RRN' : 'Card authorization / RRN';
  if (!ref) {
    return `${label} reference is required for manual ${line.paymentMethod === 'UPI' ? 'UPI' : 'card'} recording.`;
  }
  if (GENERIC_PLACEHOLDER_REFS.has(ref.toUpperCase())) {
    return `Enter an actual ${label} reference (generic placeholders like "${ref}" are not accepted).`;
  }
  if (!VALID_PAYMENT_REF_RE.test(ref)) {
    return `${label} reference must be 4–64 alphanumeric characters (letters, digits, -, _, /).`;
  }
  return null;
}

export function validatePosPaymentsTotal(
  payments: readonly PosPaymentLineInput[],
  expectedTotalPaise: number,
): string | null {
  if (payments.length === 0) {
    return 'At least one payment line is required.';
  }
  let totalPaid = 0;
  for (let i = 0; i < payments.length; i++) {
    const line = payments[i];
    if (!line) continue;
    const lineErr = validatePosPaymentLine(line);
    if (lineErr) {
      return `Payment #${String(i + 1)}: ${lineErr}`;
    }
    totalPaid += line.amountPaise;
  }
  if (totalPaid !== expectedTotalPaise) {
    return `Payment total (${String(totalPaid)} paise) must equal payable total (${String(expectedTotalPaise)} paise).`;
  }
  return null;
}
