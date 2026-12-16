import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const scriptPath = path.resolve(__dirname, '../../../../scripts/validate-ci-workflow.mjs');
const workflowPath = path.resolve(__dirname, '../../../../.github/workflows/ci.yml');

describe('GitHub Actions CI workflow security safeguards', () => {
  it('validates .github/workflows/ci.yml with independent pinned scanner jobs and OSV permissions', () => {
    const res = spawnSync(process.execPath, [scriptPath], { encoding: 'utf8' });
    expect(res.status).toBe(0);
    const combined = `${res.stdout}${res.stderr}`;
    expect(combined).toContain('CI workflow validated');
    expect(combined).toContain('osv-scanner');
  });

  it('rejects removal of security-events: write from the osv-scanner reusable workflow job', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidomni-ci-test-'));
    const tmpWorkflow = path.join(tmpDir, 'ci.yml');
    try {
      const original = fs.readFileSync(workflowPath, 'utf8');
      const broken = original.replace(/\r?\n\s{6}security-events: write/, '');
      fs.writeFileSync(tmpWorkflow, broken, 'utf8');
      expect(() =>
        execFileSync(
          process.execPath,
          ['--input-type=module', '-e', `import { validateCiWorkflow } from ${JSON.stringify(`file://${scriptPath.replace(/\\/g, '/')}`)}; validateCiWorkflow(${JSON.stringify(tmpWorkflow)});`],
          { encoding: 'utf8', stdio: 'pipe' },
        ),
      ).toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
