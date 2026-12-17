/**
 * Fails closed unless an explicit, isolated non-production test database URL is configured.
 */
export function assertIsolatedTestDbUrl(dbUrl: string | undefined, suiteName: string): string {
  if (!dbUrl || dbUrl.trim() === '') {
    throw new Error(`[${suiteName}] Refusing to run: DIRECT_DATABASE_URL (or isolated test DB) is not configured.`);
  }
  if (process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production') {
    throw new Error(`[${suiteName}] Refusing to run test harness when NODE_ENV/APP_ENV is production.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(dbUrl);
  } catch {
    throw new Error(`[${suiteName}] Refusing to run: invalid database URL format.`);
  }
  const host = parsed.hostname.toLowerCase();
  const isLocalOrContainerHost = host === 'localhost' || host === '127.0.0.1' || host === 'postgres';
  if (!isLocalOrContainerHost && process.env.SIDOMNI_TEST_DB_CONFIRMED !== 'true') {
    throw new Error(
      `[${suiteName}] Refusing to run against non-local database host '${host}'. Set SIDOMNI_TEST_DB_CONFIRMED=true for an explicit isolated test DB.`,
    );
  }
  return dbUrl;
}
