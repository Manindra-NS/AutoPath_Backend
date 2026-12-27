import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { query } from '../config/database.js';
import { config } from '../config/environment.js';
import { ApiError } from '../middleware/errorMiddleware.js';

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const CLOCK_SKEW_SECONDS = 60;

// Cached Google public JWKS keys (public certificates only; never user data)
let jwksCache = {
  keys: [],
  expiresAt: 0
};

/**
 * Formats a database user row into a safe API response object.
 */
export function formatUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    googleId: row.google_id,
    email: row.email,
    displayName: row.display_name,
    profileImageUrl: row.profile_image_url || null,
    role: row.role || 'user',
    isActive: Boolean(row.is_active),
    lastLoginAt: row.last_login_at || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null
  };
}

/**
 * Returns whether Google Identity (ID token verification) is configured.
 */
export function isGoogleAuthConfigured() {
  return Boolean(config.googleAuth.clientId);
}

/**
 * Returns whether full redirect-based OAuth 2.0 Authorization Code flow is configured.
 */
export function isGoogleOAuthCodeFlowConfigured() {
  return Boolean(
    config.googleAuth.clientId &&
    config.googleAuth.clientSecret &&
    config.googleAuth.callbackUrl
  );
}

/**
 * Builds the strict allowlist of permitted post-login frontend redirect origins/URLs.
 */
function getAllowedRedirectEntries() {
  return [
    ...config.corsOrigins,
    ...config.googleAuth.allowedOrigins,
    ...config.googleAuth.allowedRedirectUrls,
    config.googleAuth.frontendSuccessUrl,
    config.googleAuth.frontendFailureUrl
  ].filter(Boolean);
}

/**
 * Validates that a redirect URL belongs to an explicitly allowed frontend origin/URL
 * to prevent open redirect attacks. Returns the safe URL or null if disallowed.
 */
export function validateRedirectUrl(targetUrl) {
  if (!targetUrl || typeof targetUrl !== 'string') return null;

  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrl);
  } catch {
    return null;
  }

  if (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') {
    return null;
  }

  const allowedEntries = getAllowedRedirectEntries();
  for (const entry of allowedEntries) {
    if (entry === '*') continue;
    try {
      const parsedAllowed = new URL(entry);
      if (parsedTarget.origin === parsedAllowed.origin) {
        return parsedTarget.toString();
      }
    } catch {
      // Ignore malformed env entries
    }
  }

  // In local development, permit localhost / 127.0.0.1 redirect URLs
  if (
    config.nodeEnv !== 'production' &&
    /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(parsedTarget.origin)
  ) {
    return parsedTarget.toString();
  }

  return null;
}

/**
 * Sanitizes an optional profile image URL to allow only http/https schemes.
 */
function sanitizeProfileImageUrl(url) {
  if (!url || typeof url !== 'string') return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Generates a URL-safe base64url PKCE code challenge from a code verifier.
 */
function createCodeChallenge(verifier) {
  return crypto
    .createHash('sha256')
    .update(verifier)
    .digest('base64url');
}

/**
 * Signs a short-lived CSRF state JWT for the OAuth 2.0 Authorization Code flow.
 */
export function createGoogleOAuthState(returnTo = null) {
  const safeReturnTo = returnTo ? validateRedirectUrl(returnTo) : null;
  if (returnTo && !safeReturnTo) {
    throw new ApiError('The requested returnTo URL is not in the allowed frontend origins.', 400);
  }

  const nonce = crypto.randomBytes(24).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = createCodeChallenge(codeVerifier);

  const stateToken = jwt.sign(
    {
      purpose: 'google_oauth_state',
      nonce,
      returnTo: safeReturnTo
    },
    config.googleAuth.stateSecret,
    { expiresIn: '10m' }
  );

  return { stateToken, nonce, codeVerifier, codeChallenge, safeReturnTo };
}

/**
 * Verifies the OAuth 2.0 CSRF state token and binds it to the HTTP-only state cookie.
 */
export function verifyGoogleOAuthState(stateToken, cookieNonce) {
  if (!stateToken || typeof stateToken !== 'string') {
    throw new ApiError('Missing OAuth state parameter.', 400);
  }

  let payload;
  try {
    payload = jwt.verify(stateToken, config.googleAuth.stateSecret);
  } catch {
    throw new ApiError('Invalid or expired OAuth state parameter. Please restart Google sign-in.', 401);
  }

  if (!payload || payload.purpose !== 'google_oauth_state' || !payload.nonce) {
    throw new ApiError('Malformed OAuth state payload.', 401);
  }

  if (!cookieNonce || typeof cookieNonce !== 'string') {
    throw new ApiError('Missing OAuth state cookie. Ensure cookies are enabled and restart Google sign-in.', 401);
  }

  const a = Buffer.from(payload.nonce);
  const b = Buffer.from(cookieNonce);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new ApiError('OAuth CSRF state verification failed.', 401);
  }

  return payload;
}

/**
 * Builds the Google OAuth 2.0 Authorization URL using PKCE S256 and CSRF state.
 */
export function buildGoogleAuthorizationUrl({ returnTo = null } = {}) {
  if (!isGoogleOAuthCodeFlowConfigured()) {
    throw new ApiError(
      'Google OAuth sign-in is not yet configured on this server. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_CALLBACK_URL in backend .env.',
      503
    );
  }

  const { stateToken, nonce, codeVerifier, codeChallenge } = createGoogleOAuthState(returnTo);

  const params = new URLSearchParams({
    client_id: config.googleAuth.clientId,
    redirect_uri: config.googleAuth.callbackUrl,
    response_type: 'code',
    scope: config.googleAuth.scopes.join(' '),
    state: stateToken,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    access_type: 'online',
    prompt: 'select_account'
  });

  return {
    authUrl: `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`,
    nonce,
    codeVerifier
  };
}

/**
 * Exchanges an OAuth 2.0 authorization code with Google's token endpoint.
 */
export async function exchangeAuthorizationCode(code, codeVerifier) {
  if (!isGoogleOAuthCodeFlowConfigured()) {
    throw new ApiError(
      'Google OAuth sign-in is not yet configured on this server. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_CALLBACK_URL in backend .env.',
      503
    );
  }

  if (!code || typeof code !== 'string') {
    throw new ApiError('Missing Google authorization code.', 400);
  }

  const bodyParams = new URLSearchParams({
    code: code.trim(),
    client_id: config.googleAuth.clientId,
    client_secret: config.googleAuth.clientSecret,
    redirect_uri: config.googleAuth.callbackUrl,
    grant_type: 'authorization_code'
  });

  if (codeVerifier) {
    bodyParams.set('code_verifier', codeVerifier);
  }

  let response;
  try {
    response = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: bodyParams.toString()
    });
  } catch (err) {
    throw new ApiError(`Failed to reach Google token endpoint: ${err.message || err}`, 502);
  }

  let tokenData;
  try {
    tokenData = await response.json();
  } catch {
    throw new ApiError('Received invalid JSON response from Google token endpoint.', 502);
  }

  if (!response.ok || !tokenData.id_token) {
    const desc = tokenData.error_description || tokenData.error || 'Token exchange failed.';
    throw new ApiError(`Google OAuth token exchange failed: ${desc}`, 401);
  }

  return tokenData;
}

/**
 * Fetches Google's public JWKS keys with Cache-Control aware caching.
 */
async function fetchGoogleJwks(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && jwksCache.keys.length > 0 && now < jwksCache.expiresAt) {
    return jwksCache.keys;
  }

  let response;
  try {
    response = await fetch(GOOGLE_JWKS_URL, { method: 'GET' });
  } catch (err) {
    throw new ApiError(`Failed to fetch Google signing certificates: ${err.message || err}`, 502);
  }

  if (!response.ok) {
    throw new ApiError(`Google signing certificates endpoint returned HTTP ${response.status}.`, 502);
  }

  const data = await response.json();
  if (!data || !Array.isArray(data.keys) || data.keys.length === 0) {
    throw new ApiError('Google signing certificates response did not contain valid keys.', 502);
  }

  let maxAgeSec = 3600;
  const cacheControl = response.headers.get('cache-control') || '';
  const match = cacheControl.match(/max-age=(\d+)/i);
  if (match) {
    maxAgeSec = Math.max(60, parseInt(match[1], 10));
  }

  jwksCache = {
    keys: data.keys,
    expiresAt: now + maxAgeSec * 1000
  };

  return jwksCache.keys;
}

/**
 * Clears the cached Google JWKS keys (useful for tests or key rotation).
 */
export function clearGoogleJwksCache() {
  jwksCache = { keys: [], expiresAt: 0 };
}

/**
 * Cryptographically verifies a Google-issued OIDC ID token (JWT RS256).
 * Strictly validates signature, issuer, audience, expiration, subject, and verified email.
 */
export async function verifyGoogleIdToken(idToken) {
  if (!isGoogleAuthConfigured()) {
    throw new ApiError(
      'Google authentication is not yet configured on this server. Set GOOGLE_CLIENT_ID in backend .env.',
      503
    );
  }

  if (!idToken || typeof idToken !== 'string') {
    throw new ApiError('Google ID token (credential) is required.', 400);
  }

  const parts = idToken.trim().split('.');
  if (parts.length !== 3) {
    throw new ApiError('Malformed Google ID token.', 401);
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    throw new ApiError('Unable to decode Google ID token.', 401);
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new ApiError('Unsupported or malformed Google ID token header.', 401);
  }

  let keys = await fetchGoogleJwks(false);
  let jwk = keys.find(k => k.kid === header.kid);
  if (!jwk) {
    // Refresh once in case Google rotated signing keys
    keys = await fetchGoogleJwks(true);
    jwk = keys.find(k => k.kid === header.kid);
  }

  if (!jwk) {
    throw new ApiError('Google ID token signing key could not be verified.', 401);
  }

  let signatureValid = false;
  try {
    const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
    const signature = Buffer.from(signatureB64, 'base64url');
    signatureValid = crypto.verify('RSA-SHA256', signingInput, publicKey, signature);
  } catch {
    signatureValid = false;
  }

  if (!signatureValid) {
    throw new ApiError('Google ID token cryptographic signature verification failed.', 401);
  }

  // Validate issuer
  if (!payload.iss || !GOOGLE_ISSUERS.has(payload.iss)) {
    throw new ApiError('Invalid Google ID token issuer.', 401);
  }

  // Validate audience against configured backend GOOGLE_CLIENT_ID
  if (payload.aud !== config.googleAuth.clientId) {
    throw new ApiError('Google ID token audience does not match this application.', 401);
  }

  // Validate time claims
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_SECONDS < nowSec) {
    throw new ApiError('Google ID token has expired. Please sign in again.', 401);
  }

  if (typeof payload.iat === 'number' && payload.iat - CLOCK_SKEW_SECONDS > nowSec) {
    throw new ApiError('Google ID token issued-at timestamp is invalid.', 401);
  }

  // Validate required identity claims
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new ApiError('Google ID token is missing a valid subject identifier.', 401);
  }

  if (!payload.email || typeof payload.email !== 'string') {
    throw new ApiError('Google ID token is missing an email address.', 401);
  }

  if (payload.email_verified !== true && payload.email_verified !== 'true') {
    throw new ApiError('Your Google email address must be verified to sign in.', 401);
  }

  return {
    googleId: payload.sub.trim(),
    email: payload.email.trim().toLowerCase(),
    displayName: (typeof payload.name === 'string' && payload.name.trim())
      ? payload.name.trim()
      : payload.email.split('@')[0],
    profileImageUrl: sanitizeProfileImageUrl(payload.picture)
  };
}

/**
 * Creates or updates a Google-authenticated user in the persistent PostgreSQL users table.
 * Preserves existing role (never lets login overwrite 'admin' or escalate privileges).
 */
export async function upsertGoogleUser(googleProfile) {
  const { googleId, email, displayName, profileImageUrl } = googleProfile;

  // Check by Google subject ID first (uses unique index cleanly on PostgreSQL & pg-mem)
  let existingRes = await query(
    'SELECT * FROM users WHERE google_id = $1 LIMIT 1',
    [googleId]
  );
  if (existingRes.rows.length === 0) {
    existingRes = await query(
      'SELECT * FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1',
      [email]
    );
  }

  if (existingRes.rows.length > 0) {
    const existing = existingRes.rows[0];
    if (!existing.is_active) {
      throw new ApiError('This user account has been deactivated.', 403);
    }

    // Prevent silent hijack if email already linked to a different Google subject ID
    if (existing.google_id && existing.google_id !== googleId) {
      throw new ApiError('This email is already associated with a different Google account.', 409);
    }

    const updatedRes = await query(
      `UPDATE users SET
         email = $1,
         display_name = $2,
         profile_image_url = $3,
         last_login_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
       WHERE id = $4
       RETURNING *`,
      [email, displayName, profileImageUrl, existing.id]
    );

    return updatedRes.rows[0];
  }

  const insertRes = await query(
    `INSERT INTO users (
       google_id, email, display_name, profile_image_url, role, is_active, last_login_at
     ) VALUES ($1, $2, $3, $4, 'user', TRUE, CURRENT_TIMESTAMP)
     RETURNING *`,
    [googleId, email, displayName, profileImageUrl]
  );

  return insertRes.rows[0];
}

/**
 * Issues a signed AutoPath user session JWT (strictly scoped with tokenType: 'user').
 */
export function issueUserSessionToken(user) {
  return jwt.sign(
    {
      tokenType: 'user',
      id: user.id,
      email: user.email,
      role: user.role || 'user'
    },
    config.userJwt.secret,
    { expiresIn: config.userJwt.expiresIn }
  );
}

/**
 * Completes Google ID token sign-in: verifies token, persists user, issues session token.
 */
export async function authenticateWithGoogleIdToken(idToken) {
  const verifiedProfile = await verifyGoogleIdToken(idToken);
  const userRow = await upsertGoogleUser(verifiedProfile);
  const token = issueUserSessionToken(userRow);

  return {
    user: formatUser(userRow),
    token
  };
}

/**
 * Fetches an active user by internal ID from the database.
 */
export async function getUserById(userId) {
  const res = await query(
    `SELECT id, google_id, email, display_name, profile_image_url, role, is_active, last_login_at, created_at, updated_at
     FROM users
     WHERE id = $1 AND is_active = TRUE`,
    [userId]
  );

  if (res.rows.length === 0) {
    throw new ApiError('User not found.', 404);
  }

  return formatUser(res.rows[0]);
}
