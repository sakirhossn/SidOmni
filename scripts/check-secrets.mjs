import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const PATTERNS = [
  /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[A-Za-z0-9_-]{20,}/,
  /postgresql:\/\/[a-zA-Z0-9_]+:(?!CHANGE_ME|ci_postgres_password)[A-Za-z0-9_!@#$%^&*]{8,}@/,
  /sbp_[a-f0-9]{40}/,
];

const IGNORE_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'test-results', '.turbo']);

function scanDir(dir, findings) {
  for (const entry of readdirSync(dir)) {
    if (IGNORE_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      scanDir(full, findings);
    } else if (st.isFile() && st.size < 1_000_000 && !entry.endsWith('.png') && !entry.endsWith('.zip')) {
      const content = readFileSync(full, 'utf8');
      for (const re of PATTERNS) {
        if (re.test(content)) {
          findings.push(`${full}: matched ${re.source}`);
        }
      }
    }
  }
}

const findings = [];
scanDir(process.cwd(), findings);
if (findings.length > 0) {
  console.error('Potential secret(s) detected:\n' + findings.join('\n'));
  process.exit(1);
}
console.info('Local secret scan passed: 0 potential secrets found.');
