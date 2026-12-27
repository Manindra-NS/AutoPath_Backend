import { query } from '../config/database.js';
import { ApiError } from '../middleware/errorMiddleware.js';

/**
 * Formats a raw database row into a frontend-ready Stop object.
 */
export function formatStopRow(row) {
  if (!row) return null;
  const lat = parseFloat(row.latitude);
  const lng = parseFloat(row.longitude);

  return {
    id: row.id,
    name: row.stop_name,
    stopName: row.stop_name,
    bengaliName: row.bengali_name || row.stop_name,
    hindiName: row.hindi_name || '',
    fullName: row.full_name || `${row.stop_name} Auto Stand`,
    fullBengaliName: row.full_bengali_name || `${row.bengali_name || row.stop_name} অটো স্ট্যান্ড`,
    latitude: lat,
    longitude: lng,
    coordinates: [lat, lng],
    coordsDescription: row.coords_description || '',
    serviceSpan: row.service_span || '05:30 AM – Midnight',
    standFormat: row.stand_format || 'Auto Stand',
    queueSystem: row.queue_system || 'Union Regulated',
    tier: row.tier || 'ACTIVE AUTO HUB',
    activeLinesCount: row.active_lines_count || 0,
    hasLiveDispatch: Boolean(row.has_live_dispatch),
    tagline: row.tagline || '',
    taglineBengali: row.tagline_bengali || '',
    directRoutesCount: row.direct_routes_count ? parseInt(row.direct_routes_count, 10) : (row.active_lines_count || 0),
    landmarks: Array.isArray(row.landmarks) ? row.landmarks : (typeof row.landmarks === 'string' ? JSON.parse(row.landmarks) : []),
    isStand: Boolean(row.is_stand),
    isActive: Boolean(row.is_active),
    contributedByUserId: row.contributed_by_user_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Retrieves all active auto stands and stops for the public Interactive Map.
 * 
 * MAIN REQUIREMENT - Automatic Orphan Stoppage Detection:
 * A stoppage appears on the public Interactive Map ONLY if it is associated with
 * at least one active and approved auto route (as source_stop_id, destination_stop_id,
 * or intermediate stop in route_stops).
 * 
 * Uses DISTINCT logic so shared stands never produce duplicate map markers.
 */
export async function getAllStops(filter = {}) {
  let sql = `
    SELECT DISTINCT s.*
    FROM stops s
    WHERE s.is_active = TRUE
      AND (
        s.id IN (SELECT source_stop_id FROM routes WHERE is_active = TRUE)
        OR s.id IN (SELECT destination_stop_id FROM routes WHERE is_active = TRUE)
        OR s.id IN (
          SELECT rs.stop_id
          FROM route_stops rs
          JOIN routes r ON rs.route_id = r.id
          WHERE r.is_active = TRUE AND rs.stop_id IS NOT NULL
        )
      )
  `;
  const params = [];

  if (filter.isStand !== undefined) {
    params.push(Boolean(filter.isStand));
    sql += ` AND s.is_stand = $${params.length}`;
  }

  sql += ` ORDER BY s.stop_name ASC`;

  const result = await query(sql, params);

  // Retrieve route counts for each stop cleanly across all connected active routes
  const countsRes = await query(`
    SELECT stop_id, COUNT(DISTINCT route_id) as cnt
    FROM (
      SELECT source_stop_id AS stop_id, id AS route_id FROM routes WHERE is_active = TRUE
      UNION ALL
      SELECT destination_stop_id AS stop_id, id AS route_id FROM routes WHERE is_active = TRUE
      UNION ALL
      SELECT rs.stop_id, r.id AS route_id FROM route_stops rs JOIN routes r ON rs.route_id = r.id WHERE r.is_active = TRUE AND rs.stop_id IS NOT NULL
    ) active_conns
    GROUP BY stop_id
  `);
  const countsMap = {};
  countsRes.rows.forEach(c => {
    countsMap[c.stop_id] = parseInt(c.cnt, 10);
  });

  return result.rows.map(r => {
    const activeCount = countsMap[r.id] !== undefined ? countsMap[r.id] : 0;
    r.direct_routes_count = activeCount;
    r.active_lines_count = activeCount;
    return formatStopRow(r);
  });
}

/**
 * Retrieves a single stop by its ID.
 * When requireActiveRoutes is true (default for public map API),
 * returns 404 if the stop has 0 active routes (orphan stoppage).
 */
export async function getStopById(id, requireActiveRoutes = true) {
  const sql = requireActiveRoutes
    ? `SELECT * FROM stops WHERE id = $1 AND is_active = TRUE`
    : `SELECT * FROM stops WHERE id = $1`;
  const result = await query(sql, [id]);
  if (result.rows.length === 0) {
    throw new ApiError(`Auto stop with ID '${id}' not found.`, 404);
  }

  const countsRes = await query(`
    SELECT COUNT(DISTINCT route_id) as cnt
    FROM (
      SELECT id AS route_id FROM routes WHERE is_active = TRUE AND (source_stop_id = $1 OR destination_stop_id = $1)
      UNION ALL
      SELECT rs.route_id FROM route_stops rs JOIN routes r ON rs.route_id = r.id WHERE r.is_active = TRUE AND rs.stop_id = $1
    ) conns
  `, [id]);
  const activeCount = parseInt(countsRes.rows[0]?.cnt || 0, 10);

  if (requireActiveRoutes && activeCount === 0) {
    throw new ApiError(`Auto stop with ID '${id}' is an orphan stoppage not currently visible on the public map.`, 404);
  }

  const row = result.rows[0];
  row.direct_routes_count = activeCount;
  row.active_lines_count = activeCount;

  return formatStopRow(row);
}

/**
 * Retrieves all active routes originating from (or connected to) a specific stop.
 * For bidirectional routes:
 * - Origin stand receives the forward corridor
 * - Destination stand receives the reverse corridor with reversed geometry
 * - Intermediate stops receive journeys in both operating directions
 */
export async function getRoutesByStopId(stopId) {
  // Check stop existence
  await getStopById(stopId, false);

  const sql = `
    SELECT 
      r.*,
      src.stop_name as source_name,
      src.bengali_name as source_bengali_name,
      src.latitude as source_latitude,
      src.longitude as source_longitude,
      src.coords_description as source_coords_description,
      dest.stop_name as destination_name,
      dest.bengali_name as destination_bengali_name,
      dest.latitude as destination_latitude,
      dest.longitude as destination_longitude,
      dest.coords_description as destination_coords_description
    FROM routes r
    JOIN stops src ON r.source_stop_id = src.id
    JOIN stops dest ON r.destination_stop_id = dest.id
    WHERE r.is_active = TRUE 
      AND src.is_active = TRUE 
      AND dest.is_active = TRUE 
      AND (
        r.source_stop_id = $1
        OR (r.destination_stop_id = $1 AND (r.is_bidirectional IS NULL OR r.is_bidirectional = TRUE))
        OR r.id IN (SELECT route_id FROM route_stops WHERE stop_id = $1)
      )
    ORDER BY r.route_name ASC
  `;
  const result = await query(sql, [stopId]);

  // Fetch points and stops for each route
  const routeIds = result.rows.map(r => r.id);
  let pointsByRoute = {};
  let stopsByRoute = {};

  if (routeIds.length > 0) {
    const pointsRes = await query(`
      SELECT route_id, latitude, longitude, sequence_number
      FROM route_points
      WHERE route_id = ANY($1)
      ORDER BY route_id, sequence_number ASC
    `, [routeIds]);

    pointsRes.rows.forEach(p => {
      if (!pointsByRoute[p.route_id]) {
        pointsByRoute[p.route_id] = [];
      }
      pointsByRoute[p.route_id].push([parseFloat(p.latitude), parseFloat(p.longitude)]);
    });

    const stopsRes = await query(`
      SELECT *
      FROM route_stops
      WHERE route_id = ANY($1)
      ORDER BY route_id, order_index ASC
    `, [routeIds]);

    stopsRes.rows.forEach(s => {
      if (!stopsByRoute[s.route_id]) {
        stopsByRoute[s.route_id] = [];
      }
      stopsByRoute[s.route_id].push({
        id: s.stop_id || `stop-${s.order_index}`,
        name: s.stop_name,
        bengaliName: s.bengali_name || s.stop_name,
        order: s.order_index,
        coordinates: [parseFloat(s.latitude), parseFloat(s.longitude)],
        distance: s.distance,
        isStand: Boolean(s.is_stand)
      });
    });
  }

  const outputRoutes = [];

  for (const row of result.rows) {
    const isBidi = row.is_bidirectional !== undefined ? Boolean(row.is_bidirectional) : true;
    const coords = pointsByRoute[row.id] || [];
    const pathCoords = coords.length >= 2 
      ? coords 
      : [[parseFloat(row.source_latitude), parseFloat(row.source_longitude)], [parseFloat(row.destination_latitude), parseFloat(row.destination_longitude)]];
    const baseStops = stopsByRoute[row.id] || [];

    const isSource = row.source_stop_id === stopId;
    const isDest = row.destination_stop_id === stopId;
    const isIntermediate = !isSource && !isDest;

    // Forward journey
    const forwardJourney = {
      id: row.id,
      code: row.route_code || 'AK-AUTO',
      codeAlt: row.route_code_alt || '',
      name: row.route_name,
      subtitle: row.subtitle || '',
      bengaliName: row.bengali_name || row.route_name,
      bengaliSubtitle: row.bengali_subtitle || '',
      hindiName: row.hindi_name || '',
      originStandId: row.source_stop_id,
      destinationStandId: row.destination_stop_id,
      source: {
        id: row.source_stop_id,
        name: row.source_name,
        bengaliName: row.source_bengali_name,
        latitude: parseFloat(row.source_latitude),
        longitude: parseFloat(row.source_longitude),
        coordinates: [parseFloat(row.source_latitude), parseFloat(row.source_longitude)]
      },
      destination: {
        id: row.destination_stop_id,
        name: row.destination_name,
        bengaliName: row.destination_bengali_name,
        latitude: parseFloat(row.destination_latitude),
        longitude: parseFloat(row.destination_longitude),
        coordinates: [parseFloat(row.destination_latitude), parseFloat(row.destination_longitude)]
      },
      fareRange: row.fare_range || '₹12 - ₹15',
      fareFixed: row.fare_fixed || '₹15 Fixed',
      govtShareFare: row.govt_share_fare || '',
      fareType: row.fare_type || 'Per Seat Share',
      distance: row.distance || '~4.0 km',
      distanceKm: parseFloat(row.distance_km || 4.0),
      estTravel: row.est_travel || '15-20m',
      estTravelMin: parseInt(row.est_travel_min || 18, 10),
      queueFreq: row.queue_freq || '2-4 min',
      isDirect: Boolean(row.is_direct),
      isRecommended: Boolean(row.is_recommended),
      isBidirectional: isBidi,
      direction: 'forward',
      isReverse: false,
      routeType: row.route_type || 'direct',
      category: row.category || '',
      status: row.status || 'Active Queue Now',
      notes: row.notes || '',
      stops: baseStops,
      pathCoordinates: pathCoords,
      hasValidGeometry: pathCoords.length >= 2
    };

    // Reverse journey
    let revName = `${row.destination_name} – ${row.source_name}`;
    if (row.route_name.includes(' ⇄ ')) {
      revName = `${row.destination_name} ⇄ ${row.source_name}`;
    }
    let revBengaliName = `${row.destination_bengali_name || row.destination_name} – ${row.source_bengali_name || row.source_name}`;
    if (row.bengali_name && row.bengali_name.includes(' ⇄ ')) {
      revBengaliName = `${row.destination_bengali_name || row.destination_name} ⇄ ${row.source_bengali_name || row.source_name}`;
    }

    const revPathCoords = [...pathCoords].reverse();
    const revStops = [...baseStops].reverse().map((s, idx) => ({ ...s, order: idx + 1 }));

    const reverseJourney = {
      id: `${row.id}-reverse`,
      canonicalRouteId: row.id,
      code: row.route_code ? `${row.route_code}-R` : 'AK-AUTO-R',
      codeAlt: row.route_code_alt ? `${row.route_code_alt}-R` : '',
      name: revName,
      subtitle: row.subtitle ? `Return via ${row.destination_name} & ${row.source_name}` : '',
      bengaliName: revBengaliName,
      bengaliSubtitle: '',
      hindiName: row.hindi_name || '',
      originStandId: row.destination_stop_id,
      destinationStandId: row.source_stop_id,
      source: {
        id: row.destination_stop_id,
        name: row.destination_name,
        bengaliName: row.destination_bengali_name,
        latitude: parseFloat(row.destination_latitude),
        longitude: parseFloat(row.destination_longitude),
        coordinates: [parseFloat(row.destination_latitude), parseFloat(row.destination_longitude)]
      },
      destination: {
        id: row.source_stop_id,
        name: row.source_name,
        bengaliName: row.source_bengali_name,
        latitude: parseFloat(row.source_latitude),
        longitude: parseFloat(row.source_longitude),
        coordinates: [parseFloat(row.source_latitude), parseFloat(row.source_longitude)]
      },
      fareRange: row.fare_range || '₹12 - ₹15',
      fareFixed: row.fare_fixed || '₹15 Fixed',
      govtShareFare: row.govt_share_fare || '',
      fareType: row.fare_type || 'Per Seat Share',
      distance: row.distance || '~4.0 km',
      distanceKm: parseFloat(row.distance_km || 4.0),
      estTravel: row.est_travel || '15-20m',
      estTravelMin: parseInt(row.est_travel_min || 18, 10),
      queueFreq: row.queue_freq || '2-4 min',
      isDirect: Boolean(row.is_direct),
      isRecommended: Boolean(row.is_recommended),
      isBidirectional: isBidi,
      direction: 'reverse',
      isReverse: true,
      routeType: row.route_type || 'direct',
      category: row.category || '',
      status: row.status || 'Active Queue Now',
      notes: row.notes || '',
      stops: revStops,
      pathCoordinates: revPathCoords,
      hasValidGeometry: revPathCoords.length >= 2
    };

    if (isSource) {
      outputRoutes.push(forwardJourney);
    } else if (isDest && isBidi) {
      outputRoutes.push(reverseJourney);
    } else if (isIntermediate) {
      outputRoutes.push(forwardJourney);
      if (isBidi) {
        outputRoutes.push(reverseJourney);
      }
    }
  }

  return outputRoutes;
}
