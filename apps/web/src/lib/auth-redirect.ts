const DEFAULT_AUTH_REDIRECT = '/overview';

/**
 * Validates a post-login redirect target to prevent open-redirect attacks.
 * Only relative same-origin paths (excluding /login) are permitted.
 */
export function getSafeRedirectPath(rawNext: string | null | undefined): string {
  if (!rawNext) {
    return DEFAULT_AUTH_REDIRECT;
  }

  const trimmed = rawNext.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return DEFAULT_AUTH_REDIRECT;
  }

  // Reject protocol-like strings, backslashes, or control characters
  let hasControlChar = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 32 || code === 127) {
      hasControlChar = true;
      break;
    }
  }
  if (trimmed.includes('://') || trimmed.includes('\\') || hasControlChar) {
    return DEFAULT_AUTH_REDIRECT;
  }

  if (trimmed === '/login' || trimmed.startsWith('/login?') || trimmed.startsWith('/login/')) {
    return DEFAULT_AUTH_REDIRECT;
  }

  return trimmed;
}
