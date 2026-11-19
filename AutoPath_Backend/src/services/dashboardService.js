import { query } from '../config/database.js';
import { getActivityLogs } from './auditService.js';

/**
 * Dashboard Service
 * Aggregates statistics and recent administrative activity.
 */

export async function getDashboardStats() {
  // 1. Route counts
  const routeCountsSql = `
    SELECT
      COUNT(*) AS total_routes,
      COUNT(*) FILTER (WHERE is_active = TRUE) AS active_routes,
      COUNT(*) FILTER (WHERE is_active = FALSE) AS inactive_routes
    FROM routes
  `;
  const routeCountsRes = await query(routeCountsSql);
  const routeCounts = routeCountsRes.rows[0] || {};

  // 2. Contribution counts
  const contribCountsSql = `
    SELECT
      COUNT(*) AS total_contributions,
      COUNT(*) FILTER (WHERE status = 'pending') AS pending_contributions,
      COUNT(*) FILTER (WHERE status = 'approved') AS approved_contributions,
      COUNT(*) FILTER (WHERE status = 'rejected') AS rejected_contributions
    FROM route_submissions
  `;
  const contribCountsRes = await query(contribCountsSql);
  const contribCounts = contribCountsRes.rows[0] || {};

  // 3. Stops counts
  const stopCountsSql = `
    SELECT
      COUNT(*) AS total_stops,
      COUNT(*) FILTER (WHERE is_active = TRUE) AS active_stops,
      COUNT(*) FILTER (WHERE is_stand = TRUE) AS total_stands
    FROM stops
  `;
  const stopCountsRes = await query(stopCountsSql);
  const stopCounts = stopCountsRes.rows[0] || {};

  // 4. Recently added routes (last 5)
  const recentAddedRoutesSql = `
    SELECT
      r.id,
      r.route_name,
      r.route_code,
      r.fare_fixed,
      r.distance,
      r.is_active,
      r.created_at,
      s1.stop_name AS source_name,
      s2.stop_name AS destination_name
    FROM routes r
    LEFT JOIN stops s1 ON r.source_stop_id = s1.id
    LEFT JOIN stops s2 ON r.destination_stop_id = s2.id
    ORDER BY r.created_at DESC
    LIMIT 5
  `;
  const recentAddedRes = await query(recentAddedRoutesSql);

  // 5. Recently updated routes (last 5)
  const recentUpdatedRoutesSql = `
    SELECT
      r.id,
      r.route_name,
      r.route_code,
      r.fare_fixed,
      r.distance,
      r.is_active,
      r.updated_at,
      s1.stop_name AS source_name,
      s2.stop_name AS destination_name
    FROM routes r
    LEFT JOIN stops s1 ON r.source_stop_id = s1.id
    LEFT JOIN stops s2 ON r.destination_stop_id = s2.id
    WHERE r.updated_at IS NOT NULL
    ORDER BY r.updated_at DESC
    LIMIT 5
  `;
  const recentUpdatedRes = await query(recentUpdatedRoutesSql);

  // 6. Recent audit logs (last 5)
  const recentLogsResult = await getActivityLogs({ limit: 5 });

  return {
    routes: {
      total: parseInt(routeCounts.total_routes || 0, 10),
      active: parseInt(routeCounts.active_routes || 0, 10),
      inactive: parseInt(routeCounts.inactive_routes || 0, 10)
    },
    contributions: {
      total: parseInt(contribCounts.total_contributions || 0, 10),
      pending: parseInt(contribCounts.pending_contributions || 0, 10),
      approved: parseInt(contribCounts.approved_contributions || 0, 10),
      rejected: parseInt(contribCounts.rejected_contributions || 0, 10)
    },
    stops: {
      total: parseInt(stopCounts.total_stops || 0, 10),
      active: parseInt(stopCounts.active_stops || 0, 10),
      stands: parseInt(stopCounts.total_stands || 0, 10)
    },
    recently_added_routes: recentAddedRes.rows,
    recently_updated_routes: recentUpdatedRes.rows,
    recent_activity: recentLogsResult.logs
  };
}

export async function getRecentActivity(limit = 20) {
  return getActivityLogs({ limit });
}

