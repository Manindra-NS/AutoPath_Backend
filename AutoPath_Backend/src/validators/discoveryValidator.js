import { ApiError } from '../middleware/errorMiddleware.js';
import { config } from '../config/environment.js';

/**
 * Parses a strict finite numeric query parameter.
 * Rejects empty strings, arrays, booleans, Infinity, and NaN.
 */
function parseStrictNumber(rawValue) {
  if (rawValue === undefined || rawValue === null) return NaN;
  if (Array.isArray(rawValue)) return NaN;
  const trimmed = String(rawValue).trim();
  if (!trimmed) return NaN;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : NaN;
}

/**
 * Validates query parameters for GET /api/discovery/nearby:
 * - lat: required number in [-90, 90]
 * - lng: required number in [-180, 180]
 * - radius: optional number in [25, 1000] metres (defaults to 100)
 */
export function validateNearbyQuery(req, res, next) {
  try {
    const { lat: rawLat, lng: rawLng, radius: rawRadius } = req.query;

    if (rawLat === undefined || String(rawLat).trim() === '') {
      throw new ApiError('Query parameter "lat" (latitude) is required.', 400);
    }
    if (rawLng === undefined || String(rawLng).trim() === '') {
      throw new ApiError('Query parameter "lng" (longitude) is required.', 400);
    }

    const lat = parseStrictNumber(rawLat);
    if (Number.isNaN(lat) || lat < -90 || lat > 90) {
      throw new ApiError(
        `Invalid latitude "${rawLat}". Latitude must be a number between -90 and 90.`,
        400
      );
    }

    const lng = parseStrictNumber(rawLng);
    if (Number.isNaN(lng) || lng < -180 || lng > 180) {
      throw new ApiError(
        `Invalid longitude "${rawLng}". Longitude must be a number between -180 and 180.`,
        400
      );
    }

    const defaultRadius = config.discovery?.defaultRadiusMeters ?? 100;
    const minRadius = config.discovery?.minRadiusMeters ?? 25;
    const maxRadius = config.discovery?.maxRadiusMeters ?? 1000;

    let radiusMeters = defaultRadius;
    if (rawRadius !== undefined && String(rawRadius).trim() !== '') {
      radiusMeters = parseStrictNumber(rawRadius);
      if (Number.isNaN(radiusMeters) || radiusMeters < minRadius || radiusMeters > maxRadius) {
        throw new ApiError(
          `Invalid radius "${rawRadius}". Radius must be a number between ${minRadius} and ${maxRadius} metres.`,
          400
        );
      }
    }

    req.validatedDiscovery = {
      lat,
      lng,
      radiusMeters
    };

    next();
  } catch (err) {
    next(err);
  }
}
