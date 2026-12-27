import { ApiError } from './errorMiddleware.js';

/**
 * Creates an in-memory rate limiting middleware.
 * @param {Object} options
 * @param {number} options.windowMs - Window time in milliseconds (e.g. 15 * 60 * 1000)
 * @param {number} options.max - Maximum requests allowed per IP within the window
 * @param {string} options.message - Error message when rate limit is exceeded
 */
export function createRateLimiter(options = {}) {
  const windowMs = options.windowMs || 15 * 60 * 1000;
  const max = options.max || 15;
  const message = options.message || 'Too many submissions received from this IP address. Please try again later.';

  const ipStore = new Map();

  // Periodic cleanup of expired entries every 5 minutes
  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [ip, data] of ipStore.entries()) {
      if (now > data.resetTime) {
        ipStore.delete(ip);
      }
    }
  }, 5 * 60 * 1000);

  // Unref interval so it does not prevent Node process from gracefully exiting
  if (cleanupInterval.unref) {
    cleanupInterval.unref();
  }

  return function rateLimiter(req, res, next) {
    const clientIp = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();

    let entry = ipStore.get(clientIp);

    if (!entry || now > entry.resetTime) {
      entry = {
        count: 1,
        resetTime: now + windowMs
      };
      ipStore.set(clientIp, entry);
    } else {
      entry.count += 1;
    }

    const remaining = Math.max(0, max - entry.count);
    const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

    res.setHeader('X-RateLimit-Limit', max);
    res.setHeader('X-RateLimit-Remaining', remaining);
    res.setHeader('X-RateLimit-Reset', resetSeconds);

    if (entry.count > max) {
      res.setHeader('Retry-After', resetSeconds);
      return next(new ApiError(message, 429));
    }

    next();
  };
}

/**
 * Admin Login Rate Limiter:
 * Maximum 10 login attempts per IP per 15-minute window.
 */
export const adminLoginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many administrator login attempts from this IP address. Please try again after 15 minutes.'
});

/**
 * Google Sign-In / Auth Rate Limiter:
 * Maximum 20 auth requests per IP per 15-minute window (configurable via env).
 */
export function createAuthLimiter(options = {}) {
  return createRateLimiter({
    windowMs: options.windowMs || 15 * 60 * 1000,
    max: options.max || 20,
    message: 'Too many authentication requests from this IP address. Please try again later.'
  });
}

/**
 * Nearby Discovery Rate Limiter:
 * Sensible public lookup limit (default 60 requests per IP per minute).
 */
export function createDiscoveryLimiter(options = {}) {
  return createRateLimiter({
    windowMs: options.windowMs || 60 * 1000,
    max: options.max || 60,
    message: 'Too many nearby discovery requests from this IP address. Please try again shortly.'
  });
}

