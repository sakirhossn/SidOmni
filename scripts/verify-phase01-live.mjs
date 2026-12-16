import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { Client, Pool } = require(path.resolve('packages/database/node_modules/pg'));

function loadEnvLocal() {
  const envPath = path.resolve('.env.local');
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)=(.*)$/);
    if (m) {
      const val = m[2].trim().replace(/^["']|["']$/g, '');
      if (!process.env[m[1]]) {
        process.env[m[1]] = val;
      }
    }
  }
}

function base32Decode(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function generateTotp(secret, stepOffset = 0) {
  const key = base32Decode(secret);
  const counter = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

function parseSetCookies(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const jar = {};
  for (const entry of raw) {
    const [pair] = entry.split(';');
    const eq = pair.indexOf('=');
    if (eq > 0) {
      jar[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
    }
  }
  return jar;
}

function cookieHeader(jar) {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function supabaseRequest(pathName, options = {}) {
  const url = `${process.env.SUPABASE_URL}${pathName}`;
  const headers = {
    apikey: process.env.SUPABASE_ANON_KEY,
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  return { status: res.status, ok: res.ok, data };
}

async function apiRequest(pathName, { method = 'GET', body, jar = {}, extraHeaders = {} } = {}) {
  const url = `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'}/api/v1${pathName}`;
  const headers = {
    Origin: process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000',
    ...extraHeaders,
  };
  if (Object.keys(jar).length > 0) {
    headers.Cookie = cookieHeader(jar);
  }
  if (method !== 'GET' && jar.sidomni_csrf && !headers['X-CSRF-Token']) {
    headers['X-CSRF-Token'] = jar.sidomni_csrf;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const updatedCookies = parseSetCookies(res);
  Object.assign(jar, updatedCookies);
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { status: res.status, ok: res.ok, data, jar };
}

async function main() {
  loadEnvLocal();
  const migrator = new Client({ connectionString: process.env.DIRECT_DATABASE_URL });
  const appDb = new Client({ connectionString: process.env.DATABASE_URL });
  await migrator.connect();
  await appDb.connect();

  const ts = Date.now();
  const ownerEmail = `sidomni.owner.${ts}@gmail.com`;
  const ownerPassword = `${crypto.randomBytes(16).toString('base64url')}!1Aa`;
  const user2Email = `sidomni.member.${ts}@gmail.com`;
  const user2Password = `${crypto.randomBytes(16).toString('base64url')}!2Bb`;

  let orgAId = null;
  let orgBId = null;
  let ownerUserId = null;
  let user2Id = null;

  try {
    // 1. Signup & Login (Supabase Auth)
    const signUp1 = await supabaseRequest('/auth/v1/signup', {
      method: 'POST',
      body: JSON.stringify({ email: ownerEmail, password: ownerPassword }),
    });
    assert.equal(signUp1.status, 200, `Signup 1 failed: ${JSON.stringify(signUp1.data)}`);
    assert.ok(signUp1.data.access_token, 'Confirm email must be OFF in dev for automated signup');
    ownerUserId = signUp1.data.user.id;

    const login1 = await supabaseRequest('/auth/v1/token?grant_type=password', {
      method: 'POST',
      body: JSON.stringify({ email: ownerEmail, password: ownerPassword }),
    });
    assert.equal(login1.status, 200, 'Password login failed');
    let aal1Token = login1.data.access_token;
    let refreshToken = login1.data.refresh_token;
    console.info('PASS [1] Supabase signup & password login');

    // Obtain CSRF token before state-changing requests
    const jar = {};
    const csrf1 = await apiRequest('/auth/csrf', { jar });
    assert.equal(csrf1.status, 200, 'CSRF bootstrap failed');

    // Un-onboarded user cannot exchange session
    const preOnboardSess = await apiRequest('/auth/session', {
      method: 'POST',
      jar,
      body: { accessToken: aal1Token },
    });
    assert.equal(preOnboardSess.status, 403, 'Expected 403 NO_ORG_MEMBERSHIP before onboarding');

    // 2. First-Owner Onboarding requires aal2 MFA (aal1 rejected)
    const preMfaOnboard = await apiRequest('/auth/onboarding', {
      method: 'POST',
      jar,
      body: {
        onboardingToken: process.env.OWNER_ONBOARDING_TOKEN,
        accessToken: aal1Token,
        organizationName: `SidOmni Live Org ${ts}`,
        organizationSlug: `sidomni-live-${ts}`,
        fullName: 'Phase One Owner',
      },
    });
    assert.equal(preMfaOnboard.status, 403, 'Expected 403 MFA_REQUIRED for aal1 onboarding');
    assert.equal(preMfaOnboard.data.errorCode, 'MFA_REQUIRED');

    // 3. TOTP MFA Enrollment & Verification -> aal2
    const enroll = await supabaseRequest('/auth/v1/factors', {
      method: 'POST',
      headers: { Authorization: `Bearer ${aal1Token}` },
      body: JSON.stringify({ factor_type: 'totp', friendly_name: `sidomni-${ts}` }),
    });
    assert.equal(enroll.status, 200, `MFA enroll failed: ${JSON.stringify(enroll.data)}`);
    const factorId = enroll.data.id;
    const totpSecret = enroll.data.totp.secret;

    const challenge = await supabaseRequest(`/auth/v1/factors/${factorId}/challenge`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${aal1Token}` },
      body: JSON.stringify({}),
    });
    assert.equal(challenge.status, 200, 'MFA challenge failed');

    const totpCode1 = generateTotp(totpSecret);
    const verifyMfa = await supabaseRequest(`/auth/v1/factors/${factorId}/verify`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${aal1Token}` },
      body: JSON.stringify({ challenge_id: challenge.data.id, code: totpCode1 }),
    });
    assert.equal(verifyMfa.status, 200, `MFA verify failed: ${JSON.stringify(verifyMfa.data)}`);
    const aal2Token = verifyMfa.data.access_token;
    refreshToken = verifyMfa.data.refresh_token;

    // Complete First-Owner Onboarding with aal2
    const onboardRes = await apiRequest('/auth/onboarding', {
      method: 'POST',
      jar,
      body: {
        onboardingToken: process.env.OWNER_ONBOARDING_TOKEN,
        accessToken: aal2Token,
        organizationName: `SidOmni Live Org ${ts}`,
        organizationSlug: `sidomni-live-${ts}`,
        fullName: 'Phase One Owner',
      },
    });
    orgAId = onboardRes.data?.organizationId ?? null;
    assert.ok(onboardRes.status === 200 || onboardRes.status === 201, `Onboarding failed: ${JSON.stringify(onboardRes.data)}`);
    assert.ok(orgAId, 'Expected organizationId from onboarding');

    // Second onboarding attempt must fail closed
    const onboardReplay = await apiRequest('/auth/onboarding', {
      method: 'POST',
      jar,
      body: {
        onboardingToken: process.env.OWNER_ONBOARDING_TOKEN,
        accessToken: aal2Token,
        organizationName: `Second Org ${ts}`,
        organizationSlug: `second-org-${ts}`,
        fullName: 'Attacker',
      },
    });
    assert.equal(onboardReplay.status, 403, 'Second onboarding must fail closed');
    console.info('PASS [2] First-owner onboarding (aal2 enforced & replay protected)');

    // Verify aal1 session is blocked on MFA-protected route, while aal2 succeeds
    const aal1Jar = {};
    await apiRequest('/auth/csrf', { jar: aal1Jar });
    const sess1 = await apiRequest('/auth/session', {
      method: 'POST',
      jar: aal1Jar,
      body: { accessToken: aal1Token },
    });
    assert.equal(sess1.status, 200, `aal1 session exchange failed: ${JSON.stringify(sess1.data)}`);
    assert.equal(sess1.data.aal, 'aal1');
    const blockedMfa = await apiRequest('/admin/audit-logs', { jar: aal1Jar });
    assert.equal(blockedMfa.status, 403, 'aal1 must be rejected on MFA-required route');

    const sess2 = await apiRequest('/auth/session', {
      method: 'POST',
      jar,
      body: { accessToken: aal2Token },
    });
    assert.equal(sess2.status, 200, `aal2 session exchange failed: ${JSON.stringify(sess2.data)}`);
    assert.equal(sess2.data.aal, 'aal2');
    assert.ok(jar.sidomni_access_token && jar.sidomni_csrf, 'Session cookies missing');

    const allowedMfa = await apiRequest('/admin/audit-logs', { jar });
    assert.equal(allowedMfa.status, 200, 'aal2 must access MFA-protected route');
    console.info('PASS [3] TOTP MFA enrollment, aal1 block, and aal2 enforcement');

    // 4. Challenge-based Step-Up Authentication
    const stepUpChal = await apiRequest('/auth/step-up/challenge', { method: 'POST', jar });
    assert.equal(stepUpChal.status, 200, `Step-up challenge failed: ${JSON.stringify(stepUpChal.data)}`);
    const { challengeId } = stepUpChal.data;
    assert.ok(challengeId);

    const totpCode2 = generateTotp(totpSecret);
    const stepUpVerify = await apiRequest('/auth/step-up', {
      method: 'POST',
      jar,
      body: { challengeId, factorId, code: totpCode2 },
    });
    assert.equal(stepUpVerify.status, 200, `Step-up verify failed: ${JSON.stringify(stepUpVerify.data)}`);
    assert.equal(stepUpVerify.data.status, 'step_up_verified');

    // Challenge replay must fail
    const stepUpReplay = await apiRequest('/auth/step-up', {
      method: 'POST',
      jar,
      body: { challengeId, factorId, code: totpCode2 },
    });
    assert.equal(stepUpReplay.status, 403, 'Replayed step-up challenge must be rejected');
    console.info('PASS [4] Challenge-based step-up authentication & replay protection');

    // 5. Last-Owner Protection
    const demoteLastOwner = await apiRequest(`/admin/users/${ownerUserId}/role`, {
      method: 'PATCH',
      jar,
      body: { roleCode: 'ADMIN' },
    });
    assert.equal(
      demoteLastOwner.status,
      409,
      `Expected 409 LAST_OWNER_PROTECTED, got ${demoteLastOwner.status}: ${JSON.stringify(demoteLastOwner.data)}`,
    );
    assert.equal(demoteLastOwner.data.errorCode, 'LAST_OWNER_PROTECTED');
    console.info('PASS [5] Last-owner protection (409 LAST_OWNER_PROTECTED)');

    // 6. Organization Switching & 7. Tenant Isolation
    const signUp2 = await supabaseRequest('/auth/v1/signup', {
      method: 'POST',
      body: JSON.stringify({ email: user2Email, password: user2Password }),
    });
    assert.equal(signUp2.status, 200);
    user2Id = signUp2.data.user.id;

    // Provision Org B + membership for ownerUserId and user2Id via migrator
    const orgBRow = await migrator.query(
      `INSERT INTO public.organizations (name, slug) VALUES ($1, $2) RETURNING id`,
      [`SidOmni Org B ${ts}`, `sidomni-org-b-${ts}`],
    );
    orgBId = orgBRow.rows[0].id;
    await migrator.query(
      `INSERT INTO public.organization_settings (organization_id) VALUES ($1)`,
      [orgBId],
    );
    await migrator.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, $3)`,
      [user2Id, user2Email, 'Org B Member'],
    );
    const ownerRole = await migrator.query(`SELECT id FROM public.roles WHERE code = 'ORG_OWNER'`);
    const viewerRole = await migrator.query(`SELECT id FROM public.roles WHERE code = 'AUDITOR'`);
    await migrator.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id) VALUES ($1, $2, $3)`,
      [orgBId, ownerUserId, ownerRole.rows[0].id],
    );
    await migrator.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id) VALUES ($1, $2, $3)`,
      [orgBId, user2Id, viewerRole.rows[0].id],
    );

    const switchToB = await apiRequest('/auth/switch-org', {
      method: 'POST',
      jar,
      body: { organizationId: orgBId },
    });
    assert.equal(switchToB.status, 200, `Switch to Org B failed: ${JSON.stringify(switchToB.data)}`);
    assert.equal(switchToB.data.organizationId, orgBId);
    const meOrgB = await apiRequest('/auth/me', { jar });
    assert.equal(meOrgB.status, 200);
    assert.equal(meOrgB.data.activeOrganizationId, orgBId);

    const switchUnauthorized = await apiRequest('/auth/switch-org', {
      method: 'POST',
      jar,
      body: { organizationId: '99999999-9999-4999-8999-999999999999' },
    });
    assert.equal(switchUnauthorized.status, 403, 'Switching to unauthorized org must fail');

    // Switch back to Org A
    const switchToA = await apiRequest('/auth/switch-org', {
      method: 'POST',
      jar,
      body: { organizationId: orgAId },
    });
    assert.equal(switchToA.status, 200);
    console.info('PASS [6] Organization switching & unauthorized org rejection');

    // Tenant Isolation (DB FORCE RLS + Positive/Negative Presence + Connection Pool Isolation + Cross-Tenant User 2)
    const unsetLogs = await appDb.query('SELECT id FROM public.audit_logs');
    assert.equal(unsetLogs.rows.length, 0, 'FORCE RLS must return 0 rows when app.current_org_id is unset');

    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
      const c1 = await pool.connect();
      try {
        await c1.query('BEGIN');
        await c1.query(`SELECT set_config('app.current_org_id', $1, true)`, [orgAId]);
        const orgAMembers = await c1.query('SELECT organization_id, user_id FROM public.org_memberships');
        await c1.query('COMMIT');
        assert.ok(orgAMembers.rows.length > 0, 'Org A must see its own authorized membership records');
        assert.ok(
          orgAMembers.rows.some((r) => r.organization_id === orgAId && r.user_id === ownerUserId),
          'Org A authorized owner record must be present',
        );
        assert.ok(
          orgAMembers.rows.every((r) => r.organization_id === orgAId && r.user_id !== user2Id),
          'Org B unauthorized records must be absent when scoped to Org A',
        );
      } finally {
        c1.release();
      }

      // Reuse the exact same pooled connection (max: 1) without SET LOCAL -> must fail closed
      const c2 = await pool.connect();
      try {
        const leakedMembers = await c2.query('SELECT id FROM public.org_memberships');
        const leakedLogs = await c2.query('SELECT id FROM public.audit_logs');
        assert.equal(leakedMembers.rows.length, 0, 'Pooled connection must not leak org_memberships after COMMIT');
        assert.equal(leakedLogs.rows.length, 0, 'Pooled connection must not leak audit_logs after COMMIT');

        await c2.query('BEGIN');
        await c2.query(`SELECT set_config('app.current_org_id', $1, true)`, [orgBId]);
        const orgBMembers = await c2.query('SELECT organization_id, user_id FROM public.org_memberships');
        await c2.query('COMMIT');
        assert.ok(
          orgBMembers.rows.some((r) => r.organization_id === orgBId && r.user_id === user2Id),
          'Org B authorized member record must be present',
        );
        assert.ok(
          orgBMembers.rows.every((r) => r.organization_id === orgBId),
          'Org A unauthorized records must be absent when scoped to Org B',
        );
      } finally {
        c2.release();
      }
    } finally {
      await pool.end();
    }

    // Concurrent last-owner demotion test (2 ORG_OWNERs in Org B; concurrent demotions must leave >= 1 owner)
    await migrator.query(
      `UPDATE public.org_memberships SET role_id = $1 WHERE organization_id = $2 AND user_id = $3`,
      [ownerRole.rows[0].id, orgBId, user2Id],
    );
    const loginB = await supabaseRequest('/auth/v1/token?grant_type=password', {
      method: 'POST',
      body: JSON.stringify({ email: ownerEmail, password: ownerPassword }),
    });
    assert.equal(loginB.status, 200);
    const chalB = await supabaseRequest(`/auth/v1/factors/${factorId}/challenge`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${loginB.data.access_token}` },
      body: JSON.stringify({}),
    });
    assert.equal(chalB.status, 200);
    const verB = await supabaseRequest(`/auth/v1/factors/${factorId}/verify`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${loginB.data.access_token}` },
      body: JSON.stringify({ challenge_id: chalB.data.id, code: generateTotp(totpSecret) }),
    });
    assert.equal(verB.status, 200);

    const jarOrgB = {};
    await apiRequest('/auth/csrf', { jar: jarOrgB });
    const sessOrgB = await apiRequest('/auth/session', {
      method: 'POST',
      jar: jarOrgB,
      body: { accessToken: verB.data.access_token, organizationId: orgBId },
    });
    assert.equal(sessOrgB.status, 200);

    const [demote1, demote2] = await Promise.all([
      apiRequest(`/admin/users/${user2Id}/role`, {
        method: 'PATCH',
        jar: jarOrgB,
        body: { roleCode: 'ADMIN' },
      }),
      apiRequest(`/admin/users/${ownerUserId}/role`, {
        method: 'PATCH',
        jar: jarOrgB,
        body: { roleCode: 'ADMIN' },
      }),
    ]);
    const statuses = [demote1.status, demote2.status].sort();
    assert.deepEqual(
      statuses,
      [200, 409],
      `Concurrent last-owner demotion must allow 1 and block 1 with 409, got ${JSON.stringify(statuses)}`,
    );
    const remainingOwners = await migrator.query(
      `SELECT m.id FROM public.org_memberships m INNER JOIN public.roles r ON r.id = m.role_id WHERE m.organization_id = $1 AND r.code = 'ORG_OWNER' AND m.is_active = TRUE`,
      [orgBId],
    );
    assert.equal(remainingOwners.rows.length, 1, 'Exactly 1 active ORG_OWNER must remain after concurrent demotion');

    const jar2 = {};
    await apiRequest('/auth/csrf', { jar: jar2 });
    const sessUser2 = await apiRequest('/auth/session', {
      method: 'POST',
      jar: jar2,
      body: { accessToken: signUp2.data.access_token },
    });
    assert.equal(sessUser2.status, 200);
    const user2CrossSwitch = await apiRequest('/auth/switch-org', {
      method: 'POST',
      jar: jar2,
      body: { organizationId: orgAId },
    });
    assert.equal(user2CrossSwitch.status, 403, 'User 2 must not switch into Org A');
    console.info('PASS [7] Tenant isolation (FORCE RLS + cross-tenant API rejection)');

    // 8. Token Refresh (does not extend expires_at or reset step_up_verified_at)
    const beforeRefresh = await migrator.query(
      `SELECT expires_at, step_up_verified_at FROM public.user_sessions WHERE user_id = $1 AND status = 'ACTIVE'`,
      [ownerUserId],
    );
    const refreshRes = await supabaseRequest('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    assert.equal(refreshRes.status, 200, `Token refresh failed: ${JSON.stringify(refreshRes.data)}`);

    const sessAfterRefresh = await apiRequest('/auth/session', {
      method: 'POST',
      jar,
      body: { accessToken: refreshRes.data.access_token },
    });
    assert.equal(sessAfterRefresh.status, 200);
    const afterRefresh = await migrator.query(
      `SELECT expires_at, step_up_verified_at FROM public.user_sessions WHERE user_id = $1 AND status = 'ACTIVE'`,
      [ownerUserId],
    );
    assert.equal(
      beforeRefresh.rows[0].expires_at.getTime(),
      afterRefresh.rows[0].expires_at.getTime(),
      'Token refresh must not extend session expires_at',
    );
    assert.equal(
      beforeRefresh.rows[0].step_up_verified_at?.getTime(),
      afterRefresh.rows[0].step_up_verified_at?.getTime(),
      'Token refresh must not reset step_up_verified_at',
    );
    console.info('PASS [8] Token refresh preserves expires_at and step_up_verified_at');

    // 9. Password Recovery
    const recoverRes = await supabaseRequest('/auth/v1/recover', {
      method: 'POST',
      body: JSON.stringify({ email: ownerEmail }),
    });
    assert.equal(recoverRes.status, 200, `Password recovery failed: ${JSON.stringify(recoverRes.data)}`);
    console.info('PASS [9] Password recovery flow');

    // 10. Session Revocation & Replay Rejection
    const revokeAllRes = await apiRequest('/auth/sessions/revoke-all', {
      method: 'POST',
      jar,
    });
    assert.equal(revokeAllRes.status, 200, `Revoke-all failed: ${JSON.stringify(revokeAllRes.data)}`);

    const meAfterRevoke = await apiRequest('/auth/me', { jar });
    assert.equal(meAfterRevoke.status, 401, 'Revoked session must be rejected on /auth/me');

    const replayRevoked = await apiRequest('/auth/session', {
      method: 'POST',
      jar,
      body: { accessToken: refreshRes.data.access_token },
    });
    assert.equal(replayRevoked.status, 401, 'Replaying JWT for revoked session must fail');
    console.info('PASS [10] Session revocation & replay rejection');

    console.info('\nALL 10 LIVE INTEGRATION CHECKS PASSED!');
  } finally {
    // Cleanup test records so dev DB stays clean
    await migrator.query(`DELETE FROM public.audit_logs WHERE organization_id IN ($1, $2)`, [orgAId, orgBId].filter(Boolean).length ? [orgAId, orgBId] : ['00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000']);
    if (orgAId) await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgAId]);
    if (orgBId) await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgBId]);
    if (ownerUserId) await migrator.query(`DELETE FROM public.user_profiles WHERE id = $1`, [ownerUserId]);
    if (user2Id) await migrator.query(`DELETE FROM public.user_profiles WHERE id = $1`, [user2Id]);
    await migrator.end();
    await appDb.end();
  }
}

main().catch((err) => {
  console.error('LIVE INTEGRATION TEST FAILED:', err);
  process.exit(1);
});
