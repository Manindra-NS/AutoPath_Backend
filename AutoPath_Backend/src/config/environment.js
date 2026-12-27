import dotenv from 'dotenv';
dotenv.config();

const connectionString = process.env.DATABASE_URL ? process.env.DATABASE_URL.trim() : null;
const isProduction = (process.env.NODE_ENV || 'development') === 'production';
const isSupabaseUrl = Boolean(connectionString && /supabase\.(co|com)/i.test(connectionString));

// Always use SSL for Supabase and in production unless explicitly disabled outside production
const useDbSsl =
  process.env.DB_SSL === 'true' ||
  isSupabaseUrl ||
  (isProduction && process.env.DB_SSL !== 'false');

export const config = {
  port: parseInt(process.env.PORT, 10) || 5000,
  nodeEnv: process.env.NODE_ENV || 'development',
  corsOrigins: process.env.CORS_ORIGIN 
    ? process.env.CORS_ORIGIN.split(',').map(s => s.trim()) 
    : ['http://localhost:5173', 'http://127.0.0.1:5173'],

  // Supabase PostgreSQL Database Configuration
  db: {
    connectionString,
    ssl: useDbSsl ? { rejectUnauthorized: false } : false,
    max: parseInt(process.env.DB_MAX_CONNECTIONS, 10) || 20,
    idleTimeoutMillis: parseInt(process.env.DB_IDLE_TIMEOUT_MS, 10) || 30000,
    connectionTimeoutMillis: parseInt(process.env.DB_CONNECTION_TIMEOUT_MS, 10) || 10000
  },

  // Admin JWT Configuration
  jwt: {
    secret: process.env.JWT_SECRET || 'autopath_super_secret_jwt_key_2026_kolkata_routes',
    expiresIn: process.env.JWT_EXPIRES_IN || '24h'
  },

  // User Session JWT Configuration (separate secret recommended so user and admin tokens stay isolated)
  userJwt: {
    secret: process.env.USER_JWT_SECRET || process.env.JWT_SECRET || 'autopath_super_secret_user_jwt_key_2026',
    expiresIn: process.env.USER_JWT_EXPIRES_IN || '7d',
    cookieName: 'autopath_user_token'
  },

  // Feature Flags & Cookie Security
  auth: {
    // Set REQUIRE_AUTH_FOR_CONTRIBUTIONS=true in .env to require Google sign-in for contributions
    requireAuthForContributions: process.env.REQUIRE_AUTH_FOR_CONTRIBUTIONS === 'true',
    cookieSameSite: process.env.AUTH_COOKIE_SAME_SITE || 'lax',
    cookieSecure: process.env.AUTH_COOKIE_SECURE !== undefined
      ? process.env.AUTH_COOKIE_SECURE === 'true'
      : (process.env.NODE_ENV === 'production'),
    rateLimitWindowMs: parseInt(process.env.AUTH_RATE_LIMIT_WINDOW_MS, 10) || 15 * 60 * 1000,
    rateLimitMax: parseInt(process.env.AUTH_RATE_LIMIT_MAX, 10) || 20
  },

  // Google OAuth 2.0 / Google Identity Services Configuration
  googleAuth: {
    clientId: (process.env.GOOGLE_CLIENT_ID || '').trim(),
    clientSecret: (process.env.GOOGLE_CLIENT_SECRET || '').trim(),
    callbackUrl: (process.env.GOOGLE_CALLBACK_URL || 'http://localhost:5000/api/auth/google/callback').trim(),
    stateSecret: process.env.GOOGLE_OAUTH_STATE_SECRET || process.env.USER_JWT_SECRET || process.env.JWT_SECRET || 'autopath_oauth_state_secret_2026',
    frontendSuccessUrl: (process.env.GOOGLE_AUTH_SUCCESS_REDIRECT || '').trim(),
    frontendFailureUrl: (process.env.GOOGLE_AUTH_FAILURE_REDIRECT || '').trim(),
    allowedOrigins: process.env.GOOGLE_ALLOWED_ORIGINS
      ? process.env.GOOGLE_ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean)
      : [],
    allowedRedirectUrls: process.env.GOOGLE_ALLOWED_REDIRECT_URLS
      ? process.env.GOOGLE_ALLOWED_REDIRECT_URLS.split(',').map(s => s.trim()).filter(Boolean)
      : [],
    scopes: ['openid', 'email', 'profile']
  },

  // Default Admin Seed / Bootstrap Configuration
  admin: {
    username: process.env.ADMIN_BOOTSTRAP_USERNAME || process.env.ADMIN_DEFAULT_USERNAME || 'admin',
    email: process.env.ADMIN_BOOTSTRAP_EMAIL || process.env.ADMIN_DEFAULT_EMAIL || 'admin@autopath.kolkata.in',
    password: process.env.ADMIN_BOOTSTRAP_PASSWORD || process.env.ADMIN_DEFAULT_PASSWORD || 'Admin@AutoPath2026'
  },

  // Service Area Boundaries (Kolkata Metropolitan Area)
  serviceArea: {
    name: process.env.SERVICE_AREA_NAME || 'Kolkata Metropolitan Area',
    minLat: parseFloat(process.env.SERVICE_AREA_MIN_LAT) || 22.10,
    maxLat: parseFloat(process.env.SERVICE_AREA_MAX_LAT) || 23.10,
    minLng: parseFloat(process.env.SERVICE_AREA_MIN_LNG) || 88.00,
    maxLng: parseFloat(process.env.SERVICE_AREA_MAX_LNG) || 89.00
  },

  // Community Contribution Settings & Protection
  contribution: {
    rateLimitWindowMs: parseInt(process.env.CONTRIBUTION_RATE_LIMIT_WINDOW_MS, 10) || 15 * 60 * 1000, // 15 minutes
    rateLimitMax: parseInt(process.env.CONTRIBUTION_RATE_LIMIT_MAX, 10) || 15, // max 15 submissions per window per IP
    minRouteDistanceKm: parseFloat(process.env.CONTRIBUTION_MIN_DISTANCE_KM) || 0.15, // min 150m
    maxRouteDistanceKm: parseFloat(process.env.CONTRIBUTION_MAX_DISTANCE_KM) || 45.0, // max 45km
    maxPointSpacingKm: parseFloat(process.env.CONTRIBUTION_MAX_POINT_SPACING_KM) || 15.0 // max 15km between consecutive points
  },

  // Public Nearby Discovery Settings & Rate Limit
  discovery: {
    defaultRadiusMeters: 100,
    minRadiusMeters: 25,
    maxRadiusMeters: 1000,
    rateLimitWindowMs: parseInt(process.env.DISCOVERY_RATE_LIMIT_WINDOW_MS, 10) || 60 * 1000, // 1 minute
    rateLimitMax: parseInt(process.env.DISCOVERY_RATE_LIMIT_MAX, 10) || 60 // max 60 lookups per minute per IP
  }
};

