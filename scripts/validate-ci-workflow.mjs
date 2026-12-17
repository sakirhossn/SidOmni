import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CI_PATH = path.resolve(__dirname, '..', '.github', 'workflows', 'ci.yml');

/**
 * Validates .github/workflows/ci.yml structure, pinned action SHAs/digests,
 * least-privilege permissions, and OSV reusable workflow requirements.
 */
export function validateCiWorkflow(workflowPath = DEFAULT_CI_PATH) {
  const raw = fs.readFileSync(workflowPath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const errors = [];

  // 1. Top-level permissions must be strictly contents: read
  const topPermsIdx = lines.findIndex((l) => /^permissions:\s*$/.test(l));
  if (topPermsIdx === -1) {
    errors.push('Missing top-level permissions block.');
  } else {
    const topPermLines = [];
    for (let i = topPermsIdx + 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim() || line.trim().startsWith('#')) continue;
      if (!/^\s+/.test(line)) break;
      topPermLines.push(line.trim());
    }
    if (topPermLines.length !== 1 || topPermLines[0] !== 'contents: read') {
      errors.push(`Top-level permissions must be strictly 'contents: read'; found: ${topPermLines.join(', ')}`);
    }
  }

  // 2. Parse top-level jobs under `jobs:`
  const jobsIdx = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (jobsIdx === -1) {
    errors.push('Missing top-level jobs: block.');
  }
  const jobBlocks = new Map();
  if (jobsIdx !== -1) {
    let currentJob = null;
    let currentLines = [];
    for (let i = jobsIdx + 1; i < lines.length; i++) {
      const line = lines[i];
      if (/^\S/.test(line) && line.trim() !== '' && !line.trim().startsWith('#')) {
        break;
      }
      const jobMatch = line.match(/^  ([a-zA-Z0-9_-]+):\s*$/);
      if (jobMatch) {
        if (currentJob) jobBlocks.set(currentJob, currentLines);
        currentJob = jobMatch[1];
        currentLines = [];
      } else if (currentJob) {
        currentLines.push(line);
      }
    }
    if (currentJob) jobBlocks.set(currentJob, currentLines);
  }

  const requiredJobs = [
    'quality-and-security',
    'gitleaks',
    'semgrep',
    'trivy',
    'osv-scanner',
    'postgres-rls-verification',
    'e2e-accessibility',
    'docker-smoke-test',
  ];
  for (const job of requiredJobs) {
    if (!jobBlocks.has(job)) {
      errors.push(`Missing required independent job '${job}'.`);
    }
  }

  // 3. All `uses:` must be pinned to 40-char commit SHA
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*(?:-\s*)?uses:\s*([^\s#]+)/);
    if (m) {
      const ref = m[1];
      if (!/@[0-9a-f]{40}$/.test(ref)) {
        errors.push(`Line ${i + 1}: Action/workflow '${ref}' must be pinned to a 40-character commit SHA.`);
      }
    }
  }

  // 4. Semgrep container image must be pinned by sha256 digest, never :latest
  const semgrepLines = jobBlocks.get('semgrep') ?? [];
  const semgrepText = semgrepLines.join('\n');
  if (/semgrep\/semgrep:latest/.test(semgrepText)) {
    errors.push('Semgrep job must not use floating :latest image tag.');
  }
  if (!/semgrep\/semgrep:[^\s@]+@sha256:[0-9a-f]{64}/.test(semgrepText)) {
    errors.push('Semgrep job must pin semgrep/semgrep image with an immutable @sha256 digest.');
  }

  // 5. No continue-on-error: true on mandatory checks
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*continue-on-error:\s*true\b/.test(lines[i])) {
      errors.push(`Line ${i + 1}: continue-on-error: true is forbidden in CI.`);
    }
  }

  // 6. OSV Scanner reusable workflow caller permissions & enforcement safeguard
  const osvLines = jobBlocks.get('osv-scanner') ?? [];
  const osvText = osvLines.join('\n');
  if (
    !/uses:\s*google\/osv-scanner-action\/\.github\/workflows\/osv-scanner-reusable\.yml@[0-9a-f]{40}/.test(
      osvText,
    )
  ) {
    errors.push('osv-scanner job must invoke the pinned google/osv-scanner-action reusable workflow.');
  }
  const osvPermIdx = osvLines.findIndex((l) => /^\s{4}permissions:\s*$/.test(l));
  if (osvPermIdx === -1) {
    errors.push('osv-scanner job must declare an explicit permissions block.');
  } else {
    const permsSet = new Set();
    for (let i = osvPermIdx + 1; i < osvLines.length; i++) {
      const line = osvLines[i];
      if (!line.trim() || line.trim().startsWith('#')) continue;
      if (!/^\s{6,}/.test(line)) break;
      permsSet.add(line.trim());
    }
    for (const req of ['contents: read', 'actions: read', 'security-events: write']) {
      if (!permsSet.has(req)) {
        errors.push(`osv-scanner job permissions missing required '${req}' for reusable workflow.`);
      }
    }
  }
  if (!/fail-on-vuln:\s*true\b/.test(osvText)) {
    errors.push('osv-scanner job must enforce fail-on-vuln: true.');
  }
  if (!/upload-sarif:\s*false\b/.test(osvText)) {
    errors.push('osv-scanner job must preserve upload-sarif: false.');
  }

  // 7. E2E job must run the full browser suite (`pnpm test:e2e`), use APP_ENV: ci, and check live/ready health
  const e2eText = (jobBlocks.get('e2e-accessibility') ?? []).join('\n');
  if (!/pnpm test:e2e\b/.test(e2eText)) {
    errors.push('e2e-accessibility job must run the full browser suite (pnpm test:e2e).');
  }
  if (!/APP_ENV:\s*ci\b/.test(e2eText)) {
    errors.push('e2e-accessibility job must set APP_ENV: ci (matching packages/shared/src/env.ts).');
  }
  if (!/\/api\/v1\/health\/live/.test(e2eText) || !/\/api\/v1\/health\/ready/.test(e2eText)) {
    errors.push('e2e-accessibility job must verify both /api/v1/health/live and /api/v1/health/ready.');
  }

  // 8. Docker smoke-test job must build production Dockerfile and verify health/non-root/heartbeat/PDF/storage
  const dockerText = (jobBlocks.get('docker-smoke-test') ?? []).join('\n');
  if (!/infrastructure\/Dockerfile/.test(dockerText) || !/renderSanitizedHtmlToPdf/.test(dockerText)) {
    errors.push('docker-smoke-test job must build infrastructure/Dockerfile and verify container PDF generation.');
  }
  if (!/COOKIE_SECURE=true/.test(dockerText) || !/CORS_ALLOWED_ORIGINS=https:\/\//.test(dockerText)) {
    errors.push('docker-smoke-test job must enforce COOKIE_SECURE=true and HTTPS CORS_ALLOWED_ORIGINS.');
  }
  if (!/worker_heartbeats/.test(dockerText) || !/id -u/.test(dockerText)) {
    errors.push('docker-smoke-test job must verify worker_heartbeats and non-root container execution.');
  }

  // 9. Validate APP_ENV and PORT_API alignment against packages/shared/src/env.ts across CI & env templates
  const allowedAppEnvs = new Set(['local', 'ci', 'staging', 'production']);
  for (let i = 0; i < lines.length; i++) {
    const appEnvMatch = lines[i].match(/\bAPP_ENV[:=]\s*['"]?([a-zA-Z0-9_-]+)['"]?/);
    if (appEnvMatch && !allowedAppEnvs.has(appEnvMatch[1])) {
      errors.push(`Line ${i + 1}: Invalid APP_ENV '${appEnvMatch[1]}'; expected one of ${Array.from(allowedAppEnvs).join(', ')}.`);
    }
    if (/^\s*PORT:\s*\d+/.test(lines[i])) {
      errors.push(`Line ${i + 1}: Use PORT_API instead of PORT (matching packages/shared/src/env.ts).`);
    }
  }
  for (const templateRel of ['.env.example', 'infrastructure/.env.staging.example']) {
    const templatePath = path.resolve(__dirname, '..', templateRel);
    if (fs.existsSync(templatePath)) {
      const tRaw = fs.readFileSync(templatePath, 'utf8');
      const m = tRaw.match(/^APP_ENV=([^\r\n#]+)/m);
      if (!m || !allowedAppEnvs.has(m[1].trim())) {
        errors.push(`${templateRel}: APP_ENV must be one of ${Array.from(allowedAppEnvs).join(', ')}.`);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`CI workflow validation failed:\n- ${errors.join('\n- ')}`);
  }

  return { ok: true, jobs: Array.from(jobBlocks.keys()) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = validateCiWorkflow();
  console.warn(`CI workflow validated (${result.jobs.length} jobs: ${result.jobs.join(', ')})`);
}
