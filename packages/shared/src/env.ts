import { z } from 'zod';

export const serverEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ENV: z.enum(['local', 'ci', 'staging', 'production']).default('local'),
  PORT_API: z.coerce.number().int().min(1).max(65535).default(3001),
  CORS_ALLOWED_ORIGINS: z
    .string()
    .min(1)
    .transform((s) => s.split(',').map((o) => o.trim()).filter(Boolean)),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DIRECT_DATABASE_URL: z.string().optional(),
  SUPABASE_URL: z.url('SUPABASE_URL must be a valid URL'),
  SUPABASE_ANON_KEY: z.string().min(1, 'SUPABASE_ANON_KEY is required'),
  SUPABASE_JWKS_URL: z.url().optional(),
  SUPABASE_JWT_SECRET: z.string().optional(),
  CSRF_SECRET: z.string().min(32, 'CSRF_SECRET must be at least 32 characters'),
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  SESSION_IDLE_TIMEOUT_MINUTES: z.coerce.number().int().min(5).max(1440).default(30),
  SESSION_PRIVILEGED_IDLE_TIMEOUT_MINUTES: z.coerce.number().int().min(5).max(240).default(15),
  SESSION_MAX_LIFETIME_HOURS: z.coerce.number().int().min(1).max(72).default(12),
  RECENT_AUTH_WINDOW_MINUTES: z.coerce.number().int().min(1).max(60).default(10),
  OWNER_ONBOARDING_TOKEN: z.string().min(16).optional(),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  HEALTH_CHECK_TOKEN: z.string().min(16).optional(),
  WORKER_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(5000).max(300000).default(30000),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).optional(),
  PRIVATE_STORAGE_DIR: z.string().min(1).optional(),
  SUPABASE_USE_LEGACY_HS256: z.string().optional(),
  SKIP_DB_CONNECT: z.string().optional(),
}).superRefine((data, ctx) => {
  const isProd = data.NODE_ENV === 'production' || data.APP_ENV === 'production';
  if (!isProd) return;

  if (!data.COOKIE_SECURE) {
    ctx.addIssue({ code: 'custom', path: ['COOKIE_SECURE'], message: 'COOKIE_SECURE must be true in production' });
  }
  if (data.SUPABASE_USE_LEGACY_HS256 === 'true') {
    ctx.addIssue({
      code: 'custom',
      path: ['SUPABASE_USE_LEGACY_HS256'],
      message: 'Legacy HS256 JWT verification is prohibited in production',
    });
  }
  if (data.SKIP_DB_CONNECT === 'true') {
    ctx.addIssue({ code: 'custom', path: ['SKIP_DB_CONNECT'], message: 'SKIP_DB_CONNECT cannot be true in production' });
  }
  if (!data.HEALTH_CHECK_TOKEN) {
    ctx.addIssue({ code: 'custom', path: ['HEALTH_CHECK_TOKEN'], message: 'HEALTH_CHECK_TOKEN is required in production' });
  }
  for (const origin of data.CORS_ALLOWED_ORIGINS) {
    if (!origin.startsWith('https://') || origin.includes('localhost')) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ALLOWED_ORIGINS'],
        message: `Production CORS origin must be HTTPS and non-localhost: ${origin}`,
      });
    }
  }
  const placeholderCheck: Array<[string, string | undefined]> = [
    ['CSRF_SECRET', data.CSRF_SECRET],
    ['DATABASE_URL', data.DATABASE_URL],
    ['SUPABASE_URL', data.SUPABASE_URL],
    ['SUPABASE_ANON_KEY', data.SUPABASE_ANON_KEY],
    ['HEALTH_CHECK_TOKEN', data.HEALTH_CHECK_TOKEN],
  ];
  for (const [key, val] of placeholderCheck) {
    if (val && /CHANGE_ME|YOUR_DEV_|example\.supabase/i.test(val)) {
      ctx.addIssue({ code: 'custom', path: [key], message: `${key} contains a placeholder value in production` });
    }
  }
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export function validateServerEnv(rawEnv: Record<string, string | undefined>): ServerEnv {
  const parsed = serverEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${fields}`);
  }
  return parsed.data;
}
