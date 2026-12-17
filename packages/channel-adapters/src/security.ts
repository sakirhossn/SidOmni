import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export interface EncryptedCredentialsEnvelope {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: string;
}

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB bounded response limit
const GCM_AUTH_TAG_LENGTH = 16;

const SECRET_KEYS = new Set([
  'accesstoken',
  'consumerkey',
  'consumersecret',
  'webhooksecret',
  'apikey',
  'refreshtoken',
  'clientsecret',
  'password',
  'token',
  'secret',
  'authorization',
]);

/**
 * Strictly requires the exact version-specific encryption key without silent fallback.
 */
function resolveEncryptionKeyMaterial(
  keyVersion: string,
  env: Record<string, string | undefined> = process.env,
): Buffer {
  const cleanVersion = keyVersion.trim().toUpperCase();
  if (!/^V[0-9]+$/.test(cleanVersion)) {
    throw new Error(`Invalid credential key version '${keyVersion}'`);
  }
  const envKeyName = `CREDENTIALS_ENCRYPTION_KEY_${cleanVersion}`;
  const raw = env[envKeyName];
  if (!raw || raw.trim().length < 32) {
    throw new Error(
      `Missing or weak version-specific credential encryption key (${envKeyName}); must be at least 32 characters`,
    );
  }
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  return createHash('sha256').update(trimmed, 'utf8').digest();
}

export function getActiveCredentialsKeyVersion(
  env: Record<string, string | undefined> = process.env,
): string {
  return (env.ACTIVE_CREDENTIALS_KEY_VERSION ?? 'v1').trim().toLowerCase();
}

function buildCredentialsAad(organizationId: string, accountId: string, keyVersion: string): Buffer {
  return Buffer.from(`${organizationId}:${accountId}:${keyVersion}`, 'utf8');
}

export function encryptChannelCredentials(
  organizationId: string,
  accountId: string,
  credentials: Record<string, unknown>,
  keyVersion = getActiveCredentialsKeyVersion(),
  env: Record<string, string | undefined> = process.env,
): EncryptedCredentialsEnvelope {
  const key = resolveEncryptionKeyMaterial(keyVersion, env);
  const iv = randomBytes(12);
  const aad = buildCredentialsAad(organizationId, accountId, keyVersion);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_AUTH_TAG_LENGTH });
  cipher.setAAD(aad);
  const plaintext = Buffer.from(JSON.stringify(credentials), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    keyVersion,
  };
}

export function decryptChannelCredentials(
  organizationId: string,
  accountId: string,
  envelope: EncryptedCredentialsEnvelope,
  env: Record<string, string | undefined> = process.env,
): Record<string, unknown> {
  const key = resolveEncryptionKeyMaterial(envelope.keyVersion, env);
  const iv = Buffer.from(envelope.iv, 'base64');
  const authTag = Buffer.from(envelope.authTag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
  const aad = buildCredentialsAad(organizationId, accountId, envelope.keyVersion);

  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_AUTH_TAG_LENGTH });
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8')) as Record<string, unknown>;
}

export function redactCredentials(input: unknown): unknown {
  if (input === null || input === undefined) return input;
  if (Array.isArray(input)) {
    return input.map((item) => redactCredentials(item));
  }
  if (typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (SECRET_KEYS.has(k.toLowerCase())) {
        out[k] = typeof v === 'string' && v.length > 0 ? '[REDACTED]' : null;
      } else {
        out[k] = redactCredentials(v);
      }
    }
    return out;
  }
  return input;
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return (((parts[0] ?? 0) << 24) | ((parts[1] ?? 0) << 16) | ((parts[2] ?? 0) << 8) | (parts[3] ?? 0)) >>> 0;
}

export function isBlockedIpAddress(ip: string): boolean {
  const cleaned = ip.trim().toLowerCase();
  if (cleaned.startsWith('::ffff:')) {
    return isBlockedIpAddress(cleaned.slice(7));
  }
  if (net.isIPv4(cleaned)) {
    const n = ipv4ToInt(cleaned);
    const inRange = (cidrBase: string, prefix: number) => {
      const base = ipv4ToInt(cidrBase);
      const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
      return (n & mask) === (base & mask);
    };
    return (
      inRange('0.0.0.0', 8) ||
      inRange('10.0.0.0', 8) ||
      inRange('100.64.0.0', 10) ||
      inRange('127.0.0.0', 8) ||
      inRange('169.254.0.0', 16) ||
      inRange('172.16.0.0', 12) ||
      inRange('192.168.0.0', 16) ||
      inRange('224.0.0.0', 4) ||
      inRange('240.0.0.0', 4)
    );
  }
  if (net.isIPv6(cleaned)) {
    if (cleaned === '::' || cleaned === '::1') return true;
    if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) return true;
    if (cleaned.startsWith('fe8') || cleaned.startsWith('fe9') || cleaned.startsWith('fea') || cleaned.startsWith('feb')) {
      return true;
    }
    return false;
  }
  return true;
}

export class SsrfBlockedError extends Error {}

export function isLocalhostTestAllowed(allowInsecureLocalhostForTest?: boolean): boolean {
  return (
    Boolean(allowInsecureLocalhostForTest) &&
    process.env.NODE_ENV !== 'production' &&
    process.env.APP_ENV !== 'production'
  );
}

export const AMAZON_SP_API_HOSTS: readonly string[] = [
  'sellingpartnerapi-na.amazon.com',
  'sellingpartnerapi-eu.amazon.com',
  'sellingpartnerapi-fe.amazon.com',
  'sandbox.sellingpartnerapi-na.amazon.com',
  'sandbox.sellingpartnerapi-eu.amazon.com',
  'sandbox.sellingpartnerapi-fe.amazon.com',
];

export const AMAZON_LWA_HOSTS: readonly string[] = [
  'api.amazon.com',
  'api.amazon.co.uk',
  'api.amazon.co.jp',
  'api.amazon.in',
];

export const FLIPKART_API_HOSTS: readonly string[] = [
  'api.flipkart.net',
  'sandbox-api.flipkart.net',
];

/**
 * Validates outbound channel URLs against SSRF, provider hostname restrictions,
 * private/metadata IPs, and DNS rebinding.
 */
export async function validateSafeChannelUrl(
  rawUrl: string,
  options?: {
    allowInsecureLocalhostForTest?: boolean;
    requiredHostSuffix?: string;
    allowedHosts?: readonly string[];
    lookupFn?: (hostname: string) => Promise<Array<{ address: string }>>;
  },
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError('Invalid URL format');
  }

  const host = parsed.hostname.toLowerCase();
  const isLocalhostTest =
    isLocalhostTestAllowed(options?.allowInsecureLocalhostForTest) &&
    (host === 'localhost' || host === '127.0.0.1');

  if (!isLocalhostTest && parsed.protocol !== 'https:') {
    throw new SsrfBlockedError('Only https:// channel URLs are permitted');
  }
  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError('Embedded URL credentials are forbidden');
  }

  if (!isLocalhostTest) {
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
      throw new SsrfBlockedError(`Blocked internal hostname: ${host}`);
    }
    if (options?.requiredHostSuffix) {
      const suffix = options.requiredHostSuffix.toLowerCase();
      const normalizedSuffix = suffix.startsWith('.') ? suffix : `.${suffix}`;
      const exactRoot = suffix.replace(/^\./, '');
      if (host !== exactRoot && !host.endsWith(normalizedSuffix)) {
        throw new SsrfBlockedError(`Hostname '${host}' must end with '${options.requiredHostSuffix}'`);
      }
    }
    if (options?.allowedHosts && options.allowedHosts.length > 0) {
      const allowed = options.allowedHosts.map((h) => h.toLowerCase());
      if (!allowed.includes(host)) {
        throw new SsrfBlockedError(`Hostname '${host}' is not in the official provider allowlist`);
      }
    }
    if (net.isIP(host) !== 0) {
      if (isBlockedIpAddress(host)) {
        throw new SsrfBlockedError(`Blocked IP literal: ${host}`);
      }
      return parsed;
    }

    const lookup = options?.lookupFn ?? ((h: string) => dnsPromises.lookup(h, { all: true }));
    const records = await lookup(host);
    if (records.length === 0) {
      throw new SsrfBlockedError(`DNS resolution returned no records for ${host}`);
    }
    for (const rec of records) {
      if (isBlockedIpAddress(rec.address)) {
        throw new SsrfBlockedError(`DNS resolved to blocked private/internal IP: ${rec.address}`);
      }
    }
  }

  return parsed;
}

export interface SafeFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  allowInsecureLocalhostForTest?: boolean;
  requiredHostSuffix?: string;
  allowedHosts?: readonly string[];
  lookupFn?: (hostname: string) => Promise<Array<{ address: string }>>;
}

export interface SafeHttpResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
}

/**
 * Outbound HTTP client enforcing connection-time DNS-rebinding checks (custom socket lookup),
 * SSRF IP blocks, bounded response sizes, request timeouts, and unsafe redirect rejection.
 */
export async function safeChannelFetch(rawUrl: string, opts: SafeFetchOptions = {}): Promise<SafeHttpResponse> {
  const url = await validateSafeChannelUrl(rawUrl, {
    allowInsecureLocalhostForTest: opts.allowInsecureLocalhostForTest,
    requiredHostSuffix: opts.requiredHostSuffix,
    allowedHosts: opts.allowedHosts,
    lookupFn: opts.lookupFn,
  });

  const isLocalhostTest =
    isLocalhostTestAllowed(opts.allowInsecureLocalhostForTest) &&
    (url.hostname.toLowerCase() === 'localhost' || url.hostname.toLowerCase() === '127.0.0.1');

  const maxBytes = opts.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  const timeoutMs = opts.timeoutMs ?? 10_000;

  return new Promise<SafeHttpResponse>((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;

    const customLookup: typeof dns.lookup = ((
      hostname: string,
      options: dns.LookupOptions,
      callback: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void,
    ) => {
      if (typeof options === 'function') {
        callback = options;
        options = {};
      }
      if (opts.lookupFn) {
        opts.lookupFn(hostname)
          .then((addrs) => {
            for (const a of addrs) {
              if (!isLocalhostTest && isBlockedIpAddress(a.address)) {
                callback(new SsrfBlockedError(`DNS rebinding blocked IP: ${a.address}`), '');
                return;
              }
            }
            const first = addrs[0];
            if (!first) {
              callback(new SsrfBlockedError(`No DNS records for ${hostname}`), '');
              return;
            }
            if ((options as { all?: boolean }).all) {
              callback(null, addrs.map((a) => ({ address: a.address, family: net.isIPv6(a.address) ? 6 : 4 })));
            } else {
              callback(null, first.address, net.isIPv6(first.address) ? 6 : 4);
            }
          })
          .catch((e: unknown) => {
            callback(e as NodeJS.ErrnoException, '');
          });
        return;
      }

      dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
        if (err) {
          callback(err, '');
          return;
        }
        const list = Array.isArray(addresses) ? addresses : [];
        for (const a of list) {
          if (!isLocalhostTest && isBlockedIpAddress(a.address)) {
            callback(new SsrfBlockedError(`Connection-time DNS check blocked IP: ${a.address}`), '');
            return;
          }
        }
        const first = list[0];
        if (!first) {
          callback(new SsrfBlockedError(`No DNS records for ${hostname}`), '');
          return;
        }
        if ((options as { all?: boolean }).all) {
          callback(null, list);
        } else {
          callback(null, first.address, first.family);
        }
      });
    }) as typeof dns.lookup;

    const req = transport.request(
      url,
      {
        method: opts.method ?? 'GET',
        headers: opts.headers,
        timeout: timeoutMs,
        lookup: customLookup,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          reject(new SsrfBlockedError(`Blocked unsafe HTTP redirect (${String(status)}) from ${url.hostname}`));
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > maxBytes) {
            req.destroy(new Error(`Upstream response exceeded ${String(maxBytes)} byte limit`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const bodyBuf = Buffer.concat(chunks);
          const rawHeaders = res.headers;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            headers: {
              get(name: string) {
                const v = rawHeaders[name.toLowerCase()];
                return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
              },
            },
            text: () => Promise.resolve(bodyBuf.toString('utf8')),
            json: () => Promise.resolve(JSON.parse(bodyBuf.toString('utf8')) as unknown),
          });
        });
        res.on('error', reject);
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Channel HTTP request timed out after ${String(timeoutMs)}ms`));
    });
    req.on('error', reject);

    if (opts.body) {
      req.write(opts.body);
    }
    req.end();
  });
}

export class RateLimitedError extends Error {
  constructor(
    public readonly retryAfterSeconds: number,
    message = 'Upstream API rate limited',
  ) {
    super(message);
  }
}

export async function withRateLimitBackoff<T>(
  fn: () => Promise<T>,
  maxAttempts = 3,
  baseDelayMs = 250,
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === maxAttempts || !(err instanceof RateLimitedError)) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 150);
      const waitMs = Math.min(15_000, Math.max(err.retryAfterSeconds * 1000, baseDelayMs * 2 ** (attempt - 1)) + jitter);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  throw lastErr;
}
