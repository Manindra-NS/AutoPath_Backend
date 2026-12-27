import crypto from 'crypto';
import pg from 'pg';
import { newDb } from 'pg-mem';
import { config } from './environment.js';

const { Pool } = pg;

let pool = null;
let memoryDb = null;
let isInMemory = false;

function createPgPool() {
  const poolConfig = config.db.connectionString
    ? {
        connectionString: config.db.connectionString,
        ssl: config.db.ssl,
        max: config.db.max,
        idleTimeoutMillis: config.db.idleTimeoutMillis,
        connectionTimeoutMillis: config.db.connectionTimeoutMillis || 10000
      }
    : {
        host: config.db.host,
        port: config.db.port,
        user: config.db.user,
        password: config.db.password,
        database: config.db.database,
        ssl: config.db.ssl,
        max: config.db.max,
        idleTimeoutMillis: config.db.idleTimeoutMillis,
        connectionTimeoutMillis: config.db.connectionTimeoutMillis || 10000
      };

  return new Pool(poolConfig);
}

/**
 * Initializes in-memory PostgreSQL instance using pg-mem.
 * Useful for automated tests and standalone development when local PG is not running.
 */
export function initInMemoryDb() {
  memoryDb = newDb();
  
  // Register necessary mock functions for pg-mem (impure: true prevents result caching across rows)
  memoryDb.public.registerFunction({
    name: 'current_timestamp',
    args: [],
    returns: memoryDb.public.getType('timestamp with time zone'),
    impure: true,
    implementation: () => new Date()
  });

  memoryDb.public.registerFunction({
    name: 'gen_random_uuid',
    args: [],
    returns: memoryDb.public.getType('text'),
    impure: true,
    implementation: () => crypto.randomUUID()
  });

  isInMemory = true;
  const adapter = memoryDb.adapters.createPg();
  pool = new adapter.Pool();
  console.log('⚡ [Database] Initialized in-memory PostgreSQL adapter (pg-mem).');
  return pool;
}

/**
 * Get or initialize the active database pool.
 */
export function getPool() {
  if (!pool) {
    pool = createPgPool();
  }
  return pool;
}

/**
 * Executes a query with parameters using the active database pool.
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
 * Tests the database connection against the configured PostgreSQL database.
 * Normal startup (development/production) NEVER falls back to in-memory storage
 * and NEVER executes automatic seed/demo data creation.
 * In-memory pg-mem is permitted strictly during explicit automated test runs
 * (NODE_ENV === 'test' or USE_MEMORY_DB === 'true').
 */
export async function checkConnection() {
  if (isInMemory) {
    return {
      connected: true,
      inMemory: true,
      database: 'pg-mem (in-memory test DB)',
      user: 'test',
      host: 'memory'
    };
  }
  try {
    const testPool = getPool();
    const res = await testPool.query('SELECT current_database() AS database, current_user AS db_user');
    const row = res.rows?.[0] || {};
    return {
      connected: true,
      inMemory: false,
      database: row.database || config.db.database,
      user: row.db_user || config.db.user,
      host: config.db.connectionString ? 'DATABASE_URL' : `${config.db.host}:${config.db.port}`
    };
  } catch (err) {
    if (process.env.NODE_ENV === 'test' || process.env.USE_MEMORY_DB === 'true') {
      const target = config.db.connectionString || `${config.db.host}:${config.db.port}`;
      console.warn(`⚠️ [Database] PostgreSQL not reachable at ${target}. Using in-memory pg-mem strictly for tests.`);
      initInMemoryDb();
      return { connected: true, inMemory: true, database: 'pg-mem (in-memory test DB)' };
    }
    const target = config.db.connectionString
      ? 'DATABASE_URL'
      : `${config.db.host}:${config.db.port}/${config.db.database}`;
    const enhancedErr = new Error(
      `Failed to connect to PostgreSQL database (${target}): ${err.message || err.code || err}`
    );
    enhancedErr.code = err.code || 'DB_CONNECTION_ERROR';
    enhancedErr.cause = err;
    throw enhancedErr;
  }
}

/**
 * Closes the database pool.
 */
export async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
    isInMemory = false;
  }
}

export { pool, isInMemory };

