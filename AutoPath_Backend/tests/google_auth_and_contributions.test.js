import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'events';
import app from '../src/app.js';
import { setupTestEnvironment } from './setup.js';
import { config } from '../src/config/environment.js';
import { query } from '../src/config/database.js';
import { clearGoogleJwksCache } from '../src/services/authService.js';

const TEST_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
const TEST_CLIENT_SECRET = 'test-google-client-secret';
const TEST_CALLBACK_URL = 'http://localhost:5000/api/auth/google/callback';
const TEST_KID = 'test-key-id-2026';

// Real ephemeral RSA keypair to cryptographically sign/verify RS256 ID tokens in tests
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = {
  ...publicKey.export({ format: 'jwk' }),
  kid: TEST_KID,
  alg: 'RS256',
  use: 'sig'
};

function signTestGoogleIdToken(payloadOverrides = {}, { key = privateKey, kid = TEST_KID } = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT', kid };
  const payload = {
    iss: 'https://accounts.google.com',
    aud: TEST_CLIENT_ID,
    sub: 'google-sub-1234567890',
    email: 'rider@example.com',
    email_verified: true,
    name: 'Test AutoPath Rider',
    picture: 'https://lh3.googleusercontent.com/a/test-avatar',
    iat: nowSec - 10,
    exp: nowSec + 3600,
    ...payloadOverrides
  };
  const h = Buffer.from(JSON.stringify(header)).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), key).toString('base64url');
  return `${h}.${p}.${sig}`;
}

function mockRequest(expressApp, method, url, { headers = {}, body = null, cookies = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method.toUpperCase();
    const parsedUrl = new URL(url, 'http://localhost:5000');
    req.url = parsedUrl.pathname + parsedUrl.search;
    req.originalUrl = req.url;
    req.path = parsedUrl.pathname;
    req.socket = { remoteAddress: '127.0.0.1' };
    req.connection = req.socket;
    req.ip = '127.0.0.1';
    req.headers = {
      'content-type': 'application/json',
      accept: 'application/json',
      ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
    };
    if (cookies) {
      req.cookies = cookies;
      req.headers.cookie = Object.entries(cookies).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ');
    }
    req.query = Object.fromEntries(parsedUrl.searchParams);
    req.body = body || {};

    const resHeaders = {};
    const setCookies = [];
    let statusCode = 200;

    const res = {
      statusCode: 200,
      status(code) {
        statusCode = code;
        this.statusCode = code;
        return this;
      },
      setHeader(name, val) {
        resHeaders[name.toLowerCase()] = val;
        return this;
      },
      getHeader(name) {
        return resHeaders[name.toLowerCase()];
      },
      removeHeader(name) {
        delete resHeaders[name.toLowerCase()];
        return this;
      },
      hasHeader(name) {
        return Object.prototype.hasOwnProperty.call(resHeaders, name.toLowerCase());
      },
      getHeaders() {
        return resHeaders;
      },
      set(name, val) {
        return this.setHeader(name, val);
      },
      cookie(name, val) {
        setCookies.push(`${name}=${encodeURIComponent(val)}`);
        resHeaders['set-cookie'] = [...setCookies];
      },
      clearCookie(name) {
        setCookies.push(`${name}=; Max-Age=0`);
        resHeaders['set-cookie'] = [...setCookies];
      },
      redirect(codeOrUrl, maybeUrl) {
        if (typeof codeOrUrl === 'number') {
          statusCode = codeOrUrl;
          resHeaders.location = maybeUrl;
        } else {
          statusCode = 302;
          resHeaders.location = codeOrUrl;
        }
        resolve({ status: statusCode, headers: resHeaders, setCookies, body: null });
      },
      json(data) {
        resHeaders['content-type'] = 'application/json';
        resolve({ status: statusCode, headers: resHeaders, setCookies, body: data });
      },
      send(data) {
        resolve({ status: statusCode, headers: resHeaders, setCookies, body: data });
      },
      end(data) {
        resolve({ status: statusCode, headers: resHeaders, setCookies, body: data || null });
      }
    };

    try {
      expressApp(req, res, (err) => {
        if (err) return reject(err);
        resolve({ status: statusCode, headers: resHeaders, setCookies, body: null });
      });
    } catch (e) {
      reject(e);
    }
  });
}

function buildContributionPayload(offsetLat = 0, offsetLng = 0, label = 'A') {
  const sLat = 22.6200 + offsetLat;
  const sLng = 88.3500 + offsetLng;
  const eLat = 22.6350 + offsetLat;
  const eLng = 88.3620 + offsetLng;
  return {
    start_name: `Test Start ${label}`,
    end_name: `Test End ${label}`,
    start_latitude: sLat,
    start_longitude: sLng,
    end_latitude: eLat,
    end_longitude: eLng,
    route_name: `Test Corridor ${label}`,
    estimated_fare: '₹15',
    description: 'Verification route submission',
    route_points: [
      { latitude: sLat, longitude: sLng, sequence: 1 },
      { latitude: (sLat + eLat) / 2, longitude: (sLng + eLng) / 2, sequence: 2 },
      { latitude: eLat, longitude: eLng, sequence: 3 }
    ]
  };
}

describe('Google Sign-In Foundation & Contribution Auth Feature Flag', () => {
  const originalFetch = global.fetch;
  const savedFlag = config.auth.requireAuthForContributions;
  const savedGoogleCfg = { ...config.googleAuth };
  let adminToken = null;
  let userToken = null;
  let userId = null;
  let secondUserToken = null;
  let anonSubmissionId = null;
  let userOwnedSubmissionId = null;

  before(async () => {
    const env = await setupTestEnvironment();
    adminToken = env.token;

    // Configure Google OAuth settings for test suite
    config.googleAuth.clientId = TEST_CLIENT_ID;
    config.googleAuth.clientSecret = TEST_CLIENT_SECRET;
    config.googleAuth.callbackUrl = TEST_CALLBACK_URL;
    config.googleAuth.frontendSuccessUrl = 'http://localhost:5173/contribute';
    config.googleAuth.frontendFailureUrl = 'http://localhost:5173/contribute?auth=failed';
    config.auth.rateLimitMax = 100;
    config.auth.requireAuthForContributions = false;
    clearGoogleJwksCache();

    // Stub Google JWKS & token endpoint network calls only
    global.fetch = async (url, opts) => {
      const target = String(url);
      if (target.startsWith('https://www.googleapis.com/oauth2/v3/certs')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'cache-control': 'max-age=3600' }),
          json: async () => ({ keys: [publicJwk] })
        };
      }
      if (target.startsWith('https://oauth2.googleapis.com/token')) {
        const params = new URLSearchParams(opts?.body || '');
        if (params.get('code') !== 'valid-google-auth-code') {
          return {
            ok: false,
            status: 400,
            headers: new Headers(),
            json: async () => ({ error: 'invalid_grant', error_description: 'Bad code' })
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            id_token: signTestGoogleIdToken({
              sub: 'google-sub-oauth-code',
              email: 'oauthcode@example.com',
              name: 'OAuth Code User'
            })
          })
        };
      }
      return originalFetch(url, opts);
    };
  });

  after(() => {
    global.fetch = originalFetch;
    config.auth.requireAuthForContributions = savedFlag;
    Object.assign(config.googleAuth, savedGoogleCfg);
    clearGoogleJwksCache();
  });

  test('1. GET /auth/config, GET /api/auth/config, and GET /api/auth/status report default flag false and expose no secrets', async () => {
    const cfg1 = await mockRequest(app, 'GET', '/auth/config');
    assert.equal(cfg1.status, 200);
    assert.deepEqual(cfg1.body, {
      googleAuthEnabled: true,
      requireAuthForContributions: false
    });

    const cfg2 = await mockRequest(app, 'GET', '/api/auth/config');
    assert.equal(cfg2.status, 200);
    assert.deepEqual(cfg2.body, {
      googleAuthEnabled: true,
      requireAuthForContributions: false
    });

    const res = await mockRequest(app, 'GET', '/api/auth/status');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.googleAuthEnabled, true);
    assert.equal(res.body.data.requireAuthForContributions, false);
    assert.equal(res.body.data.googleConfigured, true);
    assert.equal(res.body.data.authenticated, false);
    assert.equal(JSON.stringify(res.body).includes(TEST_CLIENT_SECRET), false);
  });

  test('2. POST /api/auth/google/verify verifies real RS256 Google ID token & persists user', async () => {
    const credential = signTestGoogleIdToken();
    const res = await mockRequest(app, 'POST', '/api/auth/google/verify', {
      body: { credential, role: 'admin', email: 'spoofed@evil.com' }
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.user.email, 'rider@example.com');
    assert.equal(res.body.data.user.googleId, 'google-sub-1234567890');
    assert.equal(res.body.data.user.role, 'user', 'Frontend must never spoof user role');
    assert.ok(res.body.data.user.id);
    assert.ok(res.body.data.token);
    assert.ok(res.setCookies.some(c => c.startsWith('autopath_user_token=')));

    userToken = res.body.data.token;
    userId = res.body.data.user.id;

    // Verify record persisted in database
    const dbUser = await query('SELECT * FROM users WHERE id = $1', [userId]);
    assert.equal(dbUser.rows.length, 1);
    assert.equal(dbUser.rows[0].google_id, 'google-sub-1234567890');
  });

  test('3. Rejects invalid, expired, wrong-audience, wrong-issuer, and unverified Google tokens', async () => {
    const otherPair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const badCases = [
      signTestGoogleIdToken({}, { key: otherPair.privateKey }),
      signTestGoogleIdToken({ aud: 'wrong-client-id.apps.googleusercontent.com' }),
      signTestGoogleIdToken({ iss: 'https://evil.example.com' }),
      signTestGoogleIdToken({ exp: Math.floor(Date.now() / 1000) - 600 }),
      signTestGoogleIdToken({ email_verified: false })
    ];

    for (const badToken of badCases) {
      const res = await mockRequest(app, 'POST', '/api/auth/google/verify', {
        body: { credential: badToken }
      });
      assert.equal(res.status, 401);
    }
  });

  test('4. Repeat Google sign-in updates display name while preserving existing role', async () => {
    await query("UPDATE users SET role = 'admin' WHERE id = $1", [userId]);
    const updatedCred = signTestGoogleIdToken({ name: 'Updated Rider Name' });
    const res = await mockRequest(app, 'POST', '/api/auth/google/verify', {
      body: { credential: updatedCred }
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.user.displayName, 'Updated Rider Name');
    assert.equal(res.body.data.user.role, 'admin');
    // Restore to standard user role for ownership tests
    await query("UPDATE users SET role = 'user' WHERE id = $1", [userId]);
  });

  test('5. OAuth 2.0 code flow enforces PKCE, CSRF state, and safe redirect allowlist', async () => {
    // Disallowed open redirect rejected
    const badRedirect = await mockRequest(
      app,
      'GET',
      '/api/auth/google?mode=json&returnTo=https://attacker.example/steal'
    );
    assert.equal(badRedirect.status, 400);

    // Valid initiation
    const initRes = await mockRequest(app, 'GET', '/api/auth/google?mode=json');
    assert.equal(initRes.status, 200);
    const authUrl = new URL(initRes.body.data.authUrl);
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
    const state = authUrl.searchParams.get('state');
    assert.ok(state);

    const stateCookie = initRes.setCookies.find(c => c.startsWith('autopath_oauth_state='));
    const verifierCookie = initRes.setCookies.find(c => c.startsWith('autopath_oauth_verifier='));
    const nonce = decodeURIComponent(stateCookie.split('=')[1]);
    const verifier = decodeURIComponent(verifierCookie.split('=')[1]);

    // Missing/wrong CSRF cookie rejected
    const csrfFail = await mockRequest(
      app,
      'GET',
      `/api/auth/google/callback?code=valid-google-auth-code&state=${encodeURIComponent(state)}&mode=json`,
      { cookies: { autopath_oauth_state: 'tampered-nonce', autopath_oauth_verifier: verifier } }
    );
    assert.equal(csrfFail.status, 401);

    // Valid callback succeeds and creates second user
    const cbRes = await mockRequest(
      app,
      'GET',
      `/api/auth/google/callback?code=valid-google-auth-code&state=${encodeURIComponent(state)}&mode=json`,
      { cookies: { autopath_oauth_state: nonce, autopath_oauth_verifier: verifier } }
    );
    assert.equal(cbRes.status, 200, `Expected 200, got ${cbRes.status}: ${JSON.stringify(cbRes.body)}`);
    assert.equal(cbRes.body.data.user.email, 'oauthcode@example.com');
    secondUserToken = cbRes.body.data.token;
  });

  test('6. GET /api/auth/me and POST /api/auth/logout; user token cannot access /api/admin/*', async () => {
    const anonMe = await mockRequest(app, 'GET', '/api/auth/me');
    assert.equal(anonMe.status, 401);

    const authMe = await mockRequest(app, 'GET', '/api/auth/me', {
      headers: { Authorization: `Bearer ${userToken}` }
    });
    assert.equal(authMe.status, 200);
    assert.equal(authMe.body.data.user.id, userId);

    const adminAttempt = await mockRequest(app, 'GET', '/api/admin/routes', {
      headers: { Authorization: `Bearer ${userToken}` }
    });
    assert.ok(
      adminAttempt.status === 401 || adminAttempt.status === 403,
      `User token must be rejected from /api/admin/* (got ${adminAttempt.status})`
    );

    const logoutRes = await mockRequest(app, 'POST', '/api/auth/logout');
    assert.equal(logoutRes.status, 200);
    assert.ok(logoutRes.setCookies.some(c => c.startsWith('autopath_user_token=') && c.includes('Max-Age=0')));
  });

  test('7. FLAG=false: anonymous and signed-in contributions succeed; ownership enforced on updates', async () => {
    config.auth.requireAuthForContributions = false;

    // Anonymous create
    const anonCreate = await mockRequest(app, 'POST', '/api/contributions', {
      body: buildContributionPayload(0.01, 0.01, 'Anon')
    });
    assert.equal(anonCreate.status, 201);
    assert.equal(anonCreate.body.data.contributedByUserId, null);
    anonSubmissionId = anonCreate.body.id;

    // Anonymous update on anonymous pending contribution succeeds
    const anonUpdate = await mockRequest(app, 'PUT', `/api/contributions/${anonSubmissionId}`, {
      body: { description: 'Updated anonymously while flag is false' }
    });
    assert.equal(anonUpdate.status, 200);
    assert.equal(anonUpdate.body.data.description, 'Updated anonymously while flag is false');

    // Signed-in create attaches authenticated user ID
    const userCreate = await mockRequest(app, 'POST', '/api/contributions', {
      headers: { Authorization: `Bearer ${userToken}` },
      body: { ...buildContributionPayload(0.04, 0.04, 'SignedIn'), contributed_by_user_id: '00000000-0000-0000-0000-000000000000' }
    });
    assert.equal(userCreate.status, 201);
    assert.equal(userCreate.body.data.contributedByUserId, userId, 'Must attach verified user ID, never spoofed body value');
    userOwnedSubmissionId = userCreate.body.id;

    // Anonymous cannot edit another user's owned contribution
    const stealAnon = await mockRequest(app, 'PUT', `/api/contributions/${userOwnedSubmissionId}`, {
      body: { description: 'Attempted hijack' }
    });
    assert.equal(stealAnon.status, 401);

    // Different signed-in user cannot edit another user's contribution
    const stealOtherUser = await mockRequest(app, 'PUT', `/api/contributions/${userOwnedSubmissionId}`, {
      headers: { Authorization: `Bearer ${secondUserToken}` },
      body: { description: 'Attempted cross-user edit' }
    });
    assert.equal(stealOtherUser.status, 403);
  });

  test('8. FLAG=true: anonymous contribution create/update rejected (401 + code, 0 DB rows); /api/auth/status stays 200; HttpOnly cookie succeeds & propagates on approval', async () => {
    config.auth.requireAuthForContributions = true;

    // /auth/config, /api/auth/config, and /api/auth/status MUST remain HTTP 200 when anonymous
    const cfg = await mockRequest(app, 'GET', '/auth/config');
    assert.equal(cfg.status, 200);
    assert.deepEqual(cfg.body, {
      googleAuthEnabled: true,
      requireAuthForContributions: true
    });

    const statusAnon = await mockRequest(app, 'GET', '/api/auth/status');
    assert.equal(statusAnon.status, 200, 'GET /api/auth/status must never return 401 when anonymous');
    assert.equal(statusAnon.body.data.requireAuthForContributions, true);
    assert.equal(statusAnon.body.data.authenticated, false);

    const beforeCountRes = await query('SELECT COUNT(*)::int AS cnt FROM route_submissions');
    const beforeCount = beforeCountRes.rows[0].cnt;

    // Anonymous POST rejected with 401 and AUTH_REQUIRED_FOR_CONTRIBUTIONS (even with spoofed frontend flags)
    const anonPost = await mockRequest(app, 'POST', '/api/contributions', {
      headers: { 'x-authenticated': 'true', 'x-user-id': userId },
      body: {
        ...buildContributionPayload(0.07, 0.07, 'BlockedAnon'),
        isAuthenticated: true,
        contributed_by_user_id: userId
      }
    });
    assert.equal(anonPost.status, 401);
    assert.equal(anonPost.body.success, false);
    assert.equal(anonPost.body.code, 'AUTH_REQUIRED_FOR_CONTRIBUTIONS');
    assert.equal(anonPost.body.message, 'Please sign in with Google before contributing.');

    // Invalid token POST rejected with 401 + AUTH_REQUIRED_FOR_CONTRIBUTIONS
    const badTokenPost = await mockRequest(app, 'POST', '/api/contributions', {
      cookies: { autopath_user_token: 'not-a-valid-jwt' },
      body: buildContributionPayload(0.07, 0.07, 'BadToken')
    });
    assert.equal(badTokenPost.status, 401);
    assert.equal(badTokenPost.body.code, 'AUTH_REQUIRED_FOR_CONTRIBUTIONS');

    // Anonymous PUT and PATCH rejected with 401 + AUTH_REQUIRED_FOR_CONTRIBUTIONS
    const anonPut = await mockRequest(app, 'PUT', `/api/contributions/${anonSubmissionId}`, {
      body: { description: 'Should be blocked' }
    });
    assert.equal(anonPut.status, 401);
    assert.equal(anonPut.body.code, 'AUTH_REQUIRED_FOR_CONTRIBUTIONS');

    const anonPatch = await mockRequest(app, 'PATCH', `/api/contributions/${anonSubmissionId}`, {
      body: { description: 'Should also be blocked' }
    });
    assert.equal(anonPatch.status, 401);
    assert.equal(anonPatch.body.code, 'AUTH_REQUIRED_FOR_CONTRIBUTIONS');

    // Confirm ZERO records created in database from rejected requests
    const afterRejectedCountRes = await query('SELECT COUNT(*)::int AS cnt FROM route_submissions');
    assert.equal(afterRejectedCountRes.rows[0].cnt, beforeCount, 'Rejected requests must not insert DB rows');

    // Authenticated POST via HttpOnly session cookie succeeds
    const authPost = await mockRequest(app, 'POST', '/api/contributions', {
      cookies: { autopath_user_token: userToken },
      body: buildContributionPayload(0.09, 0.09, 'AuthRequired')
    });
    assert.equal(authPost.status, 201);
    assert.equal(authPost.body.data.contributedByUserId, userId);

    // Authenticated owner PUT via HttpOnly session cookie succeeds
    const authPut = await mockRequest(app, 'PUT', `/api/contributions/${authPost.body.id}`, {
      cookies: { autopath_user_token: userToken },
      body: { description: 'Updated by authenticated owner' }
    });
    assert.equal(authPut.status, 200);
    assert.equal(authPut.body.data.description, 'Updated by authenticated owner');

    // Authenticated owner PATCH via HttpOnly session cookie succeeds
    const authPatch = await mockRequest(app, 'PATCH', `/api/contributions/${authPost.body.id}`, {
      cookies: { autopath_user_token: userToken },
      body: { description: 'Patched by authenticated owner' }
    });
    assert.equal(authPatch.status, 200);
    assert.equal(authPatch.body.data.description, 'Patched by authenticated owner');

    // Admin approves signed-in contribution -> contributed_by_user_id propagates to published route
    const approveRes = await mockRequest(app, 'POST', `/api/admin/contributions/${authPost.body.id}/approve`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { notes: 'Verified' }
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.body.data.published_route.contributedByUserId, userId);

    // Restore default flag
    config.auth.requireAuthForContributions = false;
  });

  test('9. Unconfigured Google credentials return clean 503 error', async () => {
    const prevId = config.googleAuth.clientId;
    const prevSecret = config.googleAuth.clientSecret;
    config.googleAuth.clientId = '';
    config.googleAuth.clientSecret = '';

    const startRes = await mockRequest(app, 'GET', '/api/auth/google?mode=json');
    assert.equal(startRes.status, 503);

    const verifyRes = await mockRequest(app, 'POST', '/api/auth/google/verify', {
      body: { credential: 'anything' }
    });
    assert.equal(verifyRes.status, 503);

    config.googleAuth.clientId = prevId;
    config.googleAuth.clientSecret = prevSecret;
  });
});
