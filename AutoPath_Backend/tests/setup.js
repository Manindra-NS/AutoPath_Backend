import { checkConnection } from '../src/config/database.js';
import { adminLogin } from '../src/services/adminService.js';
import { config } from '../src/config/environment.js';

let isSetup = false;
let cachedToken = null;

export async function setupTestEnvironment() {
  if (isSetup) {
    return { token: cachedToken };
  }

  process.env.NODE_ENV = 'test';
  config.auth.requireAuthForContributions = false;

  // Connect strictly to the configured PostgreSQL DATABASE_URL (no pg-mem fallback)
  await checkConnection();

  // Obtain admin authentication token for tests
  const authRes = await adminLogin(config.admin.username, config.admin.password);
  cachedToken = authRes.token;
  isSetup = true;

  return { token: cachedToken };
}
