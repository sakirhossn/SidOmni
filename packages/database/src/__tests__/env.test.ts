import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadLocalDevEnv } from '../env';

describe('loadLocalDevEnv', () => {
  it('loads root .env.local without overwriting existing vars and skips production/ci', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sidomni-env-'));
    const nestedDir = path.join(tmpRoot, 'apps', 'api', 'src');
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, '.env.local'), 'SIDOMNI_TEST_A=from_file\nSIDOMNI_TEST_B="quoted_val"\n', 'utf8');

    const prevNodeEnv = process.env.NODE_ENV;
    const prevAppEnv = process.env.APP_ENV;
    const prevCi = process.env.CI;
    const prevA = process.env.SIDOMNI_TEST_A;
    const prevB = process.env.SIDOMNI_TEST_B;
    try {
      process.env.NODE_ENV = 'development';
      process.env.APP_ENV = 'local';
      delete process.env.CI;
      process.env.SIDOMNI_TEST_A = 'from_shell';
      delete process.env.SIDOMNI_TEST_B;

      loadLocalDevEnv(nestedDir);
      expect(process.env.SIDOMNI_TEST_A).toBe('from_shell');
      expect(process.env.SIDOMNI_TEST_B).toBe('quoted_val');

      delete process.env.SIDOMNI_TEST_B;
      process.env.NODE_ENV = 'production';
      loadLocalDevEnv(nestedDir);
      expect(process.env.SIDOMNI_TEST_B).toBeUndefined();

      process.env.NODE_ENV = 'test';
      process.env.APP_ENV = 'ci';
      loadLocalDevEnv(nestedDir);
      expect(process.env.SIDOMNI_TEST_B).toBeUndefined();

      process.env.APP_ENV = 'local';
      process.env.CI = 'true';
      loadLocalDevEnv(nestedDir);
      expect(process.env.SIDOMNI_TEST_B).toBeUndefined();
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = prevAppEnv;
      if (prevCi === undefined) delete process.env.CI;
      else process.env.CI = prevCi;
      if (prevA === undefined) delete process.env.SIDOMNI_TEST_A;
      else process.env.SIDOMNI_TEST_A = prevA;
      if (prevB === undefined) delete process.env.SIDOMNI_TEST_B;
      else process.env.SIDOMNI_TEST_B = prevB;
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
