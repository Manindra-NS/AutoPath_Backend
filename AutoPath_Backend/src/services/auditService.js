import { query } from '../config/database.js';

/**
 * Audit Logging Service
 * Records administrative actions to admin_activity_logs.
 */

/**
 * Asynchronously logs an admin action.
 * Non-blocking: will never crash the calling endpoint if audit recording fails.
 */
export async function logAdminActivity({
  adminId = null,
  adminUsername = null,
  action,
  entityType,
  entityId,
  details = {},
  req = null,
  ip = null,
  userAgent = null
}) {
  try {
    const clientIp = ip || (req ? (req.headers['x-forwarded-for']?.split(',')[0].trim() || req.ip || req.socket?.remoteAddress || 'unknown') : 'system');
    const agent = userAgent || (req ? req.headers['user-agent'] || 'unknown' : 'system');
    const uName = adminUsername || (req?.admin?.username) || 'unknown';
    const aId = adminId || (req?.admin?.id) || null;

    const sql = `
      INSERT INTO admin_activity_logs (
        admin_id, admin_username, action, entity_type, entity_id,
        details, ip_address, user_agent, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP)
      RETURNING *
    `;

    const res = await query(sql, [
      aId,
      uName,
      action,
      entityType,
      String(entityId),
      JSON.stringify(details || {}),
      clientIp,
      agent
    ]);

    return res.rows[0];
  } catch (err) {
    // Audit logs shouldn't break core business transactions, but should be logged to console
    console.error('⚠️ [AuditLog] Failed to record administrative audit log:', err.message);
    return null;
  }
}

/**
 * Retrieves paginated audit activity logs with filtering.
 */
export async function getActivityLogs(options = {}) {
  const page = Math.max(1, parseInt(options.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(options.limit, 10) || 20));
  const offset = (page - 1) * limit;

  const conditions = [];
  const params = [];
  let paramIndex = 1;

  if (options.adminId) {
    conditions.push(`admin_id = $${paramIndex++}`);
    params.push(parseInt(options.adminId, 10));
  }

  if (options.entityType) {
    conditions.push(`LOWER(entity_type) = LOWER($${paramIndex++})`);
    params.push(options.entityType);
  }

  if (options.entityId) {
    conditions.push(`entity_id = $${paramIndex++}`);
    params.push(String(options.entityId));
  }

  if (options.action) {
    conditions.push(`LOWER(action) = LOWER($${paramIndex++})`);
    params.push(options.action);
  }

  if (options.startDate) {
    conditions.push(`created_at >= $${paramIndex++}`);
    params.push(options.startDate);
  }

  if (options.endDate) {
    conditions.push(`created_at <= $${paramIndex++}`);
    params.push(options.endDate);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  // Get total count
  const countSql = `SELECT COUNT(*) as total FROM admin_activity_logs ${whereClause}`;
  const countRes = await query(countSql, params);
  const total = parseInt(countRes.rows[0]?.total || 0, 10);

  // Get logs ordered by created_at DESC
  const querySql = `
    SELECT
      id,
      admin_id,
      admin_username,
      action,
      entity_type,
      entity_id,
      details,
      ip_address,
      user_agent,
      created_at
    FROM admin_activity_logs
    ${whereClause}
    ORDER BY created_at DESC
    LIMIT $${paramIndex++} OFFSET $${paramIndex++}
  `;

  params.push(limit, offset);
  const result = await query(querySql, params);

  return {
    logs: result.rows,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    }
  };
}

