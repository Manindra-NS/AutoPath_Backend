import jwt from 'jsonwebtoken';
import { config } from '../config/environment.js';
import { ApiError } from './errorMiddleware.js';

/**
 * Extracts a cookie value by name from the raw Cookie header.
 */
function getCookie(header, name) {
  if (!header) return null;
  const match = header.match(new RegExp(`(^|;\\s*)(${name})=([^;]*)`));
  return match ? decodeURIComponent(match[3]) : null;
}

/**
 * Authentication Middleware for Admin Endpoints.
 * Verifies JWT from:
 * 1. Authorization: Bearer <token>
 * 2. HTTP-only cookie 'autopath_admin_token'
 */
export function requireAdminAuth(req, res, next) {
  try {
    let token = null;

    // 1. Check Authorization header
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    }

    // 2. Fallback to cookie
    if (!token && req.cookies && req.cookies.autopath_admin_token) {
      token = req.cookies.autopath_admin_token;
    } else if (!token && req.headers.cookie) {
      token = getCookie(req.headers.cookie, 'autopath_admin_token');
    }

    if (!token) {
      throw new ApiError('Authorization token required. Please include a valid Bearer token or sign in.', 401);
    }

    const decoded = jwt.verify(token, config.jwt.secret);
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
