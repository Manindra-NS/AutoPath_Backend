import { Router } from 'express';
import * as authController from '../controllers/authController.js';
import { requireUserAuth, optionalUserAuth } from '../middleware/authMiddleware.js';
import { createAuthLimiter } from '../middleware/rateLimiter.js';
import { config } from '../config/environment.js';

const router = Router();

const authLimiter = createAuthLimiter({
  windowMs: config.auth.rateLimitWindowMs,
  max: config.auth.rateLimitMax
});

// Public auth configuration & session status (never returns 401 when anonymous)
router.get('/config', authController.getAuthConfig);
router.get('/status', optionalUserAuth, authController.getAuthStatus);

// Redirect-based OAuth 2.0 Authorization Code flow
router.get('/google', authLimiter, authController.beginGoogleAuth);
router.get('/google/callback', authLimiter, authController.handleGoogleCallback);

// Google Identity Services ID token verification flow
router.post('/google/verify', authLimiter, authController.verifyGoogleCredential);
router.post('/google/callback', authLimiter, authController.verifyGoogleCredential);

// Current authenticated user & sign-out
router.get('/me', requireUserAuth, authController.getCurrentUser);
router.post('/logout', authController.signOut);

export default router;
