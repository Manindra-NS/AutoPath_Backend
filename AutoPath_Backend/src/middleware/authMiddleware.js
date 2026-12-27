import jwt from 'jsonwebtoken';
import { config } from '../config/environment.js';
import { query } from '../config/database.js';
import { ApiError } from './errorMiddleware.js';

/**
 * Extracts a cookie value by name from the raw Cookie header.
 */
export function getCookie(header, name) {
  if (!header) return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = header.match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

/**
 * Extracts a bearer or cookie token for the given cookie name.
 */
function extractToken(req, cookieName) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) {
      return { token, source: 'header' };
    }
  }

  if (req.cookies && req.cookies[cookieName]) {
    return { token: req.cookies[cookieName], source: 'cookie' };
  }

  if (req.headers.cookie) {
    const cookieToken = getCookie(req.headers.cookie, cookieName);
    if (cookieToken) {
      return { token: cookieToken, source: 'cookie' };
    }
  }

  return { token: null, source: null };
}

/**
 * Verifies a user session token and fetches the active user record from PostgreSQL.
 */
async function resolveAuthenticatedUser(token) {
  const decoded = jwt.verify(token, config.userJwt.secret);
  if (!decoded || decoded.tokenType !== 'user' || !decoded.id) {
    throw new ApiError('Invalid user authentication token.', 401);
  }

  const res = await query(
    `SELECT id, google_id, email, display_name, profile_image_url, role, is_active, last_login_at, created_at, updated_at
     FROM users
     WHERE id = $1 AND is_active = TRUE`,
    [decoded.id]
  );

  if (res.rows.length === 0) {
    throw new ApiError('User account not found or inactive. Please sign in again.', 401);
  }

  return res.rows[0];
}

/**
 * Authentication Middleware for Admin Endpoints.
 * Verifies JWT from:
 * 1. Authorization: Bearer <token>
 * 2. HTTP-only cookie 'autopath_admin_token'
 * Rejects user-scoped Google OAuth tokens to prevent privilege escalation.
 */
export function requireAdminAuth(req, res, next) {
  try {
    const { token } = extractToken(req, 'autopath_admin_token');

    if (!token) {
      throw new ApiError('Authorization token required. Please include a valid Bearer token or sign in.', 401);
    }

    const decoded = jwt.verify(token, config.jwt.secret);
    if (decoded && decoded.tokenType === 'user') {
      throw new ApiError('Administrator token required. User session tokens cannot access admin endpoints.', 403);
    }

    req.admin = decoded;
    next();
  } catch (err) {
    if (err instanceof ApiError) {
      return next(err);
    }
    next(new ApiError('Invalid or expired authentication token.', 401));
  }
}

/**
 * Role-Based Authorization: Superadmin only
 */
export function requireSuperAdmin(req, res, next) {
  if (!req.admin || req.admin.role !== 'superadmin') {
    return next(new ApiError('Access denied. Administrator privileges required.', 403));
  }
  next();
}

/**
 * Strictly requires a valid signed-in user (Google OAuth session).
 */
export async function requireUserAuth(req, res, next) {
  try {
    const { token } = extractToken(req, config.userJwt.cookieName);
    if (!token) {
      throw new ApiError('Authentication required. Please sign in with Google.', 401);
    }

    const user = await resolveAuthenticatedUser(token);
    req.user = user;
    next();
  } catch (err) {
    if (err instanceof ApiError) {
      return next(err);
    }
    if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
      return next(new ApiError('Invalid or expired user session token. Please sign in with Google again.', 401));
    }
    next(err);
  }
}

export const AUTH_REQUIRED_FOR_CONTRIBUTIONS_CODE = 'AUTH_REQUIRED_FOR_CONTRIBUTIONS';
export const AUTH_REQUIRED_FOR_CONTRIBUTIONS_MESSAGE = 'Please sign in with Google before contributing.';

/**
 * Strictly optional user authentication middleware.
 * Reads and verifies the HttpOnly user session cookie (or Bearer token) when present.
 * Never rejects anonymous or expired sessions with HTTP 401.
 */
export async function optionalUserAuth(req, res, next) {
  const { token } = extractToken(req, config.userJwt.cookieName);
  if (!token) {
    req.user = null;
    return next();
  }

  try {
    req.user = await resolveAuthenticatedUser(token);
    return next();
  } catch (err) {
    if (err instanceof ApiError || err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
      req.user = null;
      return next();
    }
    return next(err);
  }
}

/**
 * Feature-flag-controlled authentication middleware for contribution endpoints.
 * Reads config.auth.requireAuthForContributions (parsed from
 * process.env.REQUIRE_AUTH_FOR_CONTRIBUTIONS === 'true') on each request:
 * - When false: allows anonymous requests AND attaches req.user if validly signed in.
 * - When true: rejects anonymous or invalid/expired sessions with HTTP 401 and
 *   code AUTH_REQUIRED_FOR_CONTRIBUTIONS.
 */
export async function contributionAuthMiddleware(req, res, next) {
  const requireAuth = Boolean(config.auth.requireAuthForContributions);
  const { token } = extractToken(req, config.userJwt.cookieName);

  if (!token) {
    if (requireAuth) {
      return next(
        new ApiError(
          AUTH_REQUIRED_FOR_CONTRIBUTIONS_MESSAGE,
          401,
          null,
          AUTH_REQUIRED_FOR_CONTRIBUTIONS_CODE
        )
      );
    }
    req.user = null;
    return next();
  }

  try {
    const user = await resolveAuthenticatedUser(token);
    req.user = user;
    return next();
  } catch (err) {
    if (requireAuth) {
      if (err instanceof ApiError || err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
        return next(
          new ApiError(
            AUTH_REQUIRED_FOR_CONTRIBUTIONS_MESSAGE,
            401,
            null,
            AUTH_REQUIRED_FOR_CONTRIBUTIONS_CODE
          )
        );
      }
      return next(err);
    }
    // When enforcement is disabled, allow request anonymously if an old/invalid token is present
    // (Database connectivity or unexpected server errors should still surface.)
    if (err instanceof ApiError || err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
      req.user = null;
      return next();
    }
    return next(err);
  }
}
