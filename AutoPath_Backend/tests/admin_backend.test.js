import test, { before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import app from '../src/app.js';
import { setupTestEnvironment } from './setup.js';
import { query } from '../src/config/database.js';

/**
 * In-process HTTP request simulator for Express.
 */
function mockRequest(app, method, url, options = {}) {
  return new Promise((resolve, reject) => {
    const { headers = {}, body = null, cookies = null } = options;

    const req = new EventEmitter();
    req.method = method.toUpperCase();
    const parsedUrl = new URL(url, 'http://localhost:5000');
    req.url = parsedUrl.pathname + parsedUrl.search;
    req.originalUrl = req.url;
    req.socket = { remoteAddress: '127.0.0.1' };
    req.connection = req.socket;
    req.headers = {
      'content-type': 'application/json',
      accept: 'application/json',
      ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
    };
    if (cookies) {
      req.cookies = cookies;
      req.headers.cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    }
    req.query = Object.fromEntries(parsedUrl.searchParams);
    req.body = body || {};

    const resHeaders = {};
    let statusCode = 200;
    let resBody = '';

    const res = {
      statusCode: 200,
      status(code) {
        statusCode = code;
        this.statusCode = code;
        return this;
      },
      setHeader(name, val) {
        resHeaders[name.toLowerCase()] = val;
        return this;
      },
      getHeader(name) {
        return resHeaders[name.toLowerCase()];
      },
      removeHeader(name) {
        delete resHeaders[name.toLowerCase()];
        return this;
      },
      hasHeader(name) {
        return Object.prototype.hasOwnProperty.call(resHeaders, name.toLowerCase());
      },
      getHeaders() {
        return resHeaders;
      },
      set(name, val) {
        return this.setHeader(name, val);
      },
      cookie(name, val, options) {
        resHeaders['set-cookie'] = `${name}=${val}; Path=/; HttpOnly`;
      },
      clearCookie(name) {
        resHeaders['set-cookie'] = `${name}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
      },
      json(data) {
        resHeaders['content-type'] = 'application/json';
        resBody = JSON.stringify(data);
        resolve({
          status: statusCode,
          headers: resHeaders,
          body: data,
          json: async () => data
        });
      },
      send(data) {
        resBody = data;
        resolve({
          status: statusCode,
          headers: resHeaders,
          body: data,
          json: async () => (typeof data === 'string' ? JSON.parse(data) : data)
        });
      },
      end(data) {
        if (data) resBody = data;
        resolve({
          status: statusCode,
          headers: resHeaders,
          body: resBody,
          json: async () => (typeof resBody === 'string' ? JSON.parse(resBody) : resBody)
        });
      }
    };

    try {
      app(req, res, (err) => {
        if (err) return reject(err);
        resolve({ status: statusCode, headers: resHeaders, body: resBody });
      });
    } catch (e) {
      reject(e);
    }
  });
}

describe('Complete Secure AutoPath Administrative Backend Tests', () => {
  let adminToken = null;

  before(async () => {
    const env = await setupTestEnvironment();
    adminToken = env.token;
  });

  // ==========================================================================
  // 1. ADMIN AUTHENTICATION TESTS
  // ==========================================================================
  describe('1. Admin Authentication & Session Management', () => {
    test('POST /api/admin/auth/login succeeds with valid credentials and sets cookie', async () => {
      const res = await mockRequest(app, 'POST', '/api/admin/auth/login', {
        body: {
          username: 'admin',
          password: 'Admin@AutoPath2026'
        }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.ok(res.body.data.token, 'Must return JWT token');
      assert.equal(res.body.data.admin.username, 'admin');
      assert.ok(res.headers['set-cookie'], 'Must set HTTP-only cookie');
      assert.equal(res.body.data.admin.password_hash, undefined, 'Password hash must NEVER be exposed');
    });

    test('POST /api/admin/auth/login fails (401) with incorrect password', async () => {
      const res = await mockRequest(app, 'POST', '/api/admin/auth/login', {
        body: {
          username: 'admin',
          password: 'BadPassword999'
        }
      });

      assert.equal(res.status, 401);
      assert.equal(res.body.success, false);
    });

    test('POST /api/admin/auth/login rejects empty credentials (400)', async () => {
      const res = await mockRequest(app, 'POST', '/api/admin/auth/login', {
        body: {}
      });

      assert.equal(res.status, 400);
      assert.equal(res.body.success, false);
    });

    test('GET /api/admin/auth/me returns current admin profile via Bearer token', async () => {
      const res = await mockRequest(app, 'GET', '/api/admin/auth/me', {
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.admin.username, 'admin');
      assert.equal(res.body.data.admin.password_hash, undefined);
    });

    test('GET /api/admin/auth/me succeeds via HTTP-only cookie', async () => {
      const res = await mockRequest(app, 'GET', '/api/admin/auth/me', {
        cookies: { autopath_admin_token: adminToken }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.admin.username, 'admin');
    });

    test('POST /api/admin/auth/logout clears cookie and returns success', async () => {
      const res = await mockRequest(app, 'POST', '/api/admin/auth/logout', {
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.ok(res.headers['set-cookie'].includes('Expires=Thu, 01 Jan 1970'));
    });

    test('Admin endpoints reject requests without authorization (401)', async () => {
      const res = await mockRequest(app, 'GET', '/api/admin/routes');
      assert.equal(res.status, 401);
      assert.equal(res.body.success, false);
    });
  });

  // ==========================================================================
  // 2. DASHBOARD API TESTS
  // ==========================================================================
  describe('2. Admin Dashboard Statistics & Activity', () => {
    test('GET /api/admin/dashboard/stats returns real PostgreSQL data counts', async () => {
      const res = await mockRequest(app, 'GET', '/api/admin/dashboard/stats', {
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.ok(res.body.data.routes);
      assert.ok(typeof res.body.data.routes.total === 'number');
      assert.ok(typeof res.body.data.routes.active === 'number');
      assert.ok(res.body.data.contributions);
      assert.ok(res.body.data.stops);
      assert.ok(Array.isArray(res.body.data.recently_added_routes));
      assert.ok(Array.isArray(res.body.data.recent_activity));
    });

    test('GET /api/admin/dashboard/recent-activity returns activity log entries', async () => {
      const res = await mockRequest(app, 'GET', '/api/admin/dashboard/recent-activity?limit=10', {
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.ok(Array.isArray(res.body.data));
    });
  });

  // ==========================================================================
  // 3. COMPLETE ROUTE MANAGEMENT TESTS
  // ==========================================================================
  describe('3. Complete Route CRUD & Management', () => {
    const testRouteId = 'test-admin-route-crud';

    test('POST /api/admin/routes creates new route with points and stops', async () => {
      const res = await mockRequest(app, 'POST', '/api/admin/routes', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          id: testRouteId,
          route_name: 'Admin Test Corridor',
          subtitle: 'Via Testing Lane',
          source_stop_id: 'ruby-more',
          destination_stop_id: 'gariahat',
          fare_fixed: '₹16 Fixed',
          fare_range: '₹14 - ₹16',
          distance: '~4.2 km',
          distance_km: 4.2,
          est_travel: '16m',
          intermediate_points: [
            { sequence_number: 1, latitude: 22.5134, longitude: 88.3995 },
            { sequence_number: 2, latitude: 22.5170, longitude: 88.3800 },
            { sequence_number: 3, latitude: 22.5190, longitude: 88.3645 }
          ],
          intermediate_stops: [
            { name: 'Midway Auto Boarding', lat: 22.5170, lng: 88.3800, order: 2, is_stand: false }
          ]
        }
      });

      assert.equal(res.status, 201);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.id, testRouteId);
    });

    test('GET /api/admin/routes lists all routes with pagination and filter', async () => {
      const res = await mockRequest(app, 'GET', '/api/admin/routes?status=active&search=Admin Test', {
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.ok(res.body.data.length >= 1);
      assert.equal(res.body.data[0].id, testRouteId);
      assert.ok(res.body.data[0].points_count >= 3);
    });

    test('GET /api/admin/routes/:id fetches individual route with complete details', async () => {
      const res = await mockRequest(app, 'GET', `/api/admin/routes/${testRouteId}`, {
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.id, testRouteId);
      assert.equal(res.body.data.points.length, 3);
      assert.ok(res.body.data.source_name);
      assert.ok(res.body.data.destination_name);
    });

    test('PUT /api/admin/routes/:id updates route details', async () => {
      const res = await mockRequest(app, 'PUT', `/api/admin/routes/${testRouteId}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          route_name: 'Admin Test Corridor (Updated Name)',
          fare_fixed: '₹18 Fixed'
        }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.route_name, 'Admin Test Corridor (Updated Name)');
    });

    test('PATCH /api/admin/routes/:id/fare updates fare and distance fields', async () => {
      const res = await mockRequest(app, 'PATCH', `/api/admin/routes/${testRouteId}/fare`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          fare_fixed: '₹20 Fixed',
          fare_range: '₹18 - ₹20',
          distance: '~4.8 km',
          distance_km: 4.8
        }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.fare_fixed, '₹20 Fixed');
      assert.equal(parseFloat(res.body.data.distance_km), 4.8);
    });

    test('PATCH /api/admin/routes/:id/status toggles route active state', async () => {
      const deact = await mockRequest(app, 'PATCH', `/api/admin/routes/${testRouteId}/status`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { is_active: false }
      });

      assert.equal(deact.status, 200);
      assert.equal(deact.body.route.is_active, false);

      const react = await mockRequest(app, 'PATCH', `/api/admin/routes/${testRouteId}/status`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { is_active: true }
      });

      assert.equal(react.status, 200);
      assert.equal(react.body.route.is_active, true);
    });
  });

  // ==========================================================================
  // 4. INTERMEDIATE POINTS & PASSENGER STOPS TESTS
  // ==========================================================================
  describe('4. Intermediate Coordinates & Passenger Stops Management', () => {
    const routeId = 'test-admin-route-crud';

    test('GET /api/admin/routes/:id/points returns ordered coordinates', async () => {
      const res = await mockRequest(app, 'GET', `/api/admin/routes/${routeId}/points`, {
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.length, 3);
      assert.equal(res.body.data[0].sequence_number, 1);
    });

    test('POST /api/admin/routes/:id/points adds an intermediate coordinate', async () => {
      const res = await mockRequest(app, 'POST', `/api/admin/routes/${routeId}/points`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          points: [
            { latitude: 22.5185, longitude: 88.3700 }
          ]
        }
      });

      assert.equal(res.status, 201);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.length, 1);
    });

    test('PATCH /api/admin/routes/:id/points/reorder reorders points sequence', async () => {
      const currentPts = await mockRequest(app, 'GET', `/api/admin/routes/${routeId}/points`, {
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      const pList = currentPts.body.data;
      // Reverse order
      const reversed = pList.map((p, idx) => ({ id: p.id, sequence_number: pList.length - idx }));

      const res = await mockRequest(app, 'PATCH', `/api/admin/routes/${routeId}/points/reorder`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { points: reversed }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
    });

    test('GET /api/admin/routes/:id/stops returns passenger stops along route', async () => {
      const res = await mockRequest(app, 'GET', `/api/admin/routes/${routeId}/stops`, {
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.ok(Array.isArray(res.body.data));
    });

    test('POST /api/admin/routes/:id/stops adds a passenger stop along route', async () => {
      const res = await mockRequest(app, 'POST', `/api/admin/routes/${routeId}/stops`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          stop_name: 'New Intermediate Stand',
          latitude: 22.5165,
          longitude: 88.3820,
          is_stand: true
        }
      });

      assert.equal(res.status, 201);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.stop_name, 'New Intermediate Stand');
    });
  });

  // ==========================================================================
  // 5. STOPPAGE (STOPS) MANAGEMENT TESTS
  // ==========================================================================
  describe('5. Stoppage (Stops) Management & Referential Integrity', () => {
    const newStopId = 'admin-test-terminal';

    test('POST /api/admin/stops creates a new auto stand', async () => {
      const res = await mockRequest(app, 'POST', '/api/admin/stops', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          id: newStopId,
          name: 'Admin Test Terminal',
          bengali_name: 'অ্যাডমিন টেস্ট টার্মিনাল',
          latitude: 22.5300,
          longitude: 88.3750,
          coords_description: 'Test Area Terminal',
          is_stand: true
        }
      });

      assert.equal(res.status, 201);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.id, newStopId);
    });

    test('GET /api/admin/stops lists stoppages with search', async () => {
      const res = await mockRequest(app, 'GET', `/api/admin/stops?search=Admin Test Terminal`, {
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.ok(res.body.data.length >= 1);
      assert.equal(res.body.data[0].id, newStopId);
    });

    test('GET /api/admin/stops/:id/routes returns connected routes', async () => {
      const res = await mockRequest(app, 'GET', '/api/admin/stops/ruby-more/routes', {
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.ok(Array.isArray(res.body.data.departing_routes));
      assert.ok(res.body.data.departing_routes.length >= 1);
    });

    test('DELETE /api/admin/stops/:id prevents deletion when referenced by routes (409 Conflict)', async () => {
      // ruby-more is referenced by active routes
      const res = await mockRequest(app, 'DELETE', '/api/admin/stops/ruby-more?permanent=true', {
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      assert.equal(res.status, 409);
      assert.equal(res.body.success, false);
      assert.ok(res.body.error.includes('referenced by'));
    });

    test('DELETE /api/admin/stops/:id deletes unreferenced stop safely', async () => {
      const res = await mockRequest(app, 'DELETE', `/api/admin/stops/${newStopId}?permanent=true`, {
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
    });
  });

  // ==========================================================================
  // 6. ROUTE CONTRIBUTION APPROVAL SYSTEM TESTS
  // ==========================================================================
  describe('6. Community Contribution Review, Edit & Approval', () => {
    let subId = null;

    before(async () => {
      // Create a pending contribution
      const res = await mockRequest(app, 'POST', '/api/contributions', {
        body: {
          start_name: 'Kasba Depot',
          end_name: 'Santoshpur Connector',
          start_latitude: 22.5080,
          start_longitude: 88.3840,
          end_latitude: 22.4950,
          end_longitude: 88.3880,
          route_points: [
            { sequence_number: 1, latitude: 22.5080, longitude: 88.3840 },
            { sequence_number: 2, latitude: 22.5010, longitude: 88.3860 },
            { sequence_number: 3, latitude: 22.4950, longitude: 88.3880 }
          ],
          estimated_fare: '15'
        }
      });
      subId = res.body.data.id;
    });

    test('GET /api/admin/contributions lists contributions with filter', async () => {
      const res = await mockRequest(app, 'GET', '/api/admin/contributions?status=pending', {
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.ok(res.body.data.length >= 1);
    });

    test('PUT /api/admin/contributions/:id allows admin to edit submitted details', async () => {
      const res = await mockRequest(app, 'PUT', `/api/admin/contributions/${subId}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          estimated_fare: '18',
          description: 'Updated corridor description before publishing'
        }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.estimated_fare, '18');
    });

    test('POST /api/admin/contributions/:id/approve approves and publishes route', async () => {
      const res = await mockRequest(app, 'POST', `/api/admin/contributions/${subId}/approve`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          verification_notes: 'Reviewed and verified corridor geometry.'
        }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.submission.status, 'approved');
      assert.ok(res.body.data.published_route.id);
    });
  });

  // ==========================================================================
  // 7. AUDIT ACTIVITY LOGS TESTS
  // ==========================================================================
  describe('7. Administrative Audit Activity Logs', () => {
    test('GET /api/admin/activity-logs returns recorded administrative audit logs', async () => {
      const res = await mockRequest(app, 'GET', '/api/admin/activity-logs?limit=20', {
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.ok(res.body.data.length >= 1, 'Should contain audit logs from earlier admin actions');

      const actions = res.body.data.map(l => l.action);
      assert.ok(actions.includes('ADMIN_LOGIN') || actions.includes('ROUTE_CREATE') || actions.includes('CONTRIBUTION_APPROVE'));
    });
  });

  // ==========================================================================
  // 8. CLEANUP & PUBLIC API BACKWARD COMPATIBILITY
  // ==========================================================================
  describe('8. Public API Backward Compatibility', () => {
    test('Public route search continues working flawlessly', async () => {
      const res = await mockRequest(app, 'GET', '/api/routes/search?from=Ruby&to=Gariahat');
      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.ok(res.body.data.length >= 1);
    });

    test('Public geometry endpoint continues working flawlessly', async () => {
      const res = await mockRequest(app, 'GET', '/api/routes/ruby-gariahat/geometry');
      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.route_id, 'ruby-gariahat');
    });

    test('DELETE /api/admin/routes/:id permanently cleans up test route and preserves shared stops', async () => {
      const res = await mockRequest(app, 'DELETE', '/api/admin/routes/test-admin-route-crud?permanent=true', {
        headers: { Authorization: `Bearer ${adminToken}` }
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);

      // Verify route is no longer accessible via public route API
      const publicRes = await mockRequest(app, 'GET', '/api/routes/test-admin-route-crud');
      assert.equal(publicRes.status, 404);

      // Verify route_points were cleanly removed
      const pointsRes = await query('SELECT count(*) as cnt FROM route_points WHERE route_id = $1', ['test-admin-route-crud']);
      assert.equal(parseInt(pointsRes.rows[0].cnt, 10), 0);

      // Verify route_stops were cleanly removed
      const routeStopsRes = await query('SELECT count(*) as cnt FROM route_stops WHERE route_id = $1', ['test-admin-route-crud']);
      assert.equal(parseInt(routeStopsRes.rows[0].cnt, 10), 0);

      // Verify main stops table records were NOT deleted (shared stoppage preservation)
      const stopCheck = await query('SELECT count(*) as cnt FROM stops WHERE id = $1', ['ruby-more']);
      assert.equal(parseInt(stopCheck.rows[0].cnt, 10), 1);
    });

    test('DELETE /api/admin/routes/:id succeeds on already-deactivated routes', async () => {
      // 1. Create a temporary route
      await mockRequest(app, 'POST', '/api/admin/routes', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          id: 'test-soft-to-hard-delete',
          name: 'Deactivation Lifecycle Test',
          sourceStopId: 'ruby-more',
          destinationStopId: 'gariahat'
        }
      });

      // 2. Soft-delete / deactivate the route
      const deactRes = await mockRequest(app, 'DELETE', '/api/admin/routes/test-soft-to-hard-delete', {
        headers: { Authorization: `Bearer ${adminToken}` }
      });
      assert.equal(deactRes.status, 200);

      // 3. Permanently delete the already-deactivated route
      const permRes = await mockRequest(app, 'DELETE', '/api/admin/routes/test-soft-to-hard-delete?permanent=true', {
        headers: { Authorization: `Bearer ${adminToken}` }
      });
      assert.equal(permRes.status, 200);
      assert.equal(permRes.body.success, true);
    });
  });
});
