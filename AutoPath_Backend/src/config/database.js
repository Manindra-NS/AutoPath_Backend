import pg from 'pg';
import { config } from './environment.js';

const { Pool } = pg;

let pool = null;

function assertDatabaseConfig() {
  if (!config.db.connectionString) {
    const err = new Error(
      'Missing DATABASE_URL environment variable. Configure your Supabase PostgreSQL connection string in DATABASE_URL (and set DB_SSL=true in production).'
    );
    err.code = 'DB_CONNECTION_ERROR';
    throw err;
  }
}

function createPgPool() {
  assertDatabaseConfig();

  return new Pool({
    connectionString: config.db.connectionString,
    ssl: config.db.ssl,
    max: config.db.max,
    idleTimeoutMillis: config.db.idleTimeoutMillis,
    connectionTimeoutMillis: config.db.connectionTimeoutMillis || 10000
  });
}

/**
 * Get or initialize the active PostgreSQL database pool (Supabase).
 */
export function getPool() {
  if (!pool) {
    pool = createPgPool();
  }
  return pool;
}

/**
 * Executes a parameterized query using the active PostgreSQL pool.
 * @param {string} text - SQL query text
 * @param {Array} params - Query parameters
 * @returns {Promise<pg.QueryResult>}
 */
export async function query(text, params = []) {
  const activePool = getPool();
  return activePool.query(text, params);
}

/**
 * Acquires a client from the pool for manual transaction management.
 * @returns {Promise<pg.PoolClient>}
 */
export async function getClient() {
  const activePool = getPool();
  return activePool.connect();
}

/**
 * Executes a callback within a managed transaction.
 * Automatically runs BEGIN, COMMIT on success, or ROLLBACK on error.
 * @param {Function} callback - Async function receiving (client)
 * @returns {Promise<any>}
 */
export async function transaction(callback) {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Verifies the connection to the configured Supabase PostgreSQL database.
 * Fails loudly if DATABASE_URL is missing or unreachable — never falls back to
 * in-memory storage and never executes automatic seed/demo data creation.
 */
export async function checkConnection() {
  assertDatabaseConfig();

  try {
    const testPool = getPool();
    const res = await testPool.query(
      'SELECT current_database() AS database, current_user AS db_user'
    );
    const row = res.rows?.[0] || {};
    return {
      connected: true,
      database: row.database || 'postgres',
      user: row.db_user || 'postgres',
      host: 'DATABASE_URL'
    };
  } catch (err) {
    const enhancedErr = new Error(
      `Failed to connect to Supabase PostgreSQL database (DATABASE_URL): ${err.message || err.code || err}`
    );
    enhancedErr.code = err.code || 'DB_CONNECTION_ERROR';
    enhancedErr.cause = err;
    throw enhancedErr;
  }
}

/**
 * Closes the PostgreSQL connection pool.
 */
export async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

export { pool };
