import { Router } from 'express';
import * as contributionController from '../controllers/contributionController.js';
import { validateContribution } from '../validators/contributionValidator.js';
import { contributionAuthMiddleware } from '../middleware/authMiddleware.js';
import { createRateLimiter } from '../middleware/rateLimiter.js';
import { config } from '../config/environment.js';

const router = Router();

// Rate limiter for public route submissions (prevents spam and abuse)
const contributionLimiter = createRateLimiter({
  windowMs: config.contribution.rateLimitWindowMs,
  max: config.contribution.rateLimitMax,
  message: 'Too many route contributions submitted from this IP address. Please try again after 15 minutes.'
});

// POST /api/contributions - Create submission (anonymous allowed when REQUIRE_AUTH_FOR_CONTRIBUTIONS=false)
router.post('/', contributionLimiter, contributionAuthMiddleware, validateContribution, contributionController.submitContribution);

// PUT /api/contributions/:id - Update pending submission (governed by REQUIRE_AUTH_FOR_CONTRIBUTIONS)
router.put('/:id', contributionLimiter, contributionAuthMiddleware, contributionController.updateOwnContribution);

// PATCH /api/contributions/:id - Partial update pending submission (governed by REQUIRE_AUTH_FOR_CONTRIBUTIONS)
router.patch('/:id', contributionLimiter, contributionAuthMiddleware, contributionController.updateOwnContribution);

export default router;

