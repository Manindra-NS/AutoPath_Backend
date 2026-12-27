import * as authService from '../services/authService.js';
import { config } from '../config/environment.js';
import { getCookie } from '../middleware/authMiddleware.js';

const OAUTH_STATE_COOKIE = 'autopath_oauth_state';
const OAUTH_VERIFIER_COOKIE = 'autopath_oauth_verifier';

function getSessionCookieOptions() {
  return {
    httpOnly: true,
    secure: config.auth.cookieSecure,
    sameSite: config.auth.cookieSameSite,
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000 // 7 days
  };
}

function getTransientOAuthCookieOptions() {
  return {
    httpOnly: true,
    secure: config.auth.cookieSecure,
    sameSite: 'lax',
    path: '/api/auth/google',
    maxAge: 10 * 60 * 1000 // 10 minutes
  };
}

function clearOAuthTransientCookies(res) {
  const clearOpts = { path: '/api/auth/google' };
  res.clearCookie(OAUTH_STATE_COOKIE, clearOpts);
  res.clearCookie(OAUTH_VERIFIER_COOKIE, clearOpts);
}

/**
 * Controller: GET /auth/config & GET /api/auth/config
 * Public feature-flag configuration for frontend discovery.
 * Never exposes secrets.
 */
export async function getAuthConfig(req, res, next) {
  try {
    res.json({
      googleAuthEnabled: authService.isGoogleAuthConfigured(),
      requireAuthForContributions: Boolean(config.auth.requireAuthForContributions)
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: GET /api/auth/status
 * Reports auth feature flag status, whether Google OAuth is configured, and current session user.
 * Never rejects anonymous requests with 401 and never exposes secrets.
 */
export async function getAuthStatus(req, res, next) {
  try {
    res.json({
      success: true,
      data: {
        googleAuthEnabled: authService.isGoogleAuthConfigured(),
        googleConfigured: authService.isGoogleAuthConfigured(),
        googleOAuthCodeFlowConfigured: authService.isGoogleOAuthCodeFlowConfigured(),
        requireAuthForContributions: Boolean(config.auth.requireAuthForContributions),
        authenticated: Boolean(req.user),
        user: req.user ? authService.formatUser(req.user) : null
      }
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: GET /api/auth/google
 * Begins redirect-based Google OAuth 2.0 Authorization Code flow with PKCE & CSRF state.
 * Pass ?mode=json to receive { authUrl } instead of an HTTP 302 redirect.
 */
export async function beginGoogleAuth(req, res, next) {
  try {
    const returnTo = req.query.returnTo || req.query.redirect || null;
    const { authUrl, nonce, codeVerifier } = authService.buildGoogleAuthorizationUrl({ returnTo });

    const cookieOpts = getTransientOAuthCookieOptions();
    res.cookie(OAUTH_STATE_COOKIE, nonce, cookieOpts);
    res.cookie(OAUTH_VERIFIER_COOKIE, codeVerifier, cookieOpts);

    if (req.query.mode === 'json') {
      return res.json({
        success: true,
        data: { authUrl }
      });
    }

    return res.redirect(302, authUrl);
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: GET /api/auth/google/callback
 * Handles OAuth 2.0 callback from Google, verifies CSRF state, exchanges code server-side,
 * verifies Google ID token, persists user, sets HTTP-only session cookie, and redirects or returns JSON.
 */
export async function handleGoogleCallback(req, res, next) {
  try {
    const { code, state, error: oauthError, error_description: oauthErrorDesc } = req.query;
    const cookieNonce = getCookie(req.headers.cookie, OAUTH_STATE_COOKIE);
    const codeVerifier = getCookie(req.headers.cookie, OAUTH_VERIFIER_COOKIE);

    clearOAuthTransientCookies(res);

    if (oauthError) {
      const failureUrl = authService.validateRedirectUrl(config.googleAuth.frontendFailureUrl);
      if (failureUrl) {
        const redirectTarget = new URL(failureUrl);
        redirectTarget.searchParams.set('authError', oauthErrorDesc || oauthError);
        return res.redirect(302, redirectTarget.toString());
      }
      return res.status(401).json({
        success: false,
        error: oauthErrorDesc || `Google sign-in cancelled or failed: ${oauthError}`,
        message: oauthErrorDesc || `Google sign-in cancelled or failed: ${oauthError}`
      });
    }

    const statePayload = authService.verifyGoogleOAuthState(state, cookieNonce);
    const tokenData = await authService.exchangeAuthorizationCode(code, codeVerifier);
    const result = await authService.authenticateWithGoogleIdToken(tokenData.id_token);

    res.cookie(config.userJwt.cookieName, result.token, getSessionCookieOptions());

    const redirectTarget =
      statePayload.returnTo ||
      authService.validateRedirectUrl(config.googleAuth.frontendSuccessUrl);

    if (redirectTarget && req.query.mode !== 'json') {
      return res.redirect(302, redirectTarget);
    }

    return res.json({
      success: true,
      message: 'Google sign-in successful.',
      data: result
    });
  } catch (err) {
    clearOAuthTransientCookies(res);
    next(err);
  }
}

/**
 * Controller: POST /api/auth/google/verify (and POST /api/auth/google/callback)
 * Verifies a Google Identity Services ID token (credential) directly on the backend,
 * creates/updates the user in PostgreSQL, and issues an AutoPath session token & cookie.
 */
export async function verifyGoogleCredential(req, res, next) {
  try {
    const idToken = req.body?.credential || req.body?.idToken || req.body?.id_token;
    const result = await authService.authenticateWithGoogleIdToken(idToken);

    res.cookie(config.userJwt.cookieName, result.token, getSessionCookieOptions());

    res.json({
      success: true,
      message: 'Google sign-in successful.',
      data: result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: GET /api/auth/me
 * Returns the currently signed-in user record from PostgreSQL.
 */
export async function getCurrentUser(req, res, next) {
  try {
    const user = await authService.getUserById(req.user.id);
    res.json({
      success: true,
      data: { user }
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: POST /api/auth/logout
 * Clears the user session cookie.
 */
export async function signOut(req, res, next) {
  try {
    res.clearCookie(config.userJwt.cookieName, {
      httpOnly: true,
      secure: config.auth.cookieSecure,
      sameSite: config.auth.cookieSameSite,
      path: '/'
    });
    res.json({
      success: true,
      message: 'Signed out successfully.'
    });
  } catch (err) {
    next(err);
  }
}
