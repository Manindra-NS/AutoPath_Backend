import { query, isInMemory } from '../config/database.js';

const EARTH_RADIUS_METERS = 6371008.8;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Rounds a distance in metres to 2 decimal places.
 */
function roundMeters(value) {
  return Math.round(value * 100) / 100;
}

/**
 * Rounds a latitude/longitude coordinate to 7 decimal places (matching NUMERIC(10,7)).
 */
function roundCoord(value) {
  return Math.round(value * 1e7) / 1e7;
}

/**
 * Normalizes a longitude delta to [-180, 180] for antimeridian safety.
 */
function normalizeLngDelta(deltaDeg) {
  let d = deltaDeg;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

/**
 * Normalizes an absolute longitude to [-180, 180].
 */
function normalizeLng(lngDeg) {
  let l = lngDeg;
  while (l > 180) l -= 360;
  while (l < -180) l += 360;
  return l;
}

/**
 * Calculates accurate great-circle distance in metres between two WGS84 coordinates
 * using the Haversine formula.
 */
export function calculateHaversineMeters(lat1, lng1, lat2, lng2) {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLng = normalizeLngDelta(lng2 - lng1) * DEG_TO_RAD;
  const phi1 = lat1 * DEG_TO_RAD;
  const phi2 = lat2 * DEG_TO_RAD;

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const rawA = sinDLat * sinDLat + Math.cos(phi1) * Math.cos(phi2) * sinDLng * sinDLng;
  const a = Math.min(1, Math.max(0, rawA));
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return EARTH_RADIUS_METERS * c;
}

/**
 * Computes a padded latitude/longitude bounding box around (lat, lng) for SQL pre-filtering.
 * Guarantees no point or segment intersecting the circular buffer is excluded
 * before exact metre-based geodesic evaluation.
 */
export function computeBoundingBox(lat, lng, radiusMeters) {
  // Safety margin (5% or at least 5m) against cosine/rounding edge cases
  const paddedMeters = radiusMeters * 1.05 + 5;
  const deltaLat = (paddedMeters / EARTH_RADIUS_METERS) * RAD_TO_DEG;

  const minLat = Math.max(-90, lat - deltaLat);
  const maxLat = Math.min(90, lat + deltaLat);

  const cosLat = Math.cos(lat * DEG_TO_RAD);
  if (Math.abs(cosLat) < 0.01) {
    return { minLat, maxLat, minLng: -180, maxLng: 180 };
  }

  const deltaLng = (paddedMeters / (EARTH_RADIUS_METERS * cosLat)) * RAD_TO_DEG;
  const rawMinLng = lng - deltaLng;
  const rawMaxLng = lng + deltaLng;

  if (rawMinLng < -180 || rawMaxLng > 180) {
    return { minLat, maxLat, minLng: -180, maxLng: 180 };
  }

  return { minLat, maxLat, minLng: rawMinLng, maxLng: rawMaxLng };
}

/**
 * Computes the nearest point on a corridor segment AB to point P(pLat, pLng)
 * and the exact Haversine distance in metres between P and that nearest point.
 * Projects into a local tangent plane centered at P to find the optimal parameter t in [0, 1],
 * then computes the exact geodesic Haversine distance at that projected coordinate.
 */
export function nearestPointOnSegment(pLat, pLng, aLat, aLng, bLat, bLng) {
  const cosLat = Math.cos(pLat * DEG_TO_RAD);
  const metersPerDegLat = EARTH_RADIUS_METERS * DEG_TO_RAD;
  const metersPerDegLng = metersPerDegLat * cosLat;

  const dLngAB = normalizeLngDelta(bLng - aLng);
  const ax = normalizeLngDelta(aLng - pLng) * metersPerDegLng;
  const ay = (aLat - pLat) * metersPerDegLat;
  const bx = normalizeLngDelta(bLng - pLng) * metersPerDegLng;
  const by = (bLat - pLat) * metersPerDegLat;

  const dx = bx - ax;
  const dy = by - ay;
  const segLenSq = dx * dx + dy * dy;

  if (segLenSq === 0) {
    return {
      distanceMeters: calculateHaversineMeters(pLat, pLng, aLat, aLng),
      nearestPoint: { lat: roundCoord(aLat), lng: roundCoord(aLng) }
    };
  }

  const tRaw = -(ax * dx + ay * dy) / segLenSq;
  const t = Math.min(1, Math.max(0, tRaw));

  let nLat;
  let nLng;
  if (t === 0) {
    nLat = aLat;
    nLng = aLng;
  } else if (t === 1) {
    nLat = bLat;
    nLng = bLng;
  } else {
    nLat = aLat + t * (bLat - aLat);
    nLng = normalizeLng(aLng + t * dLngAB);
  }

  return {
    distanceMeters: calculateHaversineMeters(pLat, pLng, nLat, nLng),
    nearestPoint: { lat: roundCoord(nLat), lng: roundCoord(nLng) }
  };
}

/**
 * Calculates the shortest distance in metres from point P(pLat, pLng)
 * to the road corridor segment AB.
 */
export function distancePointToSegmentMeters(pLat, pLng, aLat, aLng, bLat, bLng) {
  return nearestPointOnSegment(pLat, pLng, aLat, aLng, bLat, bLng).distanceMeters;
}

/**
 * Finds the shortest distance in metres and exact nearest point from (lat, lng)
 * across every segment of an ordered polyline [[lat, lng], ...].
 */
export function nearestPointOnPolyline(lat, lng, coordinates) {
  if (!Array.isArray(coordinates) || coordinates.length === 0) {
    return { distanceMeters: Infinity, nearestPoint: null };
  }
  if (coordinates.length === 1) {
    const [pLat, pLng] = coordinates[0];
    return {
      distanceMeters: calculateHaversineMeters(lat, lng, pLat, pLng),
      nearestPoint: { lat: roundCoord(pLat), lng: roundCoord(pLng) }
    };
  }

  let best = { distanceMeters: Infinity, nearestPoint: null };
  for (let i = 0; i < coordinates.length - 1; i++) {
    const [aLat, aLng] = coordinates[i];
    const [bLat, bLng] = coordinates[i + 1];
    const candidate = nearestPointOnSegment(lat, lng, aLat, aLng, bLat, bLng);
    if (candidate.distanceMeters < best.distanceMeters) {
      best = candidate;
    }
  }
  return best;
}

/**
 * Returns the shortest distance in metres from (lat, lng) to an ordered polyline.
 */
export function minDistanceToPolylineMeters(lat, lng, coordinates) {
  return nearestPointOnPolyline(lat, lng, coordinates).distanceMeters;
}

/**
 * Formats a public nearby auto stand without exposing private or contributor fields.
 */
function formatNearbyStand(row, distanceMeters) {
  return {
    id: row.id,
    name: row.stop_name,
    bengaliName: row.bengali_name || null,
    latitude: parseFloat(row.latitude),
    longitude: parseFloat(row.longitude),
    distanceMeters: roundMeters(distanceMeters),
    isActive: Boolean(row.is_active)
  };
}

/**
 * Formats a public nearby route with real database IDs, exact nearest point,
 * saved map geometry, match classification, and no private/moderation fields.
 */
function formatNearbyRoute(row, matchInfo) {
  const {
    nearbyStandIds,
    matchedViaStand,
    matchedViaCorridor,
    corridorDistanceMeters,
    corridorNearestPoint,
    minStandDistanceMeters,
    nearestStandPoint,
    geometry
  } = matchInfo;

  let matchType = 'nearby_stand';
  if (matchedViaStand && matchedViaCorridor) {
    matchType = 'both';
  } else if (matchedViaCorridor) {
    matchType = 'corridor_intersection';
  }

  let bestDistance = Infinity;
  let nearestPoint = null;

  if (Number.isFinite(corridorDistanceMeters) && corridorDistanceMeters <= bestDistance) {
    bestDistance = corridorDistanceMeters;
    nearestPoint = corridorNearestPoint;
  }
  if (Number.isFinite(minStandDistanceMeters) && minStandDistanceMeters < bestDistance) {
    bestDistance = minStandDistanceMeters;
    nearestPoint = nearestStandPoint;
  }

  return {
    id: row.id,
    code: row.route_code || null,
    name: row.route_name,
    bengaliName: row.bengali_name || null,
    source: {
      id: row.source_stop_id,
      name: row.source_name,
      bengaliName: row.source_bengali_name || null,
      latitude: parseFloat(row.source_latitude),
      longitude: parseFloat(row.source_longitude)
    },
    destination: {
      id: row.destination_stop_id,
      name: row.destination_name,
      bengaliName: row.destination_bengali_name || null,
      latitude: parseFloat(row.destination_latitude),
      longitude: parseFloat(row.destination_longitude)
    },
    fareRange: row.fare_range || null,
    fareFixed: row.fare_fixed || null,
    fareType: row.fare_type || null,
    distance: row.distance || null,
    distanceKm: row.distance_km !== null && row.distance_km !== undefined ? parseFloat(row.distance_km) : null,
    estTravel: row.est_travel || null,
    estTravelMin: row.est_travel_min !== null && row.est_travel_min !== undefined ? parseInt(row.est_travel_min, 10) : null,
    isBidirectional: row.is_bidirectional !== undefined ? Boolean(row.is_bidirectional) : true,
    isActive: Boolean(row.is_active),
    matchType,
    matchedViaStand,
    matchedViaCorridor,
    distanceMeters: Number.isFinite(bestDistance) ? roundMeters(bestDistance) : null,
    corridorDistanceMeters: Number.isFinite(corridorDistanceMeters) ? roundMeters(corridorDistanceMeters) : null,
    nearestPoint,
    geometry,
    nearbyStandIds
  };
}

/**
 * Builds a parameterized SQL IN ($1, $2, ...) placeholder list.
 * Avoids pg-mem edge cases with `= ANY($1)` alongside multi-table joins.
 */
function buildInPlaceholders(values, startIndex = 1) {
  return values.map((_, idx) => `$${startIndex + idx}`).join(', ');
}

/**
 * Discovers active auto stands and active auto routes near the given GPS coordinates.
 * Matches a route when:
 * 1. A nearby active auto stand (within radiusMeters) serves it (origin, destination, or route_stops), OR
 * 2. Any point or line segment of its saved corridor geometry enters/intersects the radiusMeters buffer.
 * Routes matching both are deduplicated and labeled matchType: "both".
 */
export async function findNearbyStandsAndRoutes({ lat, lng, radiusMeters = 100 }) {
  const bbox = computeBoundingBox(lat, lng, radiusMeters);

  // 1. Query candidate active auto stands inside the padded bounding box
  const standCandidatesRes = await query(
    `SELECT id, stop_name, bengali_name, latitude, longitude, is_active
     FROM stops
     WHERE is_active = TRUE
       AND is_stand = TRUE
       AND latitude BETWEEN $1 AND $2
       AND longitude BETWEEN $3 AND $4`,
    [bbox.minLat, bbox.maxLat, bbox.minLng, bbox.maxLng]
  );

  const nearbyStands = [];
  const standDistanceMap = new Map();
  const standCoordMap = new Map();

  for (const row of standCandidatesRes.rows) {
    const sLat = parseFloat(row.latitude);
    const sLng = parseFloat(row.longitude);
    const dist = calculateHaversineMeters(lat, lng, sLat, sLng);
    if (dist <= radiusMeters) {
      nearbyStands.push(formatNearbyStand(row, dist));
      standDistanceMap.set(row.id, dist);
      standCoordMap.set(row.id, { lat: roundCoord(sLat), lng: roundCoord(sLng) });
    }
  }

  nearbyStands.sort((a, b) => a.distanceMeters - b.distanceMeters || a.name.localeCompare(b.name));
  const nearbyStandIds = nearbyStands.map(s => s.id);

  // 2. Gather active route IDs serving nearby stands (origin, destination, or intermediate stop)
  const standMatchMap = new Map(); // routeId -> Set(standId)
  const addStandMatch = (routeId, standId) => {
    if (!standMatchMap.has(routeId)) {
      standMatchMap.set(routeId, new Set());
    }
    standMatchMap.get(routeId).add(standId);
  };

  if (nearbyStandIds.length > 0) {
    const standPlaceholders = buildInPlaceholders(nearbyStandIds, 1);

    const directRoutesRes = await query(
      `SELECT r.id, r.source_stop_id, r.destination_stop_id
       FROM routes r
       JOIN stops src ON r.source_stop_id = src.id
       JOIN stops dest ON r.destination_stop_id = dest.id
       WHERE r.is_active = TRUE
         AND src.is_active = TRUE
         AND dest.is_active = TRUE
         AND (r.source_stop_id IN (${standPlaceholders}) OR r.destination_stop_id IN (${standPlaceholders}))`,
      nearbyStandIds
    );

    for (const r of directRoutesRes.rows) {
      if (standDistanceMap.has(r.source_stop_id)) {
        addStandMatch(r.id, r.source_stop_id);
      }
      if (standDistanceMap.has(r.destination_stop_id)) {
        addStandMatch(r.id, r.destination_stop_id);
      }
    }

    const intermediateRoutesRes = await query(
      `SELECT DISTINCT rs.route_id, rs.stop_id
       FROM route_stops rs
       JOIN routes r ON rs.route_id = r.id
       JOIN stops src ON r.source_stop_id = src.id
       JOIN stops dest ON r.destination_stop_id = dest.id
       WHERE r.is_active = TRUE
         AND src.is_active = TRUE
         AND dest.is_active = TRUE
         AND rs.stop_id IN (${standPlaceholders})`,
      nearbyStandIds
    );

    for (const rs of intermediateRoutesRes.rows) {
      if (standDistanceMap.has(rs.stop_id)) {
        addStandMatch(rs.route_id, rs.stop_id);
      }
    }
  }

  // 3. Gather candidate active route IDs whose corridor geometry overlaps the search bounding box.
  //    On PostgreSQL, LEAD() over sequence_number catches EVERY consecutive segment
  //    even when sequence_number has gaps (e.g. after deleting an intermediate point).
  const corridorCandidateIds = new Set();

  const segmentCandidateQuery = isInMemory
    ? query(
        `SELECT DISTINCT p1.route_id
         FROM route_points p1
         JOIN route_points p2
           ON p2.route_id = p1.route_id
          AND p2.sequence_number = p1.sequence_number + 1
         JOIN routes r ON r.id = p1.route_id
         JOIN stops src ON src.id = r.source_stop_id
         JOIN stops dest ON dest.id = r.destination_stop_id
         WHERE r.is_active = TRUE
           AND src.is_active = TRUE
           AND dest.is_active = TRUE
           AND (p1.latitude <= $2 OR p2.latitude <= $2)
           AND (p1.latitude >= $1 OR p2.latitude >= $1)
           AND (p1.longitude <= $4 OR p2.longitude <= $4)
           AND (p1.longitude >= $3 OR p2.longitude >= $3)`,
        [bbox.minLat, bbox.maxLat, bbox.minLng, bbox.maxLng]
      )
    : query(
        `SELECT DISTINCT seg.route_id
         FROM (
           SELECT
             p.route_id,
             p.latitude AS lat1,
             p.longitude AS lng1,
             LEAD(p.latitude) OVER (PARTITION BY p.route_id ORDER BY p.sequence_number ASC) AS lat2,
             LEAD(p.longitude) OVER (PARTITION BY p.route_id ORDER BY p.sequence_number ASC) AS lng2
           FROM route_points p
           JOIN routes r ON r.id = p.route_id
           JOIN stops src ON src.id = r.source_stop_id
           JOIN stops dest ON dest.id = r.destination_stop_id
           WHERE r.is_active = TRUE
             AND src.is_active = TRUE
             AND dest.is_active = TRUE
         ) seg
         WHERE seg.lat2 IS NOT NULL
           AND LEAST(seg.lat1, seg.lat2) <= $2
           AND GREATEST(seg.lat1, seg.lat2) >= $1
           AND LEAST(seg.lng1, seg.lng2) <= $4
           AND GREATEST(seg.lng1, seg.lng2) >= $3`,
        [bbox.minLat, bbox.maxLat, bbox.minLng, bbox.maxLng]
      );

  const [pointHitRes, segHitRes, fallbackRoutesRes] = await Promise.all([
    query(
      `SELECT DISTINCT p.route_id
       FROM route_points p
       JOIN routes r ON r.id = p.route_id
       JOIN stops src ON src.id = r.source_stop_id
       JOIN stops dest ON dest.id = r.destination_stop_id
       WHERE r.is_active = TRUE
         AND src.is_active = TRUE
         AND dest.is_active = TRUE
         AND p.latitude BETWEEN $1 AND $2
         AND p.longitude BETWEEN $3 AND $4`,
      [bbox.minLat, bbox.maxLat, bbox.minLng, bbox.maxLng]
    ),
    segmentCandidateQuery,
    // Matches routeService.js fallback ONLY when a route has no saved polyline points
    query(
      `SELECT DISTINCT r.id
       FROM routes r
       JOIN stops src ON src.id = r.source_stop_id
       JOIN stops dest ON dest.id = r.destination_stop_id
       WHERE r.is_active = TRUE
         AND src.is_active = TRUE
         AND dest.is_active = TRUE
         AND (src.latitude <= $2 OR dest.latitude <= $2)
         AND (src.latitude >= $1 OR dest.latitude >= $1)
         AND (src.longitude <= $4 OR dest.longitude <= $4)
         AND (src.longitude >= $3 OR dest.longitude >= $3)`,
      [bbox.minLat, bbox.maxLat, bbox.minLng, bbox.maxLng]
    )
  ]);

  for (const row of pointHitRes.rows) corridorCandidateIds.add(row.route_id);
  for (const row of segHitRes.rows) corridorCandidateIds.add(row.route_id);
  for (const row of fallbackRoutesRes.rows) corridorCandidateIds.add(row.id);

  // Deduplicated union of stand-matched and corridor-candidate route IDs
  const allCandidateRouteIds = [...new Set([...standMatchMap.keys(), ...corridorCandidateIds])];

  const nearbyRoutes = [];
  const seenRouteIds = new Set();

  if (allCandidateRouteIds.length > 0) {
    const routePlaceholders = buildInPlaceholders(allCandidateRouteIds, 1);

    const [routeMetaRes, routePointsRes] = await Promise.all([
      query(
        `SELECT
           r.id,
           r.route_code,
           r.route_name,
           r.bengali_name,
           r.source_stop_id,
           r.destination_stop_id,
           r.fare_range,
           r.fare_fixed,
           r.fare_type,
           r.distance,
           r.distance_km,
           r.est_travel,
           r.est_travel_min,
           r.is_bidirectional,
           r.is_active,
           src.stop_name AS source_name,
           src.bengali_name AS source_bengali_name,
           src.latitude AS source_latitude,
           src.longitude AS source_longitude,
           dest.stop_name AS destination_name,
           dest.bengali_name AS destination_bengali_name,
           dest.latitude AS destination_latitude,
           dest.longitude AS destination_longitude
         FROM routes r
         JOIN stops src ON src.id = r.source_stop_id
         JOIN stops dest ON dest.id = r.destination_stop_id
         WHERE r.id IN (${routePlaceholders})
           AND r.is_active = TRUE
           AND src.is_active = TRUE
           AND dest.is_active = TRUE`,
        allCandidateRouteIds
      ),
      query(
        `SELECT route_id, sequence_number, latitude, longitude
         FROM route_points
         WHERE route_id IN (${routePlaceholders})
         ORDER BY route_id, sequence_number ASC`,
        allCandidateRouteIds
      )
    ]);

    const pointsByRoute = new Map();
    for (const p of routePointsRes.rows) {
      if (!pointsByRoute.has(p.route_id)) {
        pointsByRoute.set(p.route_id, []);
      }
      pointsByRoute.get(p.route_id).push([parseFloat(p.latitude), parseFloat(p.longitude)]);
    }

    for (const row of routeMetaRes.rows) {
      if (seenRouteIds.has(row.id)) continue;

      const matchedSet = standMatchMap.get(row.id);
      const matchedStandIdsList = matchedSet ? [...matchedSet] : [];
      const matchedViaStand = matchedStandIdsList.length > 0;

      let minStandDistanceMeters = Infinity;
      let nearestStandPoint = null;
      for (const sId of matchedStandIdsList) {
        const d = standDistanceMap.get(sId);
        if (d !== undefined && d < minStandDistanceMeters) {
          minStandDistanceMeters = d;
          nearestStandPoint = standCoordMap.get(sId) || null;
        }
      }

      // Exact same coordinate sequence that routeService.js returns to render the dotted route line
      const rawCoords = pointsByRoute.get(row.id) || [];
      const geometry = rawCoords.length >= 2
        ? rawCoords
        : [
            [parseFloat(row.source_latitude), parseFloat(row.source_longitude)],
            [parseFloat(row.destination_latitude), parseFloat(row.destination_longitude)]
          ];

      const corridorResult = nearestPointOnPolyline(lat, lng, geometry);
      const matchedViaCorridor = corridorResult.distanceMeters <= radiusMeters;

      if (matchedViaStand || matchedViaCorridor) {
        seenRouteIds.add(row.id);
        nearbyRoutes.push(
          formatNearbyRoute(row, {
            nearbyStandIds: matchedStandIdsList,
            matchedViaStand,
            matchedViaCorridor,
            corridorDistanceMeters: matchedViaCorridor ? corridorResult.distanceMeters : Infinity,
            corridorNearestPoint: matchedViaCorridor ? corridorResult.nearestPoint : null,
            minStandDistanceMeters,
            nearestStandPoint,
            geometry
          })
        );
      }
    }

    nearbyRoutes.sort((a, b) => {
      const dA = a.distanceMeters ?? Infinity;
      const dB = b.distanceMeters ?? Infinity;
      if (dA !== dB) return dA - dB;
      return a.name.localeCompare(b.name);
    });
  }

  return {
    center: { lat, lng },
    radiusMeters,
    nearbyStands,
    nearbyRoutes,
    counts: {
      stands: nearbyStands.length,
      routes: nearbyRoutes.length
    }
  };
}
