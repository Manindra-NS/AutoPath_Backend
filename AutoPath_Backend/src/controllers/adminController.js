import * as adminService from '../services/adminService.js';
import * as dashboardService from '../services/dashboardService.js';
import * as auditService from '../services/auditService.js';

// ============================================================================
// 1. AUTHENTICATION CONTROLLERS
// ============================================================================

/**
 * Controller: POST /api/admin/auth/login
 */
export async function login(req, res, next) {
  try {
    const { identifier, password } = req.validatedAuth;
    const result = await adminService.adminLogin(identifier, password, req);

    // Set secure HTTP-only cookie
    const isProduction = process.env.NODE_ENV === 'production';
    res.cookie('autopath_admin_token', result.token, {
      httpOnly: true,
      secure: isProduction,
      sameSite: isProduction ? 'strict' : 'lax',
      maxAge: 24 * 60 * 60 * 1000 // 24 hours
    });

    res.json({
      success: true,
      message: 'Login successful.',
      data: result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: POST /api/admin/auth/logout
 */
export async function logout(req, res, next) {
  try {
    res.clearCookie('autopath_admin_token');
    const result = await adminService.adminLogout(req.admin, req);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: GET /api/admin/auth/me
 */
export async function getMe(req, res, next) {
  try {
    const profile = await adminService.getAdminProfile(req.admin.id);
    res.json({
      success: true,
      data: {
        admin: profile
      }
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: POST /api/admin/auth/register (Superadmin or CLI only)
 */
export async function register(req, res, next) {
  try {
    const { username, email, password, role } = req.validatedAdmin;
    const result = await adminService.adminRegister(username, email, password, role, req.admin, req);
    res.status(201).json({
      success: true,
      message: 'Administrator registered successfully.',
      data: result
    });
  } catch (err) {
    next(err);
  }
}

// ============================================================================
// 2. DASHBOARD CONTROLLERS
// ============================================================================

/**
 * Controller: GET /api/admin/dashboard/stats
 */
export async function getDashboardStats(req, res, next) {
  try {
    const stats = await dashboardService.getDashboardStats();
    res.json({
      success: true,
      data: stats
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: GET /api/admin/dashboard/recent-activity
 */
export async function getRecentActivity(req, res, next) {
  try {
    const limit = parseInt(req.query.limit, 10) || 20;
    const activity = await dashboardService.getRecentActivity(limit);
    res.json({
      success: true,
      data: activity.logs,
      pagination: activity.pagination
    });
  } catch (err) {
    next(err);
  }
}

// ============================================================================
// 3. ROUTE MANAGEMENT CONTROLLERS
// ============================================================================

/**
 * Controller: GET /api/admin/routes
 */
export async function getAllRoutes(req, res, next) {
  try {
    const result = await adminService.getAllRoutes(req.query);
    res.json({
      success: true,
      count: result.routes.length,
      total: result.pagination.total,
      data: result.routes,
      pagination: result.pagination
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: GET /api/admin/routes/:id
 */
export async function getRouteById(req, res, next) {
  try {
    const route = await adminService.getRouteWithFullDetails(req.params.id);
    res.json({
      success: true,
      data: route
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: POST /api/admin/routes
 */
export async function createRoute(req, res, next) {
  try {
    const newRoute = await adminService.createRoute(req.validatedData, req.admin, req);
    res.status(201).json({
      success: true,
      message: 'Route and intermediate coordinates created successfully.',
      data: newRoute
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: PUT /api/admin/routes/:id
 */
export async function updateRoute(req, res, next) {
  try {
    const updated = await adminService.updateRoute(req.params.id, req.body, req.admin, req);
    res.json({
      success: true,
      message: `Route '${req.params.id}' updated successfully.`,
      data: updated
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: PATCH /api/admin/routes/:id/fare
 */
export async function updateRouteFare(req, res, next) {
  try {
    const updated = await adminService.updateRouteFareAndDistance(req.params.id, req.body, req.admin, req);
    res.json({
      success: true,
      message: `Fare and distance for route '${req.params.id}' updated successfully.`,
      data: updated
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: PATCH /api/admin/routes/:id/status
 */
export async function updateRouteStatus(req, res, next) {
  try {
    const isActive = req.body.is_active !== undefined ? Boolean(req.body.is_active) : (req.body.status === 'active' || req.body.active === true);
    const result = await adminService.updateRouteStatus(req.params.id, isActive, req.admin, req);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: DELETE /api/admin/routes/:id
 */
export async function deleteRoute(req, res, next) {
  try {
    const permanent = req.query.permanent === 'true' || req.body?.permanent === true;
    const result = await adminService.deleteRoute(req.params.id, permanent, req.admin, req);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: PATCH /api/admin/routes/:id/activate
 */
export async function activateRoute(req, res, next) {
  try {
    const result = await adminService.activateRoute(req.params.id, req.admin, req);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

// ============================================================================
// 4. INTERMEDIATE POINTS (ROUTE_POINTS) CONTROLLERS
// ============================================================================

/**
 * Controller: GET /api/admin/routes/:id/points
 */
export async function getRoutePoints(req, res, next) {
  try {
    const points = await adminService.getRoutePoints(req.params.id);
    res.json({
      success: true,
      count: points.length,
      data: points
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: POST /api/admin/routes/:id/points
 */
export async function addPoints(req, res, next) {
  try {
    const result = await adminService.addRoutePoints(req.params.id, req.validatedPoints, req.admin, req);
    res.status(201).json({
      success: true,
      message: `${result.length} intermediate point(s) added successfully.`,
      data: result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: PUT /api/admin/routes/:id/points
 */
export async function updatePoints(req, res, next) {
  try {
    const result = await adminService.updateRoutePoints(req.params.id, req.validatedPoints, req.admin, req);
    res.json({
      success: true,
      message: `Route intermediate points replaced and reordered successfully (${result.length} points).`,
      data: result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: PUT /api/admin/routes/:id/points/:pointId
 */
export async function updatePoint(req, res, next) {
  try {
    const result = await adminService.updateRoutePoint(req.params.id, req.params.pointId, req.body, req.admin, req);
    res.json({
      success: true,
      message: `Point '${req.params.pointId}' updated successfully.`,
      data: result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: DELETE /api/admin/routes/:id/points/:pointId
 */
export async function deletePoint(req, res, next) {
  try {
    const result = await adminService.deleteRoutePoint(req.params.id, req.params.pointId, req.admin, req);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: PATCH /api/admin/routes/:id/points/reorder
 */
export async function reorderPoints(req, res, next) {
  try {
    const points = req.body.points || req.body;
    if (!Array.isArray(points)) {
      return res.status(400).json({ success: false, message: 'Request body must contain an array of ordered points or point IDs.' });
    }
    const result = await adminService.reorderRoutePoints(req.params.id, points, req.admin, req);
    res.json({
      success: true,
      message: 'Points reordered successfully.',
      data: result
    });
  } catch (err) {
    next(err);
  }
}

// ============================================================================
// 5. INTERMEDIATE PASSENGER STOPS (ROUTE_STOPS) CONTROLLERS
// ============================================================================

/**
 * Controller: GET /api/admin/routes/:id/stops
 */
export async function getRouteStops(req, res, next) {
  try {
    const stops = await adminService.getRoutePassengerStops(req.params.id);
    res.json({
      success: true,
      count: stops.length,
      data: stops
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: POST /api/admin/routes/:id/stops
 */
export async function addRouteStop(req, res, next) {
  try {
    const result = await adminService.addRoutePassengerStop(req.params.id, req.body, req.admin, req);
    res.status(201).json({
      success: true,
      message: 'Intermediate passenger stop added successfully.',
      data: result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: PUT /api/admin/routes/:id/stops/:stopId
 */
export async function updateRouteStop(req, res, next) {
  try {
    const result = await adminService.updateRoutePassengerStop(req.params.id, req.params.stopId, req.body, req.admin, req);
    res.json({
      success: true,
      message: 'Intermediate passenger stop updated successfully.',
      data: result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: DELETE /api/admin/routes/:id/stops/:stopId
 */
export async function deleteRouteStop(req, res, next) {
  try {
    const result = await adminService.deleteRoutePassengerStop(req.params.id, req.params.stopId, req.admin, req);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: PATCH /api/admin/routes/:id/stops/reorder
 */
export async function reorderRouteStops(req, res, next) {
  try {
    const stops = req.body.stops || req.body;
    if (!Array.isArray(stops)) {
      return res.status(400).json({ success: false, message: 'Request body must contain an array of ordered stops or stop IDs.' });
    }
    const result = await adminService.reorderRoutePassengerStops(req.params.id, stops, req.admin, req);
    res.json({
      success: true,
      message: 'Route stops reordered successfully.',
      data: result
    });
  } catch (err) {
    next(err);
  }
}

// ============================================================================
// 6. STOPPAGE (STOPS) CONTROLLERS
// ============================================================================

/**
 * Controller: GET /api/admin/stops
 */
export async function getAllStops(req, res, next) {
  try {
    const result = await adminService.getAllStops(req.query);
    res.json({
      success: true,
      count: result.stops.length,
      total: result.pagination.total,
      data: result.stops,
      pagination: result.pagination
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: GET /api/admin/stops/:id
 */
export async function getStopById(req, res, next) {
  try {
    const result = await adminService.getStopWithDetails(req.params.id);
    res.json({
      success: true,
      data: result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: POST /api/admin/stops
 */
export async function createStop(req, res, next) {
  try {
    const newStop = await adminService.createStop(req.validatedStop, req.admin, req);
    res.status(201).json({
      success: true,
      message: 'Stop created successfully.',
      data: newStop
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: PUT /api/admin/stops/:id
 */
export async function updateStop(req, res, next) {
  try {
    const updated = await adminService.updateStop(req.params.id, req.body, req.admin, req);
    res.json({
      success: true,
      message: `Stop '${req.params.id}' updated successfully.`,
      data: updated
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: DELETE /api/admin/stops/:id
 */
export async function deleteStop(req, res, next) {
  try {
    const permanent = req.query.permanent === 'true';
    const result = await adminService.deleteStop(req.params.id, permanent, req.admin, req);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: GET /api/admin/stops/:id/routes
 */
export async function getRoutesForStop(req, res, next) {
  try {
    const result = await adminService.getRoutesForStop(req.params.id);
    res.json({
      success: true,
      data: result
    });
  } catch (err) {
    next(err);
  }
}

// ============================================================================
// 7. AUDIT ACTIVITY LOGS CONTROLLER
// ============================================================================

/**
 * Controller: GET /api/admin/activity-logs
 */
export async function getActivityLogs(req, res, next) {
  try {
    const result = await auditService.getActivityLogs(req.query);
    res.json({
      success: true,
      count: result.logs.length,
      total: result.pagination.total,
      data: result.logs,
      pagination: result.pagination
    });
  } catch (err) {
    next(err);
  }
}
