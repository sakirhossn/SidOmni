export interface CspOptions {
  nonce: string;
  isDev: boolean;
  supabaseUrl?: string;
}

/**
 * Builds the Content-Security-Policy header.
 * Development mode permits 'unsafe-eval' solely for Next.js/Turbopack HMR & dev runtime.
 * Production strictly forbids 'unsafe-eval'.
 */
export function buildCspHeader({ nonce, isDev, supabaseUrl }: CspOptions): string {
  const scriptSrc = isDev
    ? `script-src 'self' 'nonce-${nonce}' 'unsafe-eval'`
    : `script-src 'self' 'nonce-${nonce}'`;

  const connectSources = ["'self'", supabaseUrl].filter(Boolean).join(' ');

  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSources}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}
