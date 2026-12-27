import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { query, transaction } from '../config/database.js';
import { config } from '../config/environment.js';
import { ApiError } from '../middleware/errorMiddleware.js';
import { getRouteById } from './routeService.js';
import { getStopById } from './stopService.js';
import { logAdminActivity } from './auditService.js';
import { validateCoordinate } from '../validators/routeValidator.js';

/**
 * Generates JWT token for an admin user.
 */
function generateToken(admin) {
  return jwt.sign(
    {
      id: admin.id,
      username: admin.username,
      email: admin.email,
      role: admin.role
    },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn }
  );
}

// ============================================================================
// 1. ADMIN AUTHENTICATION
// ============================================================================

/**
 * Admin Login Authentication
 */
export async function adminLogin(identifier, password, req = null) {
  const sql = `
    SELECT * FROM admins
    WHERE (LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($1)) AND is_active = TRUE
  `;
  const result = await query(sql, [identifier]);

  if (result.rows.length === 0) {
    throw new ApiError('Invalid username/email or password.', 401);
  }

  const admin = result.rows[0];
  const isMatch = await bcrypt.compare(password, admin.password_hash);
  if (!isMatch) {
    throw new ApiError('Invalid username/email or password.', 401);
  }

  // Update last_login timestamp
  await query('UPDATE admins SET last_login = CURRENT_TIMESTAMP WHERE id = $1', [admin.id]);

  const token = generateToken(admin);

  // Record audit log
  await logAdminActivity({
    adminId: admin.id,
    adminUsername: admin.username,
    action: 'ADMIN_LOGIN',
    entityType: 'admin',
    entityId: admin.id,
    details: { identifier },
    req
  });

  return {
    admin: {
      id: admin.id,
      username: admin.username,
      email: admin.email,
      role: admin.role,
      last_login: new Date().toISOString()
    },
    token
  };
}

/**
 * Admin Logout
 */
export async function adminLogout(admin, req = null) {
  if (admin) {
    await logAdminActivity({
      adminId: admin.id,
      adminUsername: admin.username,
      action: 'ADMIN_LOGOUT',
      entityType: 'admin',
      entityId: admin.id,
      details: {},
      req
    });
  }
  return { success: true, message: 'Logged out successfully.' };
}

/**
 * Retrieves the current admin profile from database.
 */
export async function getAdminProfile(adminId) {
  const sql = `
    SELECT id, username, email, role, is_active, last_login, created_at, updated_at
    FROM admins
    WHERE id = $1 AND is_active = TRUE
  `;
  const result = await query(sql, [adminId]);
  if (result.rows.length === 0) {
    throw new ApiError('Administrator profile not found.', 404);
  }
  return result.rows[0];
}

/**
 * Admin Registration (Protected / CLI seed only)
 */
export async function adminRegister(username, email, password, role = 'admin', creatorAdmin = null, req = null) {
  const existingSql = `
    SELECT id FROM admins WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($2)
  `;
  const existing = await query(existingSql, [username, email]);
  if (existing.rows.length > 0) {
    throw new ApiError('An administrator with this username or email already exists.', 409);
  }

  const salt = await bcrypt.genSalt(10);
  const passwordHash = await bcrypt.hash(password, salt);

  const insertSql = `
    INSERT INTO admins (username, email, password_hash, role)
    VALUES ($1, $2, $3, $4)
    RETURNING id, username, email, role, created_at
  `;
  const result = await query(insertSql, [username, email, passwordHash, role]);
  const newAdmin = result.rows[0];
  const token = generateToken(newAdmin);

  await logAdminActivity({
    adminId: creatorAdmin?.id || newAdmin.id,
    adminUsername: creatorAdmin?.username || newAdmin.username,
    action: 'ADMIN_CREATE',
    entityType: 'admin',
    entityId: newAdmin.id,
    details: { username: newAdmin.username, email: newAdmin.email, role: newAdmin.role },
    req
  });

  return {
    admin: newAdmin,
    token
  };
}

// ============================================================================
// 2. COMPLETE ROUTE MANAGEMENT
// ============================================================================

/**
 * Fetches all routes with pagination, search, status filtering, and stop names.
 */
export async function getAllRoutes(options = {}) {
  const page = Math.max(1, parseInt(options.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(options.limit, 10) || 20));
  const offset = (page - 1) * limit;

  const conditions = [];
  const params = [];
  let paramIndex = 1;

  if (options.status === 'active') {
    conditions.push('r.is_active = TRUE');
  } else if (options.status === 'inactive') {
    conditions.push('r.is_active = FALSE');
  }

  if (options.search) {
    conditions.push(`(
      r.route_name ILIKE $${paramIndex} OR
      r.subtitle ILIKE $${paramIndex} OR
      r.route_code ILIKE $${paramIndex} OR
      s1.stop_name ILIKE $${paramIndex} OR
      s2.stop_name ILIKE $${paramIndex}
    )`);
    params.push(`%${options.search}%`);
    paramIndex++;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countSql = `
    SELECT COUNT(*) as total
    FROM routes r
    LEFT JOIN stops s1 ON r.source_stop_id = s1.id
    LEFT JOIN stops s2 ON r.destination_stop_id = s2.id
    ${whereClause}
  `;
  const countRes = await query(countSql, params);
  const total = parseInt(countRes.rows[0]?.total || 0, 10);

  const querySql = `
    SELECT
      r.*,
      s1.stop_name AS source_name,
      s1.bengali_name AS source_bengali_name,
      s2.stop_name AS destination_name,
      s2.bengali_name AS destination_bengali_name
    FROM routes r
    LEFT JOIN stops s1 ON r.source_stop_id = s1.id
    LEFT JOIN stops s2 ON r.destination_stop_id = s2.id
    ${whereClause}
    ORDER BY r.created_at DESC
    LIMIT $${paramIndex++} OFFSET $${paramIndex++}
  `;

  params.push(limit, offset);
  const result = await query(querySql, params);
  const routes = result.rows;

  for (const rt of routes) {
    const ptRes = await query('SELECT COUNT(*) as count FROM route_points WHERE route_id = $1', [rt.id]);
    const stRes = await query('SELECT COUNT(*) as count FROM route_stops WHERE route_id = $1', [rt.id]);
    rt.points_count = parseInt(ptRes.rows[0]?.count || 0, 10);
    rt.stops_count = parseInt(stRes.rows[0]?.count || 0, 10);
  }

  return {
    routes,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    }
  };
}

/**
 * Fetches an individual route with all associated information:
 * details, source stop, dest stop, ordered intermediate stops, and polyline points.
 */
export async function getRouteWithFullDetails(id) {
  const routeSql = `
    SELECT
      r.*,
      s1.stop_name AS source_name,
      s1.bengali_name AS source_bengali_name,
      s1.latitude AS source_lat,
      s1.longitude AS source_lng,
      s2.stop_name AS destination_name,
      s2.bengali_name AS destination_bengali_name,
      s2.latitude AS destination_lat,
      s2.longitude AS destination_lng
    FROM routes r
    LEFT JOIN stops s1 ON r.source_stop_id = s1.id
    LEFT JOIN stops s2 ON r.destination_stop_id = s2.id
    WHERE r.id = $1
  `;
  const routeRes = await query(routeSql, [id]);
  if (routeRes.rows.length === 0) {
    throw new ApiError(`Route with ID '${id}' not found.`, 404);
  }
  const route = routeRes.rows[0];

  const pointsRes = await query(
    'SELECT id, sequence_number, latitude, longitude FROM route_points WHERE route_id = $1 ORDER BY sequence_number ASC',
    [id]
  );

  const stopsRes = await query(
    'SELECT * FROM route_stops WHERE route_id = $1 ORDER BY order_index ASC',
    [id]
  );

  return {
    ...route,
    source_lat: route.source_lat !== null && route.source_lat !== undefined ? parseFloat(route.source_lat) : null,
    source_lng: route.source_lng !== null && route.source_lng !== undefined ? parseFloat(route.source_lng) : null,
    destination_lat: route.destination_lat !== null && route.destination_lat !== undefined ? parseFloat(route.destination_lat) : null,
    destination_lng: route.destination_lng !== null && route.destination_lng !== undefined ? parseFloat(route.destination_lng) : null,
    points: pointsRes.rows.map(p => ({
      ...p,
      latitude: parseFloat(p.latitude),
      longitude: parseFloat(p.longitude)
    })),
    stops: stopsRes.rows.map(s => ({
      ...s,
      latitude: parseFloat(s.latitude),
      longitude: parseFloat(s.longitude)
    })),
    pathCoordinates: pointsRes.rows.map(p => [parseFloat(p.latitude), parseFloat(p.longitude)])
  };
}

/**
 * Finds or creates a stop inside a transaction.
 */
async function findOrCreateStop(client, stopIdOrName, stopData = null) {
  if (stopIdOrName) {
    const existing = await client.query('SELECT * FROM stops WHERE id = $1 OR LOWER(stop_name) = LOWER($1)', [stopIdOrName]);
    if (existing.rows.length > 0) {
      return existing.rows[0];
    }
  }

  if (!stopData) {
    throw new ApiError(`Stop '${stopIdOrName}' not found in registry and no coordinate data was provided to create it.`, 400);
  }

  const id = stopData.id || stopIdOrName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const name = stopData.name || stopData.stop_name || stopIdOrName;
  const lat = stopData.latitude ?? stopData.lat ?? (Array.isArray(stopData.coordinates) ? stopData.coordinates[0] : null);
  const lng = stopData.longitude ?? stopData.lng ?? (Array.isArray(stopData.coordinates) ? stopData.coordinates[1] : null);

  if (lat === null || lng === null) {
    throw new ApiError(`Coordinates (latitude, longitude) are required to create stop '${name}'.`, 400);
  }

  const insertStopSql = `
    INSERT INTO stops (
      id, stop_name, bengali_name, latitude, longitude, coords_description, is_stand
    ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT (id) DO UPDATE SET
      stop_name = EXCLUDED.stop_name,
      latitude = EXCLUDED.latitude,
      longitude = EXCLUDED.longitude
    RETURNING *
  `;
  const res = await client.query(insertStopSql, [
    id,
    name,
    stopData.bengali_name || stopData.bengaliName || name,
    lat,
    lng,
    stopData.subtext || stopData.coords_description || '',
    stopData.is_stand !== undefined ? Boolean(stopData.is_stand) : true
  ]);

  return res.rows[0];
}

/**
 * Creates a new auto route along with its intermediate coordinates transactionally.
 */
export async function createRoute(validatedData, admin = null, req = null) {
  let createdRouteId = null;

  await transaction(async (client) => {
    const {
      id,
      routeName,
      sourceStopId,
      destinationStopId,
      sourceData,
      destinationData,
      points,
      rawBody
    } = validatedData;

    // 1. Resolve or create Source Stop
    const sourceStop = await findOrCreateStop(client, sourceStopId, sourceData);

    // 2. Resolve or create Destination Stop
    const destStop = await findOrCreateStop(client, destinationStopId, destinationData);

    // 3. Generate route ID if not provided
    const routeId = id || (rawBody.route_id || `${sourceStop.id}-${destStop.id}`.toLowerCase().replace(/[^a-z0-9]+/g, '-'));

    // Check if route with this ID already exists
    const existingRoute = await client.query('SELECT id FROM routes WHERE id = $1', [routeId]);
    if (existingRoute.rows.length > 0) {
      throw new ApiError(`A route with ID '${routeId}' already exists. Use PUT /api/admin/routes/${routeId} to update it.`, 409);
    }

    // 4. Insert Route row
    const insertRouteSql = `
      INSERT INTO routes (
        id, route_code, route_code_alt, route_name, subtitle,
        bengali_name, bengali_subtitle, hindi_name,
        source_stop_id, destination_stop_id,
        fare_range, fare_fixed, govt_share_fare, fare_type,
        distance, distance_km, est_travel, est_travel_min,
        queue_freq, is_direct, is_recommended, route_type,
        category, status, notes, description, is_active, is_bidirectional
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8,
        $9, $10,
        $11, $12, $13, $14,
        $15, $16, $17, $18,
        $19, $20, $21, $22,
        $23, $24, $25, $26, $27, $28
      )
      RETURNING *
    `;

    await client.query(insertRouteSql, [
      routeId,
      rawBody.code || rawBody.route_code || 'AK-AUTO',
      rawBody.codeAlt || rawBody.route_code_alt || '',
      routeName,
      rawBody.subtitle || '',
      rawBody.bengali_name || rawBody.bengaliName || routeName,
      rawBody.bengali_subtitle || rawBody.bengaliSubtitle || '',
      rawBody.hindi_name || rawBody.hindiName || '',
      sourceStop.id,
      destStop.id,
      rawBody.fare_range || rawBody.fareRange || '₹12 - ₹15',
      rawBody.fare_fixed || rawBody.fareFixed || '₹15 Fixed',
      rawBody.govt_share_fare || rawBody.govtShareFare || '',
      rawBody.fare_type || rawBody.fareType || 'Per Seat Share',
      rawBody.distance || '~4.0 km',
      rawBody.distance_km || rawBody.distanceKm || 4.0,
      rawBody.est_travel || rawBody.estTravel || '15-20m',
      rawBody.est_travel_min || rawBody.estTravelMin || 18,
      rawBody.queue_freq || rawBody.queueFreq || '2-4 min',
      rawBody.is_direct !== undefined ? Boolean(rawBody.is_direct) : true,
      Boolean(rawBody.is_recommended ?? rawBody.isRecommended),
      rawBody.route_type || rawBody.routeType || 'direct',
      rawBody.category || '',
      rawBody.status || 'Active Queue Now',
      rawBody.notes || '',
      rawBody.description || '',
      rawBody.is_active !== undefined ? Boolean(rawBody.is_active) : true,
      Boolean(rawBody.is_bidirectional ?? rawBody.isBidirectional ?? (rawBody.direction ? rawBody.direction !== 'one_way' : true))
    ]);

    // 5. Insert intermediate points with guaranteed sequence ordering
    if (points && points.length > 0) {
      for (const pt of points) {
        await client.query(`
          INSERT INTO route_points (route_id, sequence_number, latitude, longitude)
          VALUES ($1, $2, $3, $4)
        `, [routeId, pt.sequence_number, pt.latitude, pt.longitude]);
      }
    }

    // 6. Insert passenger stops if provided in stops array
    const rawStops = rawBody.stops || rawBody.intermediate_stops || [];
    if (Array.isArray(rawStops) && rawStops.length > 0) {
      for (let i = 0; i < rawStops.length; i++) {
        const s = rawStops[i];
        const sLat = s.latitude ?? s.lat ?? (Array.isArray(s.coordinates) ? s.coordinates[0] : null);
        const sLng = s.longitude ?? s.lng ?? (Array.isArray(s.coordinates) ? s.coordinates[1] : null);
        if (sLat !== null && sLng !== null) {
          await client.query(`
            INSERT INTO route_stops (
              route_id, stop_id, stop_name, bengali_name, order_index,
              latitude, longitude, distance, dist_km, badge, subtext, is_stand
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
          `, [
            routeId,
            s.id || s.stop_id || null,
            s.name || s.stop_name || 'Auto Stop',
            s.bengaliName || s.bengali_name || s.name || '',
            s.order || (i + 1),
            sLat,
            sLng,
            s.distance || '',
            s.distKm || s.dist_km || 0.0,
            s.badge || null,
            s.subtext || '',
            Boolean(s.isStand ?? s.is_stand)
          ]);
        }
      }
    }

    createdRouteId = routeId;
    await updateStopsActiveLinesCount(client, [sourceStop.id, destStop.id]);
  });

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'ROUTE_CREATE',
    entityType: 'route',
    entityId: createdRouteId,
    details: { routeName: validatedData.routeName },
    req
  });

  return getRouteById(createdRouteId, null, false);
}

/**
 * Updates an existing route information.
 */
export async function updateRoute(id, updateData, admin = null, req = null) {
  await transaction(async (client) => {
    const checkRes = await client.query('SELECT * FROM routes WHERE id = $1', [id]);
    if (checkRes.rows.length === 0) {
      throw new ApiError(`Route with ID '${id}' not found.`, 404);
    }

    const current = checkRes.rows[0];

    const routeName = updateData.route_name || updateData.name || current.route_name;
    const subtitle = updateData.subtitle !== undefined ? updateData.subtitle : current.subtitle;
    const bengaliName = updateData.bengali_name || updateData.bengaliName || current.bengali_name;
    const sourceStopId = updateData.source_stop_id || updateData.sourceStopId || current.source_stop_id;
    const destStopId = updateData.destination_stop_id || updateData.destinationStopId || current.destination_stop_id;
    const fareRange = updateData.fare_range || updateData.fareRange || current.fare_range;
    const fareFixed = updateData.fare_fixed || updateData.fareFixed || current.fare_fixed;
    const govtShareFare = updateData.govt_share_fare !== undefined ? updateData.govt_share_fare : current.govt_share_fare;
    const fareType = updateData.fare_type || current.fare_type;
    const distance = updateData.distance || current.distance;
    const distanceKm = updateData.distance_km !== undefined ? parseFloat(updateData.distance_km) : current.distance_km;
    const estTravel = updateData.est_travel || updateData.estTravel || current.est_travel;
    const estTravelMin = updateData.est_travel_min !== undefined ? parseInt(updateData.est_travel_min, 10) : current.est_travel_min;
    const queueFreq = updateData.queue_freq || updateData.queueFreq || current.queue_freq;
    const status = updateData.status || current.status;
    const notes = updateData.notes !== undefined ? updateData.notes : current.notes;
    const description = updateData.description !== undefined ? updateData.description : current.description;
    const isActive = updateData.is_active !== undefined
      ? Boolean(updateData.is_active)
      : (updateData.isActive !== undefined ? Boolean(updateData.isActive) : current.is_active);
    const isBidirectional = updateData.is_bidirectional !== undefined
      ? Boolean(updateData.is_bidirectional)
      : (updateData.isBidirectional !== undefined
        ? Boolean(updateData.isBidirectional)
        : (updateData.direction ? updateData.direction !== 'one_way' : (current.is_bidirectional !== undefined ? Boolean(current.is_bidirectional) : true)));

    const updateSql = `
      UPDATE routes SET
        route_name = $1,
        subtitle = $2,
        bengali_name = $3,
        source_stop_id = $4,
        destination_stop_id = $5,
        fare_range = $6,
        fare_fixed = $7,
        govt_share_fare = $8,
        fare_type = $9,
        distance = $10,
        distance_km = $11,
        est_travel = $12,
        est_travel_min = $13,
        queue_freq = $14,
        status = $15,
        notes = $16,
        description = $17,
        is_active = $18,
        is_bidirectional = $19,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $20
      RETURNING *
    `;

    await client.query(updateSql, [
      routeName,
      subtitle,
      bengaliName,
      sourceStopId,
      destStopId,
      fareRange,
      fareFixed,
      govtShareFare,
      fareType,
      distance,
      distanceKm,
      estTravel,
      estTravelMin,
      queueFreq,
      status,
      notes,
      description,
      isActive,
      isBidirectional,
      id
    ]);

    // If points are supplied in update body, validate & replace them transactionally
    const points = updateData.points || updateData.intermediate_points || updateData.intermediatePoints;
    if (Array.isArray(points)) {
      await client.query('DELETE FROM route_points WHERE route_id = $1', [id]);
      for (let i = 0; i < points.length; i++) {
        const pt = points[i];
        const rawLat = Array.isArray(pt) ? pt[0] : (pt.latitude ?? pt.lat);
        const rawLng = Array.isArray(pt) ? pt[1] : (pt.longitude ?? pt.lng ?? pt.lon);
        const seq = Array.isArray(pt) ? (i + 1) : (pt.sequence_number ?? pt.sequence ?? (i + 1));
        const { latitude: lat, longitude: lng } = validateCoordinate(rawLat, rawLng, `Point #${seq}`);
        await client.query(`
          INSERT INTO route_points (route_id, sequence_number, latitude, longitude)
          VALUES ($1, $2, $3, $4)
        `, [id, seq, lat, lng]);
      }
    }

    // If intermediate stops are supplied, replace them
    const rawStops = updateData.stops || updateData.intermediate_stops;
    if (Array.isArray(rawStops)) {
      await client.query('DELETE FROM route_stops WHERE route_id = $1', [id]);
      for (let i = 0; i < rawStops.length; i++) {
        const s = rawStops[i];
        const sLat = s.latitude ?? s.lat ?? (Array.isArray(s.coordinates) ? s.coordinates[0] : null);
        const sLng = s.longitude ?? s.lng ?? (Array.isArray(s.coordinates) ? s.coordinates[1] : null);
        if (sLat !== null && sLng !== null) {
          await client.query(`
            INSERT INTO route_stops (
              route_id, stop_id, stop_name, bengali_name, order_index,
              latitude, longitude, distance, dist_km, badge, subtext, is_stand
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
          `, [
            id,
            s.id || s.stop_id || null,
            s.name || s.stop_name || 'Auto Stop',
            s.bengaliName || s.bengali_name || s.name || '',
            s.order || (i + 1),
            sLat,
            sLng,
            s.distance || '',
            s.distKm || s.dist_km || 0.0,
            s.badge || null,
            s.subtext || '',
            Boolean(s.isStand ?? s.is_stand)
          ]);
        }
      }
    }

    await updateStopsActiveLinesCount(client, [sourceStopId, destStopId, current.source_stop_id, current.destination_stop_id]);
  });

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'ROUTE_UPDATE',
    entityType: 'route',
    entityId: id,
    details: { updatedFields: Object.keys(updateData) },
    req
  });

  return getRouteWithFullDetails(id);
}

/**
 * Updates route fare and distance information.
 */
export async function updateRouteFareAndDistance(id, fareData, admin = null, req = null) {
  const current = await getRouteWithFullDetails(id);

  const fareRange = fareData.fare_range !== undefined ? fareData.fare_range : current.fare_range;
  const fareFixed = fareData.fare_fixed !== undefined ? fareData.fare_fixed : current.fare_fixed;
  const govtShareFare = fareData.govt_share_fare !== undefined ? fareData.govt_share_fare : current.govt_share_fare;
  const fareType = fareData.fare_type !== undefined ? fareData.fare_type : current.fare_type;
  const distance = fareData.distance !== undefined ? fareData.distance : current.distance;
  const distanceKm = fareData.distance_km !== undefined ? parseFloat(fareData.distance_km) : current.distance_km;
  const notes = fareData.notes !== undefined ? fareData.notes : current.notes;

  const sql = `
    UPDATE routes SET
      fare_range = $1,
      fare_fixed = $2,
      govt_share_fare = $3,
      fare_type = $4,
      distance = $5,
      distance_km = $6,
      notes = $7,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = $8
    RETURNING *
  `;

  const res = await query(sql, [fareRange, fareFixed, govtShareFare, fareType, distance, distanceKm, notes, id]);

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'ROUTE_FARE_UPDATE',
    entityType: 'route',
    entityId: id,
    details: {
      fare_range: fareRange,
      fare_fixed: fareFixed,
      distance,
      distance_km: distanceKm
    },
    req
  });

  return res.rows[0];
}

/**
 * Updates route activation status (activate or deactivate).
 */
/**
 * Updates active_lines_count on the main stops table for given stop IDs
 * based on currently active routes. Preserves all stops in the table.
 */
export async function updateStopsActiveLinesCount(client = null, stopIds = []) {
  const validIds = [...new Set(stopIds.filter(Boolean))];
  if (validIds.length === 0) return;
  const runner = client || { query };

  for (const stopId of validIds) {
    const countRes = await runner.query(`
      SELECT COUNT(DISTINCT route_id) as cnt
      FROM (
        SELECT id AS route_id FROM routes WHERE is_active = TRUE AND (source_stop_id = $1 OR destination_stop_id = $1)
        UNION ALL
        SELECT rs.route_id FROM route_stops rs JOIN routes r ON rs.route_id = r.id WHERE r.is_active = TRUE AND rs.stop_id = $1
      ) conns
    `, [stopId]);
    const cnt = parseInt(countRes.rows[0]?.cnt || 0, 10);

    await runner.query(`
      UPDATE stops
      SET active_lines_count = $1,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $2
    `, [cnt, stopId]);
  }
}

/**
 * Updates route activation status (activate or deactivate).
 */
export async function updateRouteStatus(id, isActive, admin = null, req = null) {
  const check = await query('SELECT id, route_name, source_stop_id, destination_stop_id, is_active FROM routes WHERE id = $1', [id]);
  if (check.rows.length === 0) {
    throw new ApiError(`Route with ID '${id}' not found.`, 404);
  }
  const route = check.rows[0];

  const res = await query(
    'UPDATE routes SET is_active = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING id, route_name, is_active',
    [Boolean(isActive), id]
  );

  await updateStopsActiveLinesCount(null, [route.source_stop_id, route.destination_stop_id]);

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'ROUTE_STATUS_CHANGE',
    entityType: 'route',
    entityId: id,
    details: { previous: check.rows[0].is_active, current: Boolean(isActive) },
    req
  });

  return {
    success: true,
    message: `Route '${id}' status updated to ${isActive ? 'active' : 'inactive'}.`,
    route: res.rows[0]
  };
}

/**
 * Deactivates or permanently deletes a route.
 * Transactionally cleans up route_points and route_stops while strictly preserving
 * shared terminal and intermediate stands in the main stops table.
 * 
 * Automatically evaluates whether associated starting, ending, and intermediate
 * stoppages have any other active approved routes, marking them as orphan and
 * automatically excluding them from the public Interactive Map when 0 routes remain.
 */
export async function deleteRoute(id, permanent = false, admin = null, req = null) {
  // 1. Identify the route being deleted (regardless of current is_active status)
  const check = await query('SELECT * FROM routes WHERE id = $1', [id]);
  if (check.rows.length === 0) {
    throw new ApiError(`Route with ID '${id}' not found.`, 404);
  }
  const route = check.rows[0];

  // 2. Collect all its associated stoppages (start, end, and intermediate points)
  const intermediateStopsRes = await query(
    'SELECT DISTINCT stop_id FROM route_stops WHERE route_id = $1 AND stop_id IS NOT NULL',
    [id]
  );
  const intermediateStopIds = intermediateStopsRes.rows.map(r => r.stop_id);
  const associatedStopIds = [...new Set([
    route.source_stop_id,
    route.destination_stop_id,
    ...intermediateStopIds
  ].filter(Boolean))];

  let stoppageStatusSummary = [];

  if (permanent) {
    await transaction(async (client) => {
      // 3. Delete the selected route and its route-specific relationship records
      await client.query('DELETE FROM route_points WHERE route_id = $1', [id]);
      await client.query('DELETE FROM route_stops WHERE route_id = $1', [id]);
      await client.query('UPDATE route_submissions SET approved_route_id = NULL WHERE approved_route_id = $1', [id]);
      const delRes = await client.query('DELETE FROM routes WHERE id = $1 RETURNING id', [id]);
      if (delRes.rowCount === 0) {
        throw new ApiError(`Route '${id}' could not be deleted from database.`, 500);
      }

      // 4. Do not automatically delete the shared stoppage records from the database.
      // Update active lines counts on the main stops table for all associated stoppages.
      await updateStopsActiveLinesCount(client, associatedStopIds);

      // 5. Check whether each associated stoppage is connected to any other active and approved route
      for (const stopId of associatedStopIds) {
        const remainingRes = await client.query(`
          SELECT COUNT(DISTINCT route_id) as cnt
          FROM (
            SELECT id AS route_id FROM routes WHERE is_active = TRUE AND (source_stop_id = $1 OR destination_stop_id = $1)
            UNION ALL
            SELECT rs.route_id FROM route_stops rs JOIN routes r ON rs.route_id = r.id WHERE r.is_active = TRUE AND rs.stop_id = $1
          ) conns
        `, [stopId]);
        const remainingActive = parseInt(remainingRes.rows[0]?.cnt || 0, 10);
        stoppageStatusSummary.push({
          stopId,
          remainingActiveRoutes: remainingActive,
          isVisibleOnPublicMap: remainingActive > 0,
          isOrphan: remainingActive === 0
        });
      }
    });

    const orphanStops = stoppageStatusSummary.filter(s => s.isOrphan).map(s => s.stopId);
    const activeStops = stoppageStatusSummary.filter(s => !s.isOrphan).map(s => s.stopId);

    await logAdminActivity({
      adminId: admin?.id,
      adminUsername: admin?.username,
      action: 'ROUTE_DELETE',
      entityType: 'route',
      entityId: id,
      details: {
        permanent: true,
        routeName: route.route_name,
        associatedStoppages: associatedStopIds,
        orphanStoppages: orphanStops,
        preservedActiveStoppages: activeStops
      },
      req
    });

    return {
      success: true,
      deleted: true,
      permanent: true,
      message: `Route '${id}' and its route-specific points and stops have been permanently deleted from the database. Shared stops were preserved.`,
      data: {
        deletedRouteId: id,
        associatedStoppages: associatedStopIds,
        orphanStoppages: orphanStops,
        visibleStoppages: activeStops,
        stoppageDetails: stoppageStatusSummary
      }
    };
  } else {
    await transaction(async (client) => {
      await client.query('UPDATE routes SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [id]);
      await updateStopsActiveLinesCount(client, associatedStopIds);

      for (const stopId of associatedStopIds) {
        const remainingRes = await client.query(`
          SELECT COUNT(DISTINCT route_id) as cnt
          FROM (
            SELECT id AS route_id FROM routes WHERE is_active = TRUE AND (source_stop_id = $1 OR destination_stop_id = $1)
            UNION ALL
            SELECT rs.route_id FROM route_stops rs JOIN routes r ON rs.route_id = r.id WHERE r.is_active = TRUE AND rs.stop_id = $1
          ) conns
        `, [stopId]);
        const remainingActive = parseInt(remainingRes.rows[0]?.cnt || 0, 10);
        stoppageStatusSummary.push({
          stopId,
          remainingActiveRoutes: remainingActive,
          isVisibleOnPublicMap: remainingActive > 0,
          isOrphan: remainingActive === 0
        });
      }
    });

    const orphanStops = stoppageStatusSummary.filter(s => s.isOrphan).map(s => s.stopId);
    const activeStops = stoppageStatusSummary.filter(s => !s.isOrphan).map(s => s.stopId);

    await logAdminActivity({
      adminId: admin?.id,
      adminUsername: admin?.username,
      action: 'ROUTE_DEACTIVATE',
      entityType: 'route',
      entityId: id,
      details: {
        permanent: false,
        routeName: route.route_name,
        associatedStoppages: associatedStopIds,
        orphanStoppages: orphanStops,
        preservedActiveStoppages: activeStops
      },
      req
    });

    return {
      success: true,
      message: `Route '${id}' has been deactivated and will no longer appear on public maps.`,
      data: {
        deactivatedRouteId: id,
        associatedStoppages: associatedStopIds,
        orphanStoppages: orphanStops,
        visibleStoppages: activeStops,
        stoppageDetails: stoppageStatusSummary
      }
    };
  }
}

/**
 * Activates a previously deactivated route.
 */
export async function activateRoute(id, admin = null, req = null) {
  return updateRouteStatus(id, true, admin, req);
}

// ============================================================================
// 3. INTERMEDIATE POINTS (ROUTE_POINTS) MANAGEMENT
// ============================================================================

/**
 * Fetches all ordered intermediate coordinate points of a route.
 */
export async function getRoutePoints(routeId) {
  await getRouteById(routeId, null, false);
  const res = await query(
    'SELECT id, sequence_number, latitude, longitude, created_at FROM route_points WHERE route_id = $1 ORDER BY sequence_number ASC',
    [routeId]
  );
  return res.rows;
}

/**
 * Adds intermediate coordinates to an existing route.
 */
export async function addRoutePoints(routeId, points, admin = null, req = null) {
  await getRouteById(routeId, null, false);

  const inserted = await transaction(async (client) => {
    const maxSeqRes = await client.query('SELECT COALESCE(MAX(sequence_number), 0) as max_seq FROM route_points WHERE route_id = $1', [routeId]);
    let nextSeq = parseInt(maxSeqRes.rows[0].max_seq, 10);

    const items = [];
    for (const pt of points) {
      const seq = pt.sequence_number || (++nextSeq);
      const res = await client.query(`
        INSERT INTO route_points (route_id, sequence_number, latitude, longitude)
        VALUES ($1, $2, $3, $4)
        RETURNING *
      `, [routeId, seq, pt.latitude, pt.longitude]);
      items.push(res.rows[0]);
    }

    return items;
  });

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'POINTS_ADD',
    entityType: 'route_points',
    entityId: routeId,
    details: { count: inserted.length },
    req
  });

  return inserted;
}

/**
 * Updates or reorders all intermediate coordinates for a route transactionally.
 */
export async function updateRoutePoints(routeId, points, admin = null, req = null) {
  await getRouteById(routeId, null, false);

  const inserted = await transaction(async (client) => {
    await client.query('DELETE FROM route_points WHERE route_id = $1', [routeId]);

    const items = [];
    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      const seq = pt.sequence_number || (i + 1);
      const res = await client.query(`
        INSERT INTO route_points (route_id, sequence_number, latitude, longitude)
        VALUES ($1, $2, $3, $4)
        RETURNING *
      `, [routeId, seq, pt.latitude, pt.longitude]);
      items.push(res.rows[0]);
    }

    return items;
  });

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'POINTS_REPLACE',
    entityType: 'route_points',
    entityId: routeId,
    details: { count: inserted.length },
    req
  });

  return inserted;
}

/**
 * Updates a single intermediate coordinate point.
 */
export async function updateRoutePoint(routeId, pointId, pointData, admin = null, req = null) {
  const check = await query('SELECT * FROM route_points WHERE route_id = $1 AND id = $2', [routeId, pointId]);
  if (check.rows.length === 0) {
    throw new ApiError(`Point with ID '${pointId}' not found for route '${routeId}'.`, 404);
  }

  const current = check.rows[0];
  const lat = pointData.latitude !== undefined ? parseFloat(pointData.latitude) : current.latitude;
  const lng = pointData.longitude !== undefined ? parseFloat(pointData.longitude) : current.longitude;
  const seq = pointData.sequence_number !== undefined ? parseInt(pointData.sequence_number, 10) : current.sequence_number;

  const res = await query(
    'UPDATE route_points SET latitude = $1, longitude = $2, sequence_number = $3 WHERE route_id = $4 AND id = $5 RETURNING *',
    [lat, lng, seq, routeId, pointId]
  );

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'POINT_UPDATE',
    entityType: 'route_point',
    entityId: pointId,
    details: { routeId, latitude: lat, longitude: lng, sequence_number: seq },
    req
  });

  return res.rows[0];
}

/**
 * Deletes a single intermediate coordinate point.
 */
export async function deleteRoutePoint(routeId, pointId, admin = null, req = null) {
  await getRouteById(routeId, null, false);

  const res = await query('DELETE FROM route_points WHERE route_id = $1 AND id = $2 RETURNING *', [routeId, pointId]);
  if (res.rows.length === 0) {
    throw new ApiError(`Point with ID '${pointId}' not found for route '${routeId}'.`, 404);
  }

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'POINT_DELETE',
    entityType: 'route_point',
    entityId: pointId,
    details: { routeId },
    req
  });

  return { success: true, message: `Intermediate point ${pointId} deleted.`, deletedPoint: res.rows[0] };
}

/**
 * Reorders intermediate points transactionally.
 * Accepts an array of IDs in new order: [id1, id2, id3] or [{ id: 1, sequence_number: 1 }, ...]
 */
export async function reorderRoutePoints(routeId, pointList, admin = null, req = null) {
  await getRouteById(routeId, null, false);

  await transaction(async (client) => {
    // Phase 1: Set temporary negative sequence numbers to avoid unique constraint collisions
    for (let i = 0; i < pointList.length; i++) {
      const item = pointList[i];
      const pId = typeof item === 'object' ? item.id : item;
      await client.query(
        'UPDATE route_points SET sequence_number = $1 WHERE route_id = $2 AND id = $3',
        [-(i + 1), routeId, pId]
      );
    }

    // Phase 2: Set final sequence numbers
    for (let i = 0; i < pointList.length; i++) {
      const item = pointList[i];
      const pId = typeof item === 'object' ? item.id : item;
      const seq = typeof item === 'object' && item.sequence_number !== undefined ? item.sequence_number : (i + 1);

      await client.query(
        'UPDATE route_points SET sequence_number = $1 WHERE route_id = $2 AND id = $3',
        [seq, routeId, pId]
      );
    }
  });

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'POINTS_REORDER',
    entityType: 'route_points',
    entityId: routeId,
    details: { count: pointList.length },
    req
  });

  return getRoutePoints(routeId);
}

// ============================================================================
// 4. INTERMEDIATE PASSENGER STOPS (ROUTE_STOPS) MANAGEMENT
// ============================================================================

/**
 * Fetches intermediate passenger stops along a route ordered by order_index.
 */
export async function getRoutePassengerStops(routeId) {
  await getRouteById(routeId, null, false);
  const res = await query(
    'SELECT * FROM route_stops WHERE route_id = $1 ORDER BY order_index ASC',
    [routeId]
  );
  return res.rows;
}

/**
 * Adds an intermediate passenger stop along a route.
 */
export async function addRoutePassengerStop(routeId, stopData, admin = null, req = null) {
  await getRouteById(routeId, null, false);

  const maxOrderRes = await query('SELECT COALESCE(MAX(order_index), 0) as max_order FROM route_stops WHERE route_id = $1', [routeId]);
  const nextOrder = parseInt(maxOrderRes.rows[0].max_order, 10) + 1;

  const insertSql = `
    INSERT INTO route_stops (
      route_id, stop_id, stop_name, bengali_name, hindi_name, order_index,
      latitude, longitude, distance, dist_km, badge, badge_icon, subtext, is_stand, is_transfer
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
    RETURNING *
  `;

  const res = await query(insertSql, [
    routeId,
    stopData.stop_id || stopData.id || null,
    stopData.stop_name || stopData.name || 'Auto Stop',
    stopData.bengali_name || stopData.bengaliName || '',
    stopData.hindi_name || stopData.hindiName || '',
    stopData.order_index || nextOrder,
    stopData.latitude,
    stopData.longitude,
    stopData.distance || '',
    parseFloat(stopData.dist_km || stopData.distKm || 0.0),
    stopData.badge || null,
    stopData.badge_icon || null,
    stopData.subtext || '',
    Boolean(stopData.is_stand ?? stopData.isStand),
    Boolean(stopData.is_transfer ?? stopData.isTransfer)
  ]);

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'ROUTE_STOP_ADD',
    entityType: 'route_stop',
    entityId: res.rows[0].id,
    details: { routeId, stopName: res.rows[0].stop_name },
    req
  });

  return res.rows[0];
}

/**
 * Updates an intermediate passenger stop along a route.
 */
export async function updateRoutePassengerStop(routeId, routeStopId, stopData, admin = null, req = null) {
  const check = await query('SELECT * FROM route_stops WHERE route_id = $1 AND id = $2', [routeId, routeStopId]);
  if (check.rows.length === 0) {
    throw new ApiError(`Route stop with ID '${routeStopId}' not found on route '${routeId}'.`, 404);
  }

  const current = check.rows[0];
  const stopName = stopData.stop_name || stopData.name || current.stop_name;
  const bengaliName = stopData.bengali_name !== undefined ? stopData.bengali_name : current.bengali_name;
  const lat = stopData.latitude !== undefined ? parseFloat(stopData.latitude) : current.latitude;
  const lng = stopData.longitude !== undefined ? parseFloat(stopData.longitude) : current.longitude;
  const distance = stopData.distance !== undefined ? stopData.distance : current.distance;
  const distKm = stopData.dist_km !== undefined ? parseFloat(stopData.dist_km) : current.dist_km;
  const badge = stopData.badge !== undefined ? stopData.badge : current.badge;
  const subtext = stopData.subtext !== undefined ? stopData.subtext : current.subtext;
  const orderIndex = stopData.order_index !== undefined ? parseInt(stopData.order_index, 10) : current.order_index;
  const isStand = stopData.is_stand !== undefined ? Boolean(stopData.is_stand) : current.is_stand;

  const updateSql = `
    UPDATE route_stops SET
      stop_name = $1,
      bengali_name = $2,
      latitude = $3,
      longitude = $4,
      distance = $5,
      dist_km = $6,
      badge = $7,
      subtext = $8,
      order_index = $9,
      is_stand = $10
    WHERE route_id = $11 AND id = $12
    RETURNING *
  `;

  const res = await query(updateSql, [
    stopName, bengaliName, lat, lng, distance, distKm, badge, subtext, orderIndex, isStand, routeId, routeStopId
  ]);

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'ROUTE_STOP_UPDATE',
    entityType: 'route_stop',
    entityId: routeStopId,
    details: { routeId, stopName },
    req
  });

  return res.rows[0];
}

/**
 * Removes an intermediate passenger stop from a route.
 */
export async function deleteRoutePassengerStop(routeId, routeStopId, admin = null, req = null) {
  const res = await query('DELETE FROM route_stops WHERE route_id = $1 AND id = $2 RETURNING *', [routeId, routeStopId]);
  if (res.rows.length === 0) {
    throw new ApiError(`Route stop with ID '${routeStopId}' not found on route '${routeId}'.`, 404);
  }

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'ROUTE_STOP_DELETE',
    entityType: 'route_stop',
    entityId: routeStopId,
    details: { routeId, deletedStop: res.rows[0].stop_name },
    req
  });

  return { success: true, message: `Route stop '${res.rows[0].stop_name}' removed.`, deleted: res.rows[0] };
}

/**
 * Reorders passenger stops along a route transactionally.
 */
export async function reorderRoutePassengerStops(routeId, stopList, admin = null, req = null) {
  await getRouteById(routeId, null, false);

  await transaction(async (client) => {
    // Phase 1: Set temporary negative order indices
    for (let i = 0; i < stopList.length; i++) {
      const item = stopList[i];
      const sId = typeof item === 'object' ? item.id : item;
      await client.query(
        'UPDATE route_stops SET order_index = $1 WHERE route_id = $2 AND id = $3',
        [-(i + 1), routeId, sId]
      );
    }

    // Phase 2: Set final order indices
    for (let i = 0; i < stopList.length; i++) {
      const item = stopList[i];
      const sId = typeof item === 'object' ? item.id : item;
      const order = typeof item === 'object' && item.order_index !== undefined ? item.order_index : (i + 1);

      await client.query(
        'UPDATE route_stops SET order_index = $1 WHERE route_id = $2 AND id = $3',
        [order, routeId, sId]
      );
    }
  });

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'ROUTE_STOPS_REORDER',
    entityType: 'route_stops',
    entityId: routeId,
    details: { count: stopList.length },
    req
  });

  return getRoutePassengerStops(routeId);
}

// ============================================================================
// 5. STOPPAGE (STOPS) MANAGEMENT
// ============================================================================

/**
 * Fetches all stops with pagination, search, active filter, and associated route counts.
 */
export async function getAllStops(options = {}) {
  const page = Math.max(1, parseInt(options.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(options.limit, 10) || 20));
  const offset = (page - 1) * limit;

  const conditions = [];
  const params = [];
  let paramIndex = 1;

  if (options.isActive !== undefined && options.isActive !== '') {
    conditions.push(`s.is_active = $${paramIndex++}`);
    params.push(options.isActive === 'true' || options.isActive === true);
  }

  if (options.isStand !== undefined && options.isStand !== '') {
    conditions.push(`s.is_stand = $${paramIndex++}`);
    params.push(options.isStand === 'true' || options.isStand === true);
  }

  if (options.tier) {
    conditions.push(`s.tier = $${paramIndex++}`);
    params.push(options.tier);
  }

  if (options.search) {
    conditions.push(`(
      s.stop_name ILIKE $${paramIndex} OR
      s.bengali_name ILIKE $${paramIndex} OR
      s.coords_description ILIKE $${paramIndex} OR
      s.id ILIKE $${paramIndex}
    )`);
    params.push(`%${options.search}%`);
    paramIndex++;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countSql = `SELECT COUNT(*) as total FROM stops s ${whereClause}`;
  const countRes = await query(countSql, params);
  const total = parseInt(countRes.rows[0]?.total || 0, 10);

  const querySql = `
    SELECT s.*
    FROM stops s
    ${whereClause}
    ORDER BY s.stop_name ASC
    LIMIT $${paramIndex++} OFFSET $${paramIndex++}
  `;

  params.push(limit, offset);
  const result = await query(querySql, params);

  const stopRows = result.rows;
  const stopIds = stopRows.map(r => r.id);

  let countsMap = {};
  if (stopIds.length > 0) {
    const countsSql = `
      SELECT stop_id, COUNT(DISTINCT route_id) as active_routes_count
      FROM (
        SELECT source_stop_id AS stop_id, id AS route_id FROM routes WHERE is_active = TRUE
        UNION ALL
        SELECT destination_stop_id AS stop_id, id AS route_id FROM routes WHERE is_active = TRUE
        UNION ALL
        SELECT rs.stop_id, r.id AS route_id FROM route_stops rs JOIN routes r ON rs.route_id = r.id WHERE r.is_active = TRUE AND rs.stop_id IS NOT NULL
      ) connected
      WHERE stop_id = ANY($1)
      GROUP BY stop_id
    `;
    const countsRes = await query(countsSql, [stopIds]);
    countsRes.rows.forEach(c => {
      countsMap[c.stop_id] = parseInt(c.active_routes_count, 10);
    });
  }

  const enrichedStops = stopRows.map(s => {
    const activeRoutes = countsMap[s.id] || 0;
    const isOrphan = activeRoutes === 0;
    const isVisibleOnMap = Boolean(s.is_active) && !isOrphan;

    return {
      ...s,
      name: s.stop_name,
      active_routes_count: activeRoutes,
      activeRoutesCount: activeRoutes,
      direct_routes_count: activeRoutes,
      active_lines_count: activeRoutes,
      is_orphan: isOrphan,
      isOrphan,
      is_visible_on_map: isVisibleOnMap,
      isVisibleOnMap
    };
  });

  return {
    stops: enrichedStops,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    }
  };
}

/**
 * Fetches stop details along with all associated departing, arriving, and intermediate routes.
 * Accessible by administrator even for orphan stoppages with 0 active routes.
 */
export async function getStopWithDetails(id) {
  const stop = await getStopById(id, false);

  const departingRes = await query(
    'SELECT id, route_name, route_code, fare_fixed, distance, is_active FROM routes WHERE source_stop_id = $1',
    [id]
  );

  const arrivingRes = await query(
    'SELECT id, route_name, route_code, fare_fixed, distance, is_active FROM routes WHERE destination_stop_id = $1',
    [id]
  );

  const intermediateRes = await query(`
    SELECT DISTINCT r.id, r.route_name, r.route_code, r.fare_fixed, r.distance, r.is_active
    FROM routes r
    JOIN route_stops rs ON r.id = rs.route_id
    WHERE rs.stop_id = $1 AND r.source_stop_id != $1 AND r.destination_stop_id != $1
  `, [id]);

  const activeRoutesCount = [
    ...departingRes.rows.filter(r => r.is_active),
    ...arrivingRes.rows.filter(r => r.is_active),
    ...intermediateRes.rows.filter(r => r.is_active)
  ].length;

  const isOrphan = activeRoutesCount === 0;
  const isVisibleOnMap = Boolean(stop.isActive ?? stop.is_active) && !isOrphan;

  return {
    ...stop,
    name: stop.name || stop.stop_name,
    active_routes_count: activeRoutesCount,
    activeRoutesCount,
    is_orphan: isOrphan,
    isOrphan,
    is_visible_on_map: isVisibleOnMap,
    isVisibleOnMap,
    departing_routes: departingRes.rows,
    arriving_routes: arrivingRes.rows,
    intermediate_routes: intermediateRes.rows
  };
}

/**
 * Creates a new stop.
 */
export async function createStop(validatedStop, admin = null, req = null) {
  const id = validatedStop.id || validatedStop.stopName.toLowerCase().replace(/[^a-z0-9]+/g, '-');

  const check = await query('SELECT id FROM stops WHERE id = $1', [id]);
  if (check.rows.length > 0) {
    throw new ApiError(`A stop with ID '${id}' already exists.`, 409);
  }

  const sql = `
    INSERT INTO stops (
      id, stop_name, bengali_name, hindi_name, full_name, full_bengali_name,
      latitude, longitude, coords_description, service_span, stand_format,
      queue_system, tier, active_lines_count, has_live_dispatch, tagline,
      tagline_bengali, landmarks, is_stand, is_active
    ) VALUES (
      $1, $2, $3, $4, $5, $6,
      $7, $8, $9, $10, $11,
      $12, $13, $14, $15, $16,
      $17, $18, $19, $20
    )
    RETURNING *
  `;

  const res = await query(sql, [
    id,
    validatedStop.stopName,
    validatedStop.bengaliName,
    validatedStop.hindiName,
    validatedStop.fullName,
    validatedStop.fullBengaliName,
    validatedStop.latitude,
    validatedStop.longitude,
    validatedStop.coordsDescription,
    validatedStop.serviceSpan,
    validatedStop.standFormat,
    validatedStop.queueSystem,
    validatedStop.tier,
    validatedStop.activeLinesCount,
    validatedStop.hasLiveDispatch,
    validatedStop.tagline,
    validatedStop.taglineBengali,
    JSON.stringify(validatedStop.landmarks || []),
    validatedStop.isStand,
    validatedStop.isActive
  ]);

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'STOP_CREATE',
    entityType: 'stop',
    entityId: id,
    details: { stopName: validatedStop.stopName },
    req
  });

  return getStopById(id, false);
}

/**
 * Updates an existing stop.
 */
export async function updateStop(id, stopData, admin = null, req = null) {
  await getStopById(id, false);

  const currentRes = await query('SELECT * FROM stops WHERE id = $1', [id]);
  const current = currentRes.rows[0];

  const stopName = stopData.stop_name || stopData.stopName || stopData.name || current.stop_name;
  let rawLat = stopData.latitude ?? stopData.lat;
  let rawLng = stopData.longitude ?? stopData.lng ?? stopData.lon;
  if (Array.isArray(stopData.coordinates) && stopData.coordinates.length >= 2) {
    rawLat = stopData.coordinates[0];
    rawLng = stopData.coordinates[1];
  }
  const hasCoordUpdate = rawLat !== undefined || rawLng !== undefined;
  const finalLat = rawLat !== undefined ? rawLat : current.latitude;
  const finalLng = rawLng !== undefined ? rawLng : current.longitude;
  const { latitude: lat, longitude: lng } = hasCoordUpdate
    ? validateCoordinate(finalLat, finalLng, `Stop "${stopName}"`)
    : { latitude: parseFloat(current.latitude), longitude: parseFloat(current.longitude) };

  const bengaliName = stopData.bengali_name || stopData.bengaliName || current.bengali_name;
  const hindiName = stopData.hindi_name !== undefined ? stopData.hindi_name : (stopData.hindiName !== undefined ? stopData.hindiName : current.hindi_name);
  const coordsDesc = stopData.coords_description !== undefined ? stopData.coords_description : (stopData.coordsDescription !== undefined ? stopData.coordsDescription : current.coords_description);
  const serviceSpan = stopData.service_span !== undefined ? stopData.service_span : (stopData.serviceSpan !== undefined ? stopData.serviceSpan : current.service_span);
  const standFormat = stopData.stand_format !== undefined ? stopData.stand_format : (stopData.standFormat !== undefined ? stopData.standFormat : current.stand_format);
  const queueSystem = stopData.queue_system !== undefined ? stopData.queue_system : (stopData.queueSystem !== undefined ? stopData.queueSystem : current.queue_system);
  const tier = stopData.tier !== undefined ? stopData.tier : current.tier;
  const isStand = stopData.is_stand !== undefined ? Boolean(stopData.is_stand) : (stopData.isStand !== undefined ? Boolean(stopData.isStand) : current.is_stand);
  const isActive = stopData.is_active !== undefined ? Boolean(stopData.is_active) : (stopData.isActive !== undefined ? Boolean(stopData.isActive) : current.is_active);

  const sql = `
    UPDATE stops SET
      stop_name = $1,
      latitude = $2,
      longitude = $3,
      bengali_name = $4,
      hindi_name = $5,
      coords_description = $6,
      service_span = $7,
      stand_format = $8,
      queue_system = $9,
      tier = $10,
      is_stand = $11,
      is_active = $12,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = $13
    RETURNING *
  `;

  await query(sql, [stopName, lat, lng, bengaliName, hindiName, coordsDesc, serviceSpan, standFormat, queueSystem, tier, isStand, isActive, id]);

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'STOP_UPDATE',
    entityType: 'stop',
    entityId: id,
    details: { stopName },
    req
  });

  return getStopById(id, false);
}

/**
 * Deactivates or permanently deletes a stop.
 * Safely prevents foreign-key violations if referenced by routes.
 */
export async function deleteStop(id, forcePermanent = false, admin = null, req = null) {
  await getStopById(id, false);

  // Check if routes rely on this stop as origin or destination
  const routesUsing = await query(
    'SELECT id, route_name FROM routes WHERE source_stop_id = $1 OR destination_stop_id = $1',
    [id]
  );
  // Check if route_stops relies on this stop
  const routeStopsUsing = await query(
    'SELECT DISTINCT route_id FROM route_stops WHERE stop_id = $1',
    [id]
  );

  const totalReferences = routesUsing.rows.length + routeStopsUsing.rows.length;

  if (totalReferences > 0) {
    if (forcePermanent) {
      throw new ApiError(
        `Cannot permanently delete stop '${id}' because it is currently referenced by ${totalReferences} route(s). Deactivate the stop instead or remove it from those routes first.`,
        409
      );
    }

    // Safely deactivate
    await query('UPDATE stops SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [id]);

    await logAdminActivity({
      adminId: admin?.id,
      adminUsername: admin?.username,
      action: 'STOP_DEACTIVATE',
      entityType: 'stop',
      entityId: id,
      details: { reason: `Referenced by ${totalReferences} route(s), safely deactivated` },
      req
    });

    return {
      success: true,
      message: `Stop '${id}' has been deactivated (referenced by ${totalReferences} route(s)).`,
      action: 'deactivated',
      referencingRoutesCount: totalReferences
    };
  }

  // Not referenced
  if (forcePermanent) {
    const delRes = await query('DELETE FROM stops WHERE id = $1 RETURNING id, stop_name', [id]);
    if (delRes.rowCount === 0) {
      throw new ApiError(`Stop '${id}' could not be deleted from database.`, 500);
    }
    await logAdminActivity({
      adminId: admin?.id,
      adminUsername: admin?.username,
      action: 'STOP_DELETE',
      entityType: 'stop',
      entityId: id,
      details: { permanent: true },
      req
    });
    return {
      success: true,
      deleted: true,
      permanent: true,
      message: `Stop '${id}' permanently deleted from database.`,
      action: 'deleted',
      deletedStop: delRes.rows[0]
    };
  } else {
    await query('UPDATE stops SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [id]);
    await logAdminActivity({
      adminId: admin?.id,
      adminUsername: admin?.username,
      action: 'STOP_DEACTIVATE',
      entityType: 'stop',
      entityId: id,
      details: { permanent: false },
      req
    });
    return {
      success: true,
      message: `Stop '${id}' has been deactivated.`,
      action: 'deactivated'
    };
  }
}

/**
 * Returns all routes connected to a stop.
 */
export async function getRoutesForStop(id) {
  await getStopById(id, false);

  const departingSql = `
    SELECT r.*, s2.stop_name as destination_name
    FROM routes r
    LEFT JOIN stops s2 ON r.destination_stop_id = s2.id
    WHERE r.source_stop_id = $1
  `;
  const arrivingSql = `
    SELECT r.*, s1.stop_name as source_name
    FROM routes r
    LEFT JOIN stops s1 ON r.source_stop_id = s1.id
    WHERE r.destination_stop_id = $1
  `;
  const intermediateSql = `
    SELECT DISTINCT r.*
    FROM routes r
    JOIN route_stops rs ON r.id = rs.route_id
    WHERE rs.stop_id = $1 AND r.source_stop_id != $1 AND r.destination_stop_id != $1
  `;

  const [depRes, arrRes, intRes] = await Promise.all([
    query(departingSql, [id]),
    query(arrivingSql, [id]),
    query(intermediateSql, [id])
  ]);

  return {
    stop_id: id,
    departing_routes: depRes.rows,
    arriving_routes: arrRes.rows,
    intermediate_routes: intRes.rows
  };
}

// ============================================================================
// 6. BOOTSTRAP & PASSWORD RECOVERY
// ============================================================================

/**
 * Ensures an administrator account exists in the database.
 */
export async function ensureDefaultAdmin() {
  const { username, email, password } = config.admin;
  if (!username || !password) return null;

  const existingCountRes = await query('SELECT COUNT(*) as count FROM admins WHERE is_active = TRUE');
  const count = parseInt(existingCountRes.rows[0].count, 10);

  if (count === 0) {
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    const insertSql = `
      INSERT INTO admins (username, email, password_hash, role, is_active)
      VALUES ($1, $2, $3, 'admin', TRUE)
      ON CONFLICT (username) DO NOTHING
      RETURNING id, username, email, role, created_at
    `;
    const result = await query(insertSql, [username, email, passwordHash]);
    if (result.rows.length > 0) {
      console.log(`👤 [AutoPath] Initial administrator bootstrap complete for: ${username}`);
      return result.rows[0];
    }
  }

  return null;
}

/**
 * Resets an administrator's password.
 */
export async function resetAdminPassword(identifier, newPassword) {
  if (!identifier || !newPassword) {
    throw new ApiError('Identifier (username/email) and new password are required.', 400);
  }

  if (newPassword.length < 6) {
    throw new ApiError('Password must be at least 6 characters long.', 400);
  }

  const findSql = `
    SELECT id, username, email FROM admins
    WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($1)
  `;
  const findRes = await query(findSql, [identifier]);

  if (findRes.rows.length === 0) {
    throw new ApiError(`Administrator '${identifier}' not found in database.`, 404);
  }

  const salt = await bcrypt.genSalt(10);
  const passwordHash = await bcrypt.hash(newPassword, salt);

  const updateSql = `
    UPDATE admins SET
      password_hash = $1,
      is_active = TRUE,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = $2
    RETURNING id, username, email, role, updated_at
  `;

  const updateRes = await query(updateSql, [passwordHash, findRes.rows[0].id]);
  return updateRes.rows[0];
}
