import { Router } from 'express';
import * as adminController from '../controllers/adminController.js';
import * as contributionController from '../controllers/contributionController.js';
import { requireAdminAuth, requireSuperAdmin } from '../middleware/authMiddleware.js';
import { adminLoginLimiter } from '../middleware/rateLimiter.js';
import { validateLogin, validateRegister } from '../validators/adminValidator.js';
import { validateCreateRoute, validatePointsPayload } from '../validators/routeValidator.js';
import { validateStopPayload } from '../validators/stopValidator.js';

const router = Router();

// ============================================================================
// 1. PUBLIC AUTHENTICATION ROUTES (Rate Limited)
// ============================================================================
router.post('/auth/login', adminLoginLimiter, validateLogin, adminController.login);

// ============================================================================
// 2. PROTECTED ADMINISTRATIVE ROUTES (Require Admin JWT or Cookie)
// ============================================================================
router.use(requireAdminAuth);

// Current admin identity & logout
router.get('/auth/me', adminController.getMe);
router.post('/auth/logout', adminController.logout);

// Admin account creation (Restricted to Superadmin)
router.post('/auth/register', requireSuperAdmin, validateRegister, adminController.register);

// ============================================================================
// 3. DASHBOARD STATS & RECENT ACTIVITY
// ============================================================================
router.get('/dashboard/stats', adminController.getDashboardStats);
router.get('/dashboard/recent-activity', adminController.getRecentActivity);

// ============================================================================
// 4. ROUTE MANAGEMENT
// ============================================================================
router.get('/routes', adminController.getAllRoutes);
router.get('/routes/:id', adminController.getRouteById);
router.post('/routes', validateCreateRoute, adminController.createRoute);
router.put('/routes/:id', adminController.updateRoute);
router.patch('/routes/:id/fare', adminController.updateRouteFare);
router.patch('/routes/:id/status', adminController.updateRouteStatus);
router.patch('/routes/:id/activate', adminController.activateRoute);
router.delete('/routes/:id', adminController.deleteRoute);

// ============================================================================
// 5. INTERMEDIATE COORDINATES (ROUTE_POINTS) MANAGEMENT
// ============================================================================
router.get('/routes/:id/points', adminController.getRoutePoints);
router.post('/routes/:id/points', validatePointsPayload, adminController.addPoints);
router.put('/routes/:id/points', validatePointsPayload, adminController.updatePoints);
router.put('/routes/:id/points/:pointId', adminController.updatePoint);
router.delete('/routes/:id/points/:pointId', adminController.deletePoint);
router.patch('/routes/:id/points/reorder', adminController.reorderPoints);

// ============================================================================
// 6. INTERMEDIATE PASSENGER STOPS (ROUTE_STOPS) MANAGEMENT
// ============================================================================
router.get('/routes/:id/stops', adminController.getRouteStops);
router.post('/routes/:id/stops', adminController.addRouteStop);
router.put('/routes/:id/stops/:stopId', adminController.updateRouteStop);
router.delete('/routes/:id/stops/:stopId', adminController.deleteRouteStop);
router.patch('/routes/:id/stops/reorder', adminController.reorderRouteStops);

// ============================================================================
// 7. STOPPAGE (STOPS) MANAGEMENT
// ============================================================================
router.get('/stops', adminController.getAllStops);
router.get('/stops/:id', adminController.getStopById);
router.get('/stops/:id/routes', adminController.getRoutesForStop);
router.post('/stops', validateStopPayload, adminController.createStop);
router.put('/stops/:id', adminController.updateStop);
router.delete('/stops/:id', adminController.deleteStop);

// ============================================================================
// 8. COMMUNITY ROUTE CONTRIBUTION MANAGEMENT
// ============================================================================
router.get('/contributions', contributionController.getContributions);
router.get('/contributions/:id', contributionController.getContributionById);
router.put('/contributions/:id', contributionController.updateContribution);
router.post('/contributions/:id/approve', contributionController.approveContribution);
router.post('/contributions/:id/reject', contributionController.rejectContribution);

// ============================================================================
// 9. AUDIT ACTIVITY LOGS
// ============================================================================
router.get('/activity-logs', adminController.getActivityLogs);

export default router;
