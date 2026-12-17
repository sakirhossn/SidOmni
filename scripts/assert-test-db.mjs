/**
 * Fails closed unless an explicit, isolated non-production test database URL is configured.
 */
export function assertIsolatedTestDatabase(scriptName) {
  const dbUrl = process.env.DIRECT_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!dbUrl || dbUrl.trim() === '') {
    throw new Error(`[${scriptName}] Refusing to run: DATABASE_URL / DIRECT_DATABASE_URL is not configured.`);
  }
  if (process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production') {
    throw new Error(`[${scriptName}] Refusing to run test script when NODE_ENV/APP_ENV is production.`);
  }
  const parsed = new URL(dbUrl);
  const host = parsed.hostname.toLowerCase();
  const isLocalOrContainerHost = host === 'localhost' || host === '127.0.0.1' || host === 'postgres';
  if (!isLocalOrContainerHost && process.env.SIDOMNI_TEST_DB_CONFIRMED !== 'true') {
    throw new Error(
      `[${scriptName}] Refusing to run against non-local database host '${host}'. Set SIDOMNI_TEST_DB_CONFIRMED=true for an explicit isolated test DB.`,
    );
  }
  return dbUrl;
}
