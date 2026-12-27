import crypto from 'crypto';
import { query, transaction } from '../config/database.js';
import { ApiError } from '../middleware/errorMiddleware.js';
import { calculateHaversineDistance } from '../validators/contributionValidator.js';
import { validateCoordinate } from '../validators/routeValidator.js';
import { getRouteById } from './routeService.js';
import { logAdminActivity } from './auditService.js';

/**
 * Normalizes a text string into a URL-friendly slug.
 */
function slugify(text) {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w-]+/g, '')
    .replace(/--+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '');
}

/**
 * Finds an existing stop or creates a new one inside a transaction.
 * Reuses existing stops by exact name or geographic proximity (< 100 meters).
 */
async function findOrCreateStop(client, name, lat, lng, isStand = true, contributedByUserId = null) {
  // 1. Try exact or case-insensitive name match
  const nameRes = await client.query(
    'SELECT * FROM stops WHERE LOWER(stop_name) = LOWER($1) AND is_active = TRUE LIMIT 1',
    [name]
  );
  if (nameRes.rows.length > 0) {
    return nameRes.rows[0];
  }

  // 2. Try geographic proximity match (< 100 meters)
  const nearbyRes = await client.query('SELECT * FROM stops WHERE is_active = TRUE');
  for (const s of nearbyRes.rows) {
    const d = calculateHaversineDistance(lat, lng, parseFloat(s.latitude), parseFloat(s.longitude));
    if (d < 0.10) { // < 100 meters
      return s;
    }
  }

  // 3. Create new stop stand
  let baseId = slugify(name) || 'stop';
  let stopId = baseId;

  // Check collision on stop id
  const idCheck = await client.query('SELECT id FROM stops WHERE id = $1', [stopId]);
  if (idCheck.rows.length > 0) {
    stopId = `${baseId}-${crypto.randomBytes(2).toString('hex')}`;
  }

  const insertSql = `
    INSERT INTO stops (
      id, stop_name, bengali_name, latitude, longitude,
      coords_description, service_span, stand_format, queue_system,
      tier, is_stand, is_active, contributed_by_user_id
    ) VALUES (
      $1, $2, $3, $4, $5,
      $6, $7, $8, $9,
      $10, $11, TRUE, $12
    )
    RETURNING *
  `;

  const newStop = await client.query(insertSql, [
    stopId,
    name,
    name, // Bengali name fallback
    lat,
    lng,
    isStand ? 'Community Contributed Terminal' : 'Community Intermediate Passenger Stoppage',
    '06:00 AM – 10:30 PM',
    isStand ? 'Standard Auto Stand' : 'Intermediate Passenger Stop',
    'Community Regulated',
    isStand ? 'COMMUNITY CONTRIBUTED' : 'INTERMEDIATE STOP',
    Boolean(isStand),
    contributedByUserId || null
  ]);

  return newStop.rows[0];
}

/**
 * Submits a new community auto route contribution.
 * Saves into route_submissions with status 'pending'.
 */
export async function createContribution(validatedData, clientMeta = {}, user = null) {
  const {
    start_name,
    end_name,
    start_latitude,
    start_longitude,
    end_latitude,
    end_longitude,
    route_points,
    route_name,
    description,
    estimated_fare,
    distance_km,
    submitted_by,
    stops,
    is_bidirectional,
    direction
  } = validatedData;

  // 1. Check for duplicate pending submissions
  const pendingSubmissions = await query(
    "SELECT id, start_name, end_name, start_latitude, start_longitude, end_latitude, end_longitude FROM route_submissions WHERE status = 'pending'"
  );

  for (const sub of pendingSubmissions.rows) {
    const startDist = calculateHaversineDistance(
      start_latitude,
      start_longitude,
      parseFloat(sub.start_latitude),
      parseFloat(sub.start_longitude)
    );
    const endDist = calculateHaversineDistance(
      end_latitude,
      end_longitude,
      parseFloat(sub.end_latitude),
      parseFloat(sub.end_longitude)
    );

    // If both start and end are within 150m of a pending submission
    if (startDist < 0.15 && endDist < 0.15) {
      throw new ApiError(
        `A route contribution for this corridor ('${sub.start_name}' to '${sub.end_name}') is already pending administrative review (Submission ID: ${sub.id}).`,
        409
      );
    }
  }

  // 2. Check for existing approved routes on this corridor
  const existingRoutes = await query(`
    SELECT r.id, r.route_name, src.latitude as src_lat, src.longitude as src_lng,
           dest.latitude as dest_lat, dest.longitude as dest_lng
    FROM routes r
    JOIN stops src ON r.source_stop_id = src.id
    JOIN stops dest ON r.destination_stop_id = dest.id
    WHERE r.is_active = TRUE
  `);

  for (const route of existingRoutes.rows) {
    const startDist = calculateHaversineDistance(
      start_latitude,
      start_longitude,
      parseFloat(route.src_lat),
      parseFloat(route.src_lng)
    );
    const endDist = calculateHaversineDistance(
      end_latitude,
      end_longitude,
      parseFloat(route.dest_lat),
      parseFloat(route.dest_lng)
    );

    // If both start and end match an active approved route within 150m
    if (startDist < 0.15 && endDist < 0.15) {
      throw new ApiError(
        `This auto corridor already exists in AutoPath as active route: '${route.route_name}' (ID: ${route.id}).`,
        409
      );
    }
  }

  // 3. Save into route_submissions table
  const submissionId = crypto.randomUUID();

  const isBidirectionalVal = is_bidirectional !== undefined ? Boolean(is_bidirectional) : (direction !== 'one_way');
  const directionVal = direction || (isBidirectionalVal ? 'bidirectional' : 'one_way');

  const metadata = {
    stops: stops || [],
    is_bidirectional: isBidirectionalVal,
    direction: directionVal,
    client_ip: clientMeta.ip || null,
    user_agent: clientMeta.userAgent || null,
    submitted_at: new Date().toISOString()
  };

  const contributedByUserId = user?.id || null;

  const insertSql = `
    INSERT INTO route_submissions (
      id, start_name, end_name, start_latitude, start_longitude,
      end_latitude, end_longitude, route_points, description,
      route_name, estimated_fare, distance_km, submitted_by,
      status, is_bidirectional, direction, contributed_by_user_id, metadata
    ) VALUES (
      $1, $2, $3, $4, $5,
      $6, $7, $8, $9,
      $10, $11, $12, $13,
      'pending', $14, $15, $16, $17
    )
    RETURNING id, start_name, end_name, route_name, status, is_bidirectional, direction, distance_km, contributed_by_user_id, created_at, updated_at
  `;

  const result = await query(insertSql, [
    submissionId,
    start_name,
    end_name,
    start_latitude,
    start_longitude,
    end_latitude,
    end_longitude,
    JSON.stringify(route_points),
    description,
    route_name,
    estimated_fare,
    distance_km,
    submitted_by || (user?.display_name || user?.email || null),
    isBidirectionalVal,
    directionVal,
    contributedByUserId,
    JSON.stringify(metadata)
  ]);

  const row = result.rows[0];

  return {
    submission_id: row.id,
    id: row.id,
    start_name: row.start_name,
    end_name: row.end_name,
    route_name: row.route_name,
    status: row.status,
    is_bidirectional: Boolean(row.is_bidirectional ?? isBidirectionalVal),
    direction: row.direction || directionVal,
    distance_km: parseFloat(row.distance_km),
    contributed_by_user_id: row.contributed_by_user_id || null,
    contributedByUserId: row.contributed_by_user_id || null,
    created_at: row.created_at,
    updated_at: row.updated_at || row.created_at
  };
}

/**
 * Retrieves all contributions with optional status filtering and pagination (Admin only).
 */
export async function getAllContributions({ status = 'all', page = 1, limit = 20, search = '' } = {}) {
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const offset = (pageNum - 1) * limitNum;

  const whereClauses = [];
  const params = [];

  if (status && status !== 'all') {
    params.push(status.toLowerCase());
    whereClauses.push(`s.status = $${params.length}`);
  }

  if (search && search.trim()) {
    params.push(`%${search.trim().toLowerCase()}%`);
    whereClauses.push(`(
      LOWER(s.start_name) LIKE $${params.length} OR
      LOWER(s.end_name) LIKE $${params.length} OR
      LOWER(COALESCE(s.route_name, '')) LIKE $${params.length} OR
      LOWER(COALESCE(s.submitted_by, '')) LIKE $${params.length}
    )`);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  // Get total count
  const countSql = `SELECT COUNT(*) as total FROM route_submissions s ${whereSql}`;
  const countRes = await query(countSql, params);
  const total = parseInt(countRes.rows[0].total, 10);

  // Status breakdown counts
  const statsRes = await query(`
    SELECT
      COUNT(*) FILTER (WHERE status = 'pending') as pending_count,
      COUNT(*) FILTER (WHERE status = 'approved') as approved_count,
      COUNT(*) FILTER (WHERE status = 'rejected') as rejected_count,
      COUNT(*) as total_count
    FROM route_submissions
  `);

  // Fetch paginated rows
  params.push(limitNum);
  const limitIndex = params.length;
  params.push(offset);
  const offsetIndex = params.length;

  const listSql = `
    SELECT 
      s.*,
      a.username as reviewer_username,
      a.email as reviewer_email
    FROM route_submissions s
    LEFT JOIN admins a ON s.reviewed_by = a.id
    ${whereSql}
    ORDER BY s.created_at DESC
    LIMIT $${limitIndex} OFFSET $${offsetIndex}
  `;

  const result = await query(listSql, params);

  const formatted = result.rows.map(row => {
    let pts = row.route_points;
    if (typeof pts === 'string') {
      try { pts = JSON.parse(pts); } catch (e) { pts = []; }
    }
    return {
      id: row.id,
      start_name: row.start_name,
      end_name: row.end_name,
      start_latitude: parseFloat(row.start_latitude),
      start_longitude: parseFloat(row.start_longitude),
      end_latitude: parseFloat(row.end_latitude),
      end_longitude: parseFloat(row.end_longitude),
      route_points: pts,
      points_count: Array.isArray(pts) ? pts.length : 0,
      route_name: row.route_name,
      description: row.description,
      estimated_fare: row.estimated_fare,
      distance_km: parseFloat(row.distance_km || 0),
      submitted_by: row.submitted_by,
      status: row.status,
      verification_notes: row.verification_notes,
      approved_route_id: row.approved_route_id,
      contributed_by_user_id: row.contributed_by_user_id || null,
      contributedByUserId: row.contributed_by_user_id || null,
      created_at: row.created_at,
      updated_at: row.updated_at || row.created_at,
      reviewed_at: row.reviewed_at,
      reviewed_by: row.reviewed_by ? {
        id: row.reviewed_by,
        username: row.reviewer_username,
        email: row.reviewer_email
      } : null
    };
  });

  return {
    submissions: formatted,
    pagination: {
      total,
      page: pageNum,
      limit: limitNum,
      pages: Math.ceil(total / limitNum)
    },
    counts: {
      pending: parseInt(statsRes.rows[0].pending_count, 10),
      approved: parseInt(statsRes.rows[0].approved_count, 10),
      rejected: parseInt(statsRes.rows[0].rejected_count, 10),
      total: parseInt(statsRes.rows[0].total_count, 10)
    }
  };
}

/**
 * Retrieves a single contribution by ID with full details.
 */
export async function getContributionById(id) {
  const sql = `
    SELECT 
      s.*,
      a.username as reviewer_username,
      a.email as reviewer_email
    FROM route_submissions s
    LEFT JOIN admins a ON s.reviewed_by = a.id
    WHERE s.id = $1
  `;
  const result = await query(sql, [id]);

  if (result.rows.length === 0) {
    throw new ApiError(`Route submission with ID '${id}' not found.`, 404);
  }

  const row = result.rows[0];
  let pts = row.route_points;
  if (typeof pts === 'string') {
    try { pts = JSON.parse(pts); } catch (e) { pts = []; }
  }

  return {
    id: row.id,
    start_name: row.start_name,
    end_name: row.end_name,
    start_latitude: parseFloat(row.start_latitude),
    start_longitude: parseFloat(row.start_longitude),
    end_latitude: parseFloat(row.end_latitude),
    end_longitude: parseFloat(row.end_longitude),
    route_points: pts,
    points_count: Array.isArray(pts) ? pts.length : 0,
    route_name: row.route_name,
    description: row.description,
    estimated_fare: row.estimated_fare,
    distance_km: parseFloat(row.distance_km || 0),
    submitted_by: row.submitted_by,
    is_bidirectional: row.is_bidirectional !== undefined ? Boolean(row.is_bidirectional) : (row.direction ? row.direction !== 'one_way' : true),
    direction: row.direction || (row.is_bidirectional === false ? 'one_way' : 'bidirectional'),
    status: row.status,
    verification_notes: row.verification_notes,
    approved_route_id: row.approved_route_id,
    contributed_by_user_id: row.contributed_by_user_id || null,
    contributedByUserId: row.contributed_by_user_id || null,
    metadata: row.metadata,
    created_at: row.created_at,
    updated_at: row.updated_at || row.created_at,
    reviewed_at: row.reviewed_at,
    reviewed_by: row.reviewed_by ? {
      id: row.reviewed_by,
      username: row.reviewer_username,
      email: row.reviewer_email
    } : null
  };
}

/**
 * Updates a pending contribution prior to administrative approval.
 */
export async function updateContribution(id, updateData, admin = null, req = null) {
  const subRes = await query('SELECT * FROM route_submissions WHERE id = $1', [id]);
  if (subRes.rows.length === 0) {
    throw new ApiError(`Route submission with ID '${id}' not found.`, 404);
  }

  const sub = subRes.rows[0];
  if (sub.status !== 'pending') {
    throw new ApiError(`Cannot edit submission '${id}' because it has already been reviewed with status '${sub.status}'.`, 400);
  }

  const startName = updateData.start_name || sub.start_name;
  const endName = updateData.end_name || sub.end_name;
  const startLat = updateData.start_latitude !== undefined ? parseFloat(updateData.start_latitude) : sub.start_latitude;
  const startLng = updateData.start_longitude !== undefined ? parseFloat(updateData.start_longitude) : sub.start_longitude;
  const endLat = updateData.end_latitude !== undefined ? parseFloat(updateData.end_latitude) : sub.end_latitude;
  const endLng = updateData.end_longitude !== undefined ? parseFloat(updateData.end_longitude) : sub.end_longitude;
  const routeName = updateData.route_name !== undefined ? updateData.route_name : sub.route_name;
  const description = updateData.description !== undefined ? updateData.description : sub.description;
  const estimatedFare = updateData.estimated_fare !== undefined ? updateData.estimated_fare : sub.estimated_fare;
  const distanceKm = updateData.distance_km !== undefined ? parseFloat(updateData.distance_km) : sub.distance_km;
  const routePoints = updateData.route_points ? (typeof updateData.route_points === 'string' ? updateData.route_points : JSON.stringify(updateData.route_points)) : (typeof sub.route_points === 'string' ? sub.route_points : JSON.stringify(sub.route_points));
  const metadata = updateData.metadata ? (typeof updateData.metadata === 'string' ? updateData.metadata : JSON.stringify(updateData.metadata)) : (typeof sub.metadata === 'string' ? sub.metadata : JSON.stringify(sub.metadata));

  const updateSql = `
    UPDATE route_submissions SET
      start_name = $1,
      end_name = $2,
      start_latitude = $3,
      start_longitude = $4,
      end_latitude = $5,
      end_longitude = $6,
      route_name = $7,
      description = $8,
      estimated_fare = $9,
      distance_km = $10,
      route_points = $11,
      metadata = $12
    WHERE id = $13
    RETURNING *
  `;

  await query(updateSql, [
    startName, endName, startLat, startLng, endLat, endLng,
    routeName, description, estimatedFare, distanceKm,
    routePoints, metadata, id
  ]);

  await query('UPDATE route_submissions SET updated_at = CURRENT_TIMESTAMP WHERE id = $1', [id]);

  await logAdminActivity({
    adminId: admin?.id,
    adminUsername: admin?.username,
    action: 'CONTRIBUTION_UPDATE',
    entityType: 'contribution',
    entityId: id,
    details: { updatedFields: Object.keys(updateData) },
    req
  });

  return getContributionById(id);
}

/**
 * Updates a pending contribution submitted through the public Contribute endpoint.
 * Enforces ownership checks:
 * - If a submission belongs to a user, only that user (or an admin) may update it.
 * - Anonymous submissions may be updated when REQUIRE_AUTH_FOR_CONTRIBUTIONS=false,
 *   or claimed by the signed-in user updating them.
 * - Never allows spoofing status, reviewed_by, reviewed_at, or contributed_by_user_id.
 */
export async function updateUserContribution(id, updateData = {}, user = null) {
  const subRes = await query('SELECT * FROM route_submissions WHERE id = $1', [id]);
  if (subRes.rows.length === 0) {
    throw new ApiError(`Route submission with ID '${id}' not found.`, 404);
  }

  const sub = subRes.rows[0];
  if (sub.status !== 'pending') {
    throw new ApiError(
      `Cannot edit submission '${id}' because it has already been reviewed with status '${sub.status}'.`,
      400
    );
  }

  // Protect user-owned submissions from anonymous or cross-user edits
  if (sub.contributed_by_user_id) {
    if (!user) {
      throw new ApiError('Please sign in with Google before contributing.', 401, null, 'AUTH_REQUIRED_FOR_CONTRIBUTIONS');
    }
    if (sub.contributed_by_user_id !== user.id && user.role !== 'admin') {
      throw new ApiError('You do not have permission to update another user\'s contribution.', 403);
    }
  }

  const startName = typeof updateData.start_name === 'string' && updateData.start_name.trim()
    ? updateData.start_name.trim()
    : sub.start_name;
  const endName = typeof updateData.end_name === 'string' && updateData.end_name.trim()
    ? updateData.end_name.trim()
    : sub.end_name;

  const startLat = updateData.start_latitude !== undefined ? updateData.start_latitude : sub.start_latitude;
  const startLng = updateData.start_longitude !== undefined ? updateData.start_longitude : sub.start_longitude;
  const endLat = updateData.end_latitude !== undefined ? updateData.end_latitude : sub.end_latitude;
  const endLng = updateData.end_longitude !== undefined ? updateData.end_longitude : sub.end_longitude;

  const validStart = validateCoordinate(startLat, startLng, 'Start stop');
  const validEnd = validateCoordinate(endLat, endLng, 'End stop');

  let routePoints = sub.route_points;
  if (updateData.route_points !== undefined) {
    if (!Array.isArray(updateData.route_points) || updateData.route_points.length < 2) {
      throw new ApiError('route_points must be an array with at least 2 coordinate points.', 400);
    }
    routePoints = updateData.route_points.map((pt, idx) => {
      const lat = Array.isArray(pt) ? pt[0] : (pt.latitude ?? pt.lat);
      const lng = Array.isArray(pt) ? pt[1] : (pt.longitude ?? pt.lng ?? pt.lon);
      const valid = validateCoordinate(lat, lng, `Route point #${idx + 1}`);
      return typeof pt === 'object' && pt !== null && !Array.isArray(pt)
        ? { ...pt, latitude: valid.latitude, longitude: valid.longitude, sequence: pt.sequence ?? idx + 1 }
        : { latitude: valid.latitude, longitude: valid.longitude, sequence: idx + 1 };
    });
  }

  const routeName = updateData.route_name !== undefined ? updateData.route_name : sub.route_name;
  const description = updateData.description !== undefined ? updateData.description : sub.description;
  const estimatedFare = updateData.estimated_fare !== undefined ? updateData.estimated_fare : sub.estimated_fare;
  const distanceKm = updateData.distance_km !== undefined ? parseFloat(updateData.distance_km) : sub.distance_km;
  const contributedByUserId = sub.contributed_by_user_id || user?.id || null;

  const updateSql = `
    UPDATE route_submissions SET
      start_name = $1,
      end_name = $2,
      start_latitude = $3,
      start_longitude = $4,
      end_latitude = $5,
      end_longitude = $6,
      route_name = $7,
      description = $8,
      estimated_fare = $9,
      distance_km = $10,
      route_points = $11,
      contributed_by_user_id = $12,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = $13
    RETURNING *
  `;

  await query(updateSql, [
    startName,
    endName,
    validStart.latitude,
    validStart.longitude,
    validEnd.latitude,
    validEnd.longitude,
    routeName,
    description,
    estimatedFare,
    distanceKm,
    typeof routePoints === 'string' ? routePoints : JSON.stringify(routePoints),
    contributedByUserId,
    id
  ]);

  return getContributionById(id);
}

/**
 * Approves a contribution and transactionally publishes it into production route tables.
 * 1. Checks submission state (prevents double approval).
 * 2. Resolves or creates stops.
 * 3. Inserts or updates routes table.
 * 4. Inserts ordered coordinates into route_points.
 * 5. Creates route_stops.
 * 6. Updates submission to status='approved'.
 * 7. Commits or rolls back completely.
 */
export async function approveContribution(id, adminId, verificationNotes = '', req = null) {
  let createdRouteId = null;
  let updatedSubmission = null;

  await transaction(async (client) => {
    // 1. Retrieve pending submission
    const subRes = await client.query('SELECT * FROM route_submissions WHERE id = $1 FOR UPDATE', [id]);
    if (subRes.rows.length === 0) {
      throw new ApiError(`Route submission with ID '${id}' not found.`, 404);
    }

    const sub = subRes.rows[0];

    // Prevent repeated approval or rejection
    if (sub.status !== 'pending') {
      throw new ApiError(
        `Submission '${id}' has already been reviewed with status '${sub.status}'. Repeated approval is not permitted.`,
        400
      );
    }

    // 2. Parse ordered points
    let points = sub.route_points;
    if (typeof points === 'string') {
      try { points = JSON.parse(points); } catch (e) { points = []; }
    }

    if (!Array.isArray(points) || points.length < 2) {
      throw new ApiError(`Submission contains invalid or insufficient route points (${points?.length || 0} points).`, 400);
    }

    // 3. Resolve or create starting and destination stops
    const startLat = parseFloat(sub.start_latitude);
    const startLng = parseFloat(sub.start_longitude);
    const endLat = parseFloat(sub.end_latitude);
    const endLng = parseFloat(sub.end_longitude);

    const contributorUserId = sub.contributed_by_user_id || null;
    const sourceStop = await findOrCreateStop(client, sub.start_name, startLat, startLng, true, contributorUserId);
    const destStop = await findOrCreateStop(client, sub.end_name, endLat, endLng, true, contributorUserId);

    // 4. Determine route ID: check if this modifies an existing route or is brand new
    let routeId = null;
    let isModification = false;
    const targetRouteId = sub.metadata?.target_route_id;

    if (targetRouteId) {
      const targetCheck = await client.query('SELECT id FROM routes WHERE id = $1', [targetRouteId]);
      if (targetCheck.rows.length > 0) {
        routeId = targetRouteId;
        isModification = true;
      }
    }

    if (!routeId) {
      const baseSlug = `${sourceStop.id}-${destStop.id}`.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      routeId = baseSlug;

      // Check collision on route id
      const checkRoute = await client.query('SELECT id FROM routes WHERE id = $1', [routeId]);
      if (checkRoute.rows.length > 0) {
        routeId = `${baseSlug}-${crypto.randomBytes(2).toString('hex')}`;
      }
    }

    // 5. Calculate travel and fare metrics
    const distanceKm = parseFloat(sub.distance_km) || 4.0;
    const estTravelMin = Math.max(10, Math.round(distanceKm * 3.5));
    const estTravel = `${Math.max(8, estTravelMin - 3)}-${estTravelMin + 4}m`;
    const distanceStr = `~${distanceKm.toFixed(1)} km`;

    // Fare calculation
    let fareRange = sub.estimated_fare;
    let fareFixed = sub.estimated_fare ? `${sub.estimated_fare} Fixed` : '₹15 Fixed';
    if (!fareRange) {
      if (distanceKm <= 3.0) {
        fareRange = '₹12 - ₹15';
        fareFixed = '₹15 Fixed';
      } else if (distanceKm <= 6.0) {
        fareRange = '₹15 - ₹20';
        fareFixed = '₹18 Fixed';
      } else {
        fareRange = '₹20 - ₹28';
        fareFixed = '₹25 Fixed';
      }
    }

    const routeName = sub.route_name || `${sub.start_name} – ${sub.end_name}`;
    const isBidirectional = sub.is_bidirectional !== undefined
      ? Boolean(sub.is_bidirectional)
      : (sub.direction ? sub.direction !== 'one_way' : true);

    // 6. Insert or Update route record
    if (isModification) {
      const updateRouteSql = `
        UPDATE routes SET
          route_name = $1,
          fare_range = $2,
          fare_fixed = $3,
          distance = $4,
          distance_km = $5,
          est_travel = $6,
          est_travel_min = $7,
          description = $8,
          is_active = TRUE,
          is_bidirectional = $9,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = $10
      `;
      await client.query(updateRouteSql, [
        routeName, fareRange, fareFixed, distanceStr, distanceKm,
        estTravel, estTravelMin, sub.description || '', isBidirectional, routeId
      ]);
      // Remove old route points and route stops
      await client.query('DELETE FROM route_points WHERE route_id = $1', [routeId]);
      await client.query('DELETE FROM route_stops WHERE route_id = $1', [routeId]);
    } else {
      const insertRouteSql = `
        INSERT INTO routes (
          id, route_code, route_code_alt, route_name, subtitle,
          bengali_name, bengali_subtitle, hindi_name,
          source_stop_id, destination_stop_id,
          fare_range, fare_fixed, govt_share_fare, fare_type,
          distance, distance_km, est_travel, est_travel_min,
          queue_freq, is_direct, is_recommended, route_type,
          category, status, notes, description, is_active, is_bidirectional, contributed_by_user_id
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8,
          $9, $10,
          $11, $12, $13, $14,
          $15, $16, $17, $18,
          $19, $20, $21, $22,
          $23, $24, $25, $26, TRUE, $27, $28
        )
      `;

      await client.query(insertRouteSql, [
        routeId,
        'AK-COMMUNITY',
        'COMMUNITY',
        routeName,
        `Via ${sub.start_name} & ${sub.end_name}`,
        routeName,
        '',
        '',
        sourceStop.id,
        destStop.id,
        fareRange,
        fareFixed,
        '',
        'Per Seat Share',
        distanceStr,
        distanceKm,
        estTravel,
        estTravelMin,
        '3-5 min',
        true,
        false,
        'direct',
        'Community Route',
        'Active Queue Now',
        sub.description || 'Community verified auto corridor',
        sub.description || 'Community submitted auto route',
        isBidirectional,
        contributorUserId
      ]);
    }

    // 7. Insert ordered coordinate points into route_points (road geometry)
    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      const seq = i + 1; // Strict sequential sequence
      await client.query(`
        INSERT INTO route_points (route_id, sequence_number, latitude, longitude)
        VALUES ($1, $2, $3, $4)
      `, [routeId, seq, pt.latitude, pt.longitude]);
    }

    // 8. Create corresponding route-stop relationships
    // Order 1: Origin Terminal Stop
    await client.query(`
      INSERT INTO route_stops (
        route_id, stop_id, stop_name, bengali_name, order_index,
        latitude, longitude, distance, dist_km, badge, subtext, is_stand
      ) VALUES ($1, $2, $3, $4, 1, $5, $6, '0 km', 0.00, 'ORIGIN', 'Origin Stand', TRUE)
    `, [routeId, sourceStop.id, sourceStop.stop_name, sourceStop.bengali_name || sourceStop.stop_name, startLat, startLng]);

    // Order 2..N: Extract intermediate passenger stoppages
    // Geometry points without is_intermediate_stoppage remain in route_points only
    let orderIndex = 2;
    const intermediateStopIds = [];

    // Collect named intermediate points from route_points
    const intermediatePoints = points.filter(p => Boolean(p.is_intermediate_stoppage) && Boolean(p.stoppage_name || p.name));
    const metaStops = sub.metadata?.stops || [];

    const intermediateStopsToProcess = intermediatePoints.length > 0
      ? intermediatePoints.map(p => ({
          name: (p.stoppage_name || p.name).trim(),
          lat: p.latitude,
          lng: p.longitude,
          isStand: false
        }))
      : (Array.isArray(metaStops) ? metaStops.map(s => ({
          name: s.name || s.stop_name,
          lat: s.latitude ?? s.lat,
          lng: s.longitude ?? s.lng,
          isStand: Boolean(s.isStand ?? s.is_stand)
        })) : []);

    for (const s of intermediateStopsToProcess) {
      if (s.name && s.lat && s.lng) {
        // Resolve or create stop in the stops registry
        const intermediateStop = await findOrCreateStop(client, s.name, s.lat, s.lng, Boolean(s.isStand), contributorUserId);
        intermediateStopIds.push(intermediateStop.id);

        const stopDistKm = calculateHaversineDistance(startLat, startLng, s.lat, s.lng);
        const stopDistStr = `~${stopDistKm.toFixed(1)} km`;

        await client.query(`
          INSERT INTO route_stops (
            route_id, stop_id, stop_name, bengali_name, order_index,
            latitude, longitude, distance, dist_km, badge, subtext, is_stand
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        `, [
          routeId,
          intermediateStop.id,
          intermediateStop.stop_name,
          intermediateStop.bengali_name || intermediateStop.stop_name,
          orderIndex++,
          s.lat,
          s.lng,
          stopDistStr,
          parseFloat(stopDistKm.toFixed(2)),
          'STOP',
          'Intermediate Stoppage',
          Boolean(intermediateStop.is_stand)
        ]);
      }
    }

    // Final Order: Destination Terminal Stop
    await client.query(`
      INSERT INTO route_stops (
        route_id, stop_id, stop_name, bengali_name, order_index,
        latitude, longitude, distance, dist_km, badge, subtext, is_stand
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'DESTINATION', 'Destination Stand', TRUE)
    `, [
      routeId,
      destStop.id,
      destStop.stop_name,
      destStop.bengali_name || destStop.stop_name,
      orderIndex,
      endLat,
      endLng,
      distanceStr,
      distanceKm
    ]);

    // 9. Update submission status to 'approved'
    const notes = verificationNotes.trim() || 'Approved and published to production route catalog.';
    const updateSubSql = `
      UPDATE route_submissions SET
        status = 'approved',
        reviewed_at = CURRENT_TIMESTAMP,
        reviewed_by = $1,
        verification_notes = $2,
        approved_route_id = $3,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $4
      RETURNING *
    `;
    const updatedSubRes = await client.query(updateSubSql, [adminId, notes, routeId, id]);

    // 10. Update active lines count for origin, destination, and all intermediate stops
    const allAffectedStopIds = [...new Set([sourceStop.id, destStop.id, ...intermediateStopIds])];
    for (const sId of allAffectedStopIds) {
      const countRes = await client.query(`
        SELECT COUNT(DISTINCT route_id) as cnt
        FROM (
          SELECT id AS route_id FROM routes WHERE is_active = TRUE AND (source_stop_id = $1 OR destination_stop_id = $1)
          UNION ALL
          SELECT rs.route_id FROM route_stops rs JOIN routes r ON rs.route_id = r.id WHERE r.is_active = TRUE AND rs.stop_id = $1
        ) conns
      `, [sId]);
      const cnt = parseInt(countRes.rows[0]?.cnt || 0, 10);
      await client.query(`
        UPDATE stops
        SET active_lines_count = $1, updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
      `, [cnt, sId]);
    }

    createdRouteId = routeId;
    updatedSubmission = updatedSubRes.rows[0];
  });

  // Fetch the full published route AFTER the transaction has successfully COMMITTED
  const publishedRoute = await getRouteById(createdRouteId);

  await logAdminActivity({
    adminId,
    action: 'CONTRIBUTION_APPROVE',
    entityType: 'contribution',
    entityId: id,
    details: { approvedRouteId: createdRouteId },
    req
  });

  return {
    submission: updatedSubmission,
    published_route: publishedRoute,
    route: publishedRoute
  };
}

/**
 * Rejects a contribution (Admin only).
 * Records rejection reason without inserting into production tables.
 */
export async function rejectContribution(id, adminId, reason = '', req = null) {
  // 1. Retrieve submission
  const subRes = await query('SELECT * FROM route_submissions WHERE id = $1', [id]);
  if (subRes.rows.length === 0) {
    throw new ApiError(`Route submission with ID '${id}' not found.`, 404);
  }

  const sub = subRes.rows[0];

  // Prevent repeated rejection or modifying already approved
  if (sub.status !== 'pending') {
    throw new ApiError(
      `Submission '${id}' has already been reviewed with status '${sub.status}'.`,
      400
    );
  }

  const notes = reason.trim() || 'Contribution rejected after administrative review.';

  const updateSql = `
    UPDATE route_submissions SET
      status = 'rejected',
      reviewed_at = CURRENT_TIMESTAMP,
      reviewed_by = $1,
      verification_notes = $2,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = $3
    RETURNING *
  `;

  const result = await query(updateSql, [adminId, notes, id]);

  await logAdminActivity({
    adminId,
    action: 'CONTRIBUTION_REJECT',
    entityType: 'contribution',
    entityId: id,
    details: { reason: notes },
    req
  });

  return result.rows[0];
}
