import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * Cross-platform source-only review archive generator.
 * Excludes node_modules, .next, dist, .turbo, coverage, .env*, logs, and SidOmni-design-kit.zip.
 */
const ROOT = process.cwd();
const OUT_DIR = resolve(ROOT, '..');
const ARCHIVE_PATH = join(OUT_DIR, 'SidOmni-final-release-review.zip');

const INCLUDE_PATHS = [
  '.env.example',
  '.gitattributes',
  '.github',
  '.gitignore',
  '.node-version',
  '.prettierrc',
  'AGENTS.md',
  'README.md',
  'SECURITY.md',
  'package.json',
  'playwright.config.ts',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'turbo.json',
  'apps',
  'assets',
  'docs',
  'infrastructure',
  'packages',
  'scripts',
  'tests',
  'test-results/screenshots',
].filter((p) => existsSync(join(ROOT, p)));

mkdirSync(dirname(ARCHIVE_PATH), { recursive: true });

if (process.platform === 'win32') {
  const tarArgs = [
    '-a',
    '-c',
    '-f',
    ARCHIVE_PATH,
    '--exclude=node_modules',
    '--exclude=.next',
    '--exclude=dist',
    '--exclude=.turbo',
    '--exclude=coverage',
    '--exclude=*.log',
    '--exclude=*.tsbuildinfo',
    '--exclude=*.zip',
    '--exclude=.env',
    '--exclude=.env.local',
    '--exclude=.storage',
    '--exclude=uploads',
    '--exclude=backups',
    '--exclude=exports',
    '--exclude=SidOmni-design-kit.zip',
    ...INCLUDE_PATHS,
  ];
  execFileSync('tar.exe', tarArgs, { cwd: ROOT, stdio: 'inherit' });
} else {
  const zipArgs = [
    '-r',
    ARCHIVE_PATH,
    ...INCLUDE_PATHS,
    '-x',
    '*/node_modules/*',
    '*/.next/*',
    '*/dist/*',
    '*/.turbo/*',
    '*/coverage/*',
    '*.log',
    '*.tsbuildinfo',
    '*.zip',
    '.env',
    '.env.local',
    'SidOmni-design-kit.zip',
  ];
  execFileSync('zip', zipArgs, { cwd: ROOT, stdio: 'inherit' });
}

const sizeBytes = statSync(ARCHIVE_PATH).size;
console.info(
  `Created clean review archive: ${ARCHIVE_PATH} (${(sizeBytes / 1024).toFixed(1)} KB)`,
);
