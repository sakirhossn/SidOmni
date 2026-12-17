import fs from 'node:fs';
import path from 'node:path';

/**
 * Loads root `.env.local` (and `.env` fallback) for local development/test runs
 * when monorepo workspace packages are executed from subdirectories (e.g. `apps/api`).
 * Strictly a no-op in production and CI, and never overwrites already-defined env vars.
 */
export function loadLocalDevEnv(startDir: string = process.cwd()): void {
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.APP_ENV === 'production' ||
    process.env.APP_ENV === 'ci' ||
    process.env.CI === 'true'
  ) {
    return;
  }

  const candidateDirs: string[] = [];
  let current = path.resolve(startDir);
  for (let i = 0; i < 6; i++) {
    candidateDirs.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  for (const dir of candidateDirs) {
    const envLocalPath = path.join(dir, '.env.local');
    const envPath = path.join(dir, '.env');
    const filesToLoad = [envLocalPath, envPath].filter((p) => fs.existsSync(p));
    if (filesToLoad.length === 0) continue;

    for (const filePath of filesToLoad) {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
        if (!match) continue;
        const key = match[1];
        if (!key || process.env[key] !== undefined) continue;
        let value = (match[2] ?? '').trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        process.env[key] = value;
      }
    }
    return;
  }
}
