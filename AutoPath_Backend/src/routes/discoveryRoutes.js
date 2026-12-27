import { Router } from 'express';
import * as discoveryController from '../controllers/discoveryController.js';
import { validateNearbyQuery } from '../validators/discoveryValidator.js';
import { createDiscoveryLimiter } from '../middleware/rateLimiter.js';
import { config } from '../config/environment.js';

const router = Router();

const discoveryLimiter = createDiscoveryLimiter({
  windowMs: config.discovery.rateLimitWindowMs,
  max: config.discovery.rateLimitMax
});

// GET /api/discovery/nearby?lat=<latitude>&lng=<longitude>&radius=100
router.get('/nearby', discoveryLimiter, validateNearbyQuery, discoveryController.getNearby);

export default router;
