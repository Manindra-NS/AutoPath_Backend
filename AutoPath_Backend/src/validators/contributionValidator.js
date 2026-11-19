import { ApiError } from '../middleware/errorMiddleware.js';
import { config } from '../config/environment.js';

/**
 * Calculates Great-Circle distance between two coordinates in kilometers using Haversine formula.
 * @param {number} lat1
 * @param {number} lon1
 * @param {number} lat2
 * @param {number} lon2
 * @returns {number} Distance in kilometers
 */
export function calculateHaversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371; // Earth's radius in kilometers
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Validates coordinate format, geographic range, and service area boundaries.
 * @param {any} latitude
 * @param {any} longitude
 * @param {string} label
 * @returns {{ latitude: number, longitude: number }}
 */
export function validateCoordinateInServiceArea(latitude, longitude, label = 'Coordinate') {
  const lat = Number(latitude);
  const lng = Number(longitude);

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new ApiError(`${label} latitude and longitude must be valid finite numbers. Received lat=${latitude}, lng=${longitude}`, 400);
  }

  // Global geographic bounds
  if (lat < -90 || lat > 90) {
    throw new ApiError(`${label} latitude must be between -90 and 90 degrees. Received ${lat}`, 400);
  }

  if (lng < -180 || lng > 180) {
    throw new ApiError(`${label} longitude must be between -180 and 180 degrees. Received ${lng}`, 400);
  }

  // Service Area Boundaries (Kolkata Metropolitan Area)
  const { minLat, maxLat, minLng, maxLng, name } = config.serviceArea;
  if (lat < minLat || lat > maxLat || lng < minLng || lng > maxLng) {
    throw new ApiError(
      `${label} (${lat.toFixed(4)}, ${lng.toFixed(4)}) is outside the configured AutoPath service area (${name}: Latitude [${minLat}, ${maxLat}], Longitude [${minLng}, ${maxLng}]).`,
      400
    );
  }

  return { latitude: lat, longitude: lng };
}

/**
 * Middleware: Validates public community route contribution payload.
 */
export function validateContribution(req, res, next) {
  try {
    const {
      start_name,
      startName,
      startingLocation,
      end_name,
      endName,
      destination,
      start_latitude,
      startLatitude,
      start_lat,
      start_longitude,
      startLongitude,
      start_lng,
      end_latitude,
      endLatitude,
      end_lat,
      end_longitude,
      endLongitude,
      end_lng,
      route_points,
      routePoints,
      intermediate_points,
      intermediatePoints,
      points,
      route_name,
      routeName,
      description,
      estimated_fare,
      estimatedFare,
      fare,
      submitted_by,
      submittedBy,
      stops
    } = req.body;

    // 1. Validate Starting Location Name
    const sName = (start_name || startName || startingLocation || '').trim();
    if (!sName) {
      throw new ApiError('Starting location name (start_name) is required.', 400);
    }
    if (sName.length > 255) {
      throw new ApiError('Starting location name cannot exceed 255 characters.', 400);
    }

    // 2. Validate Destination Name
    const eName = (end_name || endName || destination || '').trim();
    if (!eName) {
      throw new ApiError('Destination location name (end_name) is required.', 400);
    }
    if (eName.length > 255) {
      throw new ApiError('Destination location name cannot exceed 255 characters.', 400);
    }

    if (sName.toLowerCase() === eName.toLowerCase()) {
      throw new ApiError('Starting location and destination cannot be identical.', 400);
    }

    // 3. Validate Start Coordinates
    const sLatRaw = start_latitude ?? startLatitude ?? start_lat;
    const sLngRaw = start_longitude ?? startLongitude ?? start_lng;
    if (sLatRaw === undefined || sLngRaw === undefined || sLatRaw === null || sLngRaw === null) {
      throw new ApiError('Starting coordinates (start_latitude, start_longitude) are required.', 400);
    }
    const startCoord = validateCoordinateInServiceArea(sLatRaw, sLngRaw, 'Start location');

    // 4. Validate End Coordinates
    const eLatRaw = end_latitude ?? endLatitude ?? end_lat;
    const eLngRaw = end_longitude ?? endLongitude ?? end_lng;
    if (eLatRaw === undefined || eLngRaw === undefined || eLatRaw === null || eLngRaw === null) {
      throw new ApiError('Destination coordinates (end_latitude, end_longitude) are required.', 400);
    }
    const endCoord = validateCoordinateInServiceArea(eLatRaw, eLngRaw, 'Destination');

    // Start and Destination Proximity Check
    const terminalDist = calculateHaversineDistance(
      startCoord.latitude,
      startCoord.longitude,
      endCoord.latitude,
      endCoord.longitude
    );
    if (terminalDist < 0.05) { // less than 50 meters
      throw new ApiError('Starting location and destination are too close to each other (< 50 meters). Please specify a distinct corridor.', 400);
    }

    // 5. Parse and Normalize Route Coordinates (Ordered Points)
    const rawPoints = route_points || routePoints || intermediate_points || intermediatePoints || points || [];
    if (!Array.isArray(rawPoints)) {
      throw new ApiError('route_points must be an array of ordered coordinates.', 400);
    }

    // Direction & Bidirectional Parsing
    const rawDirection = req.body.direction;
    const rawBidirectional = req.body.is_bidirectional ?? req.body.isBidirectional;
    let isBidirectional = true;
    let direction = 'bidirectional';

    if (rawDirection !== undefined && rawDirection !== null && rawDirection !== '') {
      const dirStr = String(rawDirection).trim().toLowerCase();
      if (['one_way', 'one-way', 'oneway', 'single'].includes(dirStr)) {
        isBidirectional = false;
        direction = 'one_way';
      } else if (['bidirectional', 'both_ways', 'both-ways', 'bothways', 'two_way', 'two-way'].includes(dirStr)) {
        isBidirectional = true;
        direction = 'bidirectional';
      } else {
        throw new ApiError(`Invalid route direction '${rawDirection}'. Supported options: 'one_way' (One-way) or 'bidirectional' (Both ways).`, 400);
      }
    } else if (rawBidirectional !== undefined && rawBidirectional !== null) {
      isBidirectional = Boolean(rawBidirectional);
      direction = isBidirectional ? 'bidirectional' : 'one_way';
    }

    // Parse all raw points
    const parsedPoints = rawPoints.map((pt, idx) => {
      let lat, lng, seq;
      let isIntermediate = false;
      let stopName = null;

      if (Array.isArray(pt) && pt.length >= 2) {
        lat = pt[0];
        lng = pt[1];
        seq = pt[2] || (idx + 1);
        isIntermediate = Boolean(pt[3]);
        stopName = pt[4] ? String(pt[4]).trim() : null;
      } else if (typeof pt === 'object' && pt !== null) {
        lat = pt.latitude ?? pt.lat;
        lng = pt.longitude ?? pt.lng ?? pt.lon;
        seq = pt.sequence ?? pt.sequence_number ?? (idx + 1);
        isIntermediate = Boolean(
          pt.is_intermediate_stoppage ??
          pt.isIntermediateStoppage ??
          pt.is_stoppage ??
          pt.isStoppage ??
          false
        );
        const nameCandidate = (
          pt.stoppage_name ||
          pt.stoppageName ||
          pt.stop_name ||
          pt.stopName ||
          pt.name ||
          ''
        ).trim();
        stopName = nameCandidate || null;
      } else {
        throw new ApiError(`Route point at index ${idx} is malformed.`, 400);
      }

      if (isIntermediate && !stopName) {
        throw new ApiError(`Route point #${seq}: Stoppage name is required when marking a point as an intermediate stoppage.`, 400);
      }

      const coord = validateCoordinateInServiceArea(lat, lng, `Route point #${seq}`);
      return {
        sequence: Number(seq),
        latitude: coord.latitude,
        longitude: coord.longitude,
        is_intermediate_stoppage: Boolean(isIntermediate),
        stoppage_name: isIntermediate ? stopName : null
      };
    });

    // Determine complete ordered sequence
    // If route_points does not include start or end, prepend start and append end
    let fullPoints = [];
    if (parsedPoints.length === 0) {
      // Direct 2-point route
      fullPoints = [
        { sequence: 1, latitude: startCoord.latitude, longitude: startCoord.longitude, is_intermediate_stoppage: false, stoppage_name: null },
        { sequence: 2, latitude: endCoord.latitude, longitude: endCoord.longitude, is_intermediate_stoppage: false, stoppage_name: null }
      ];
    } else {
      // Check if first parsed point is the start coordinate
      const firstDist = calculateHaversineDistance(
        parsedPoints[0].latitude,
        parsedPoints[0].longitude,
        startCoord.latitude,
        startCoord.longitude
      );

      // Check if last parsed point is the end coordinate
      const lastDist = calculateHaversineDistance(
        parsedPoints[parsedPoints.length - 1].latitude,
        parsedPoints[parsedPoints.length - 1].longitude,
        endCoord.latitude,
        endCoord.longitude
      );

      const normalized = [];

      // Prepend start coordinate if not already present as first point
      if (firstDist > 0.01) { // > 10 meters
        normalized.push({
          latitude: startCoord.latitude,
          longitude: startCoord.longitude,
          is_intermediate_stoppage: false,
          stoppage_name: null
        });
      }

      parsedPoints.forEach(p => {
        normalized.push({
          latitude: p.latitude,
          longitude: p.longitude,
          is_intermediate_stoppage: Boolean(p.is_intermediate_stoppage),
          stoppage_name: p.stoppage_name || null
        });
      });

      // Append end coordinate if not already present as last point
      if (lastDist > 0.01) { // > 10 meters
        normalized.push({
          latitude: endCoord.latitude,
          longitude: endCoord.longitude,
          is_intermediate_stoppage: false,
          stoppage_name: null
        });
      }

      fullPoints = normalized.map((p, idx) => ({
        sequence: idx + 1,
        latitude: p.latitude,
        longitude: p.longitude,
        is_intermediate_stoppage: Boolean(p.is_intermediate_stoppage),
        stoppage_name: p.stoppage_name || null
      }));
    }

    if (fullPoints.length < 2) {
      throw new ApiError('A valid route must contain at least a starting location and destination coordinate.', 400);
    }

    // 6. Check for Missing, Malformed, or Repeated Consecutive Points
    let totalDistanceKm = 0;
    const maxSpacing = config.contribution.maxPointSpacingKm || 15.0;

    for (let i = 1; i < fullPoints.length; i++) {
      const prev = fullPoints[i - 1];
      const curr = fullPoints[i];

      const segmentDist = calculateHaversineDistance(
        prev.latitude,
        prev.longitude,
        curr.latitude,
        curr.longitude
      );

      // Check for repeated consecutive points (< 1 meter)
      if (segmentDist < 0.001) {
        throw new ApiError(
          `Repeated consecutive coordinates detected at sequence #${curr.sequence} (${curr.latitude.toFixed(5)}, ${curr.longitude.toFixed(5)}). Duplicate consecutive points are not permitted.`,
          400
        );
      }

      // Check for implausible jump between consecutive coordinates
      if (segmentDist > maxSpacing) {
        throw new ApiError(
          `Implausible jump of ${segmentDist.toFixed(1)} km detected between sequence #${prev.sequence} and #${curr.sequence}. Consecutive route coordinates cannot exceed ${maxSpacing} km on an auto corridor.`,
          400
        );
      }

      totalDistanceKm += segmentDist;
    }

    // 7. Route Plausibility & Distance Bounds
    const { minRouteDistanceKm, maxRouteDistanceKm } = config.contribution;
    if (totalDistanceKm < minRouteDistanceKm) {
      throw new ApiError(
        `Total route distance of ${(totalDistanceKm * 1000).toFixed(0)} meters is too short. Auto corridors must be at least ${(minRouteDistanceKm * 1000).toFixed(0)} meters.`,
        400
      );
    }

    if (totalDistanceKm > maxRouteDistanceKm) {
      throw new ApiError(
        `Total route distance of ${totalDistanceKm.toFixed(1)} km exceeds the maximum plausible auto corridor length of ${maxRouteDistanceKm} km.`,
        400
      );
    }

    // 8. Optional Fields Sanitization
    const rName = (route_name || routeName || `${sName} – ${eName}`).trim();
    const estFare = (estimated_fare || estimatedFare || fare || '').trim();
    const desc = (description || '').trim();
    const subBy = (submitted_by || submittedBy || '').trim() || null;

    // Extract intermediate stops from points where is_intermediate_stoppage is true
    const intermediateStopsFromPoints = fullPoints
      .filter(p => p.is_intermediate_stoppage && p.stoppage_name)
      .map((p, idx) => ({
        order: idx + 1,
        name: p.stoppage_name,
        latitude: p.latitude,
        longitude: p.longitude,
        isStand: false
      }));

    const finalStops = (Array.isArray(stops) && stops.length > 0)
      ? stops
      : intermediateStopsFromPoints;

    req.validatedContribution = {
      start_name: sName,
      end_name: eName,
      start_latitude: startCoord.latitude,
      start_longitude: startCoord.longitude,
      end_latitude: endCoord.latitude,
      end_longitude: endCoord.longitude,
      route_points: fullPoints,
      route_name: rName,
      description: desc || null,
      estimated_fare: estFare || null,
      distance_km: parseFloat(totalDistanceKm.toFixed(2)),
      submitted_by: subBy,
      stops: finalStops,
      is_bidirectional: isBidirectional,
      direction: direction
    };

    next();
  } catch (err) {
    next(err);
  }
}

