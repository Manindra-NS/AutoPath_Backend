import { findNearbyStandsAndRoutes } from '../services/discoveryService.js';

/**
 * Controller: GET /api/discovery/nearby?lat=<lat>&lng=<lng>&radius=100
 * Public read-only endpoint returning active auto stands and routes near a GPS coordinate.
 */
export async function getNearby(req, res, next) {
  try {
    const result = await findNearbyStandsAndRoutes(req.validatedDiscovery);
    res.json(result);
  } catch (err) {
    next(err);
  }
}
