import test, { before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import app from '../src/app.js';
import { setupTestEnvironment } from './setup.js';
import { query } from '../src/config/database.js';
import {
  calculateHaversineMeters,
  distancePointToSegmentMeters
} from '../src/services/discoveryService.js';
import { createDiscoveryLimiter } from '../src/middleware/rateLimiter.js';

function mockRequest(expressApp, method, url, { headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method.toUpperCase();
    const parsedUrl = new URL(url, 'http://localhost:5000');
    req.url = parsedUrl.pathname + parsedUrl.search;
    req.originalUrl = req.url;
    req.path = parsedUrl.pathname;
    req.socket = { remoteAddress: '127.0.0.1' };
    req.connection = req.socket;
    req.ip = '127.0.0.1';
    req.headers = {
      accept: 'application/json',
      ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
    };
    req.query = Object.fromEntries(parsedUrl.searchParams);
    req.body = {};

    const resHeaders = {};
    let statusCode = 200;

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
      json(data) {
        resHeaders['content-type'] = 'application/json';
        resolve({ status: statusCode, headers: resHeaders, body: data });
      },
      send(data) {
        resolve({ status: statusCode, headers: resHeaders, body: data });
      },
      end(data) {
        resolve({ status: statusCode, headers: resHeaders, body: data || null });
      }
    };

    try {
      expressApp(req, res, (err) => {
        if (err) return reject(err);
        resolve({ status: statusCode, headers: resHeaders, body: null });
      });
    } catch (e) {
      reject(e);
    }
  });
}

describe('Nearby Discovery API (GET /api/discovery/nearby)', () => {
  before(async () => {
    await setupTestEnvironment();

    // Seed dedicated fixtures to verify ordering, inactive exclusion, non-stand exclusion,
    // corridor-only intersection (including long segment crossing the circle), and privacy.
    await query(
      `INSERT INTO stops (id, stop_name, bengali_name, latitude, longitude, is_stand, is_active, contributed_by_user_id)
       VALUES
         ('disc-near', 'Discovery Near Stand', 'কাছের স্ট্যান্ড', 22.8002, 88.4000, TRUE, TRUE, NULL),
         ('disc-far', 'Discovery Far Stand', NULL, 22.8007, 88.4000, TRUE, TRUE, NULL),
         ('disc-inactive', 'Discovery Inactive Stand', 'নিষ্ক্রিয়', 22.80005, 88.4000, TRUE, FALSE, NULL),
         ('disc-nonstand', 'Discovery Non-Stand Stop', 'মাঝের স্টপ', 22.80002, 88.4000, FALSE, TRUE, NULL),
         ('disc-corridor-a', 'Corridor West End', NULL, 22.8200, 88.4000, TRUE, TRUE, NULL),
         ('disc-corridor-b', 'Corridor East End', NULL, 22.8200, 88.4200, TRUE, TRUE, NULL)`
    );

    // Active route serving disc-near & disc-far
    await query(
      `INSERT INTO routes (id, route_code, route_name, bengali_name, source_stop_id, destination_stop_id, is_active, is_bidirectional)
       VALUES
         ('disc-route-stand', 'DR-1', 'Discovery Near – Discovery Far', 'ডিসকভারি ১', 'disc-near', 'disc-far', TRUE, TRUE),
         ('disc-route-inactive', 'DR-2', 'Discovery Inactive Route', NULL, 'disc-inactive', 'disc-far', FALSE, TRUE),
         ('disc-route-long-corridor', 'DR-3', 'Corridor West – Corridor East', NULL, 'disc-corridor-a', 'disc-corridor-b', TRUE, TRUE)`
    );

    // Long straight corridor (~2 km long) passing right through (22.8200, 88.4100),
    // with both endpoints ~1 km away outside the 100 m circle.
    await query(
      `INSERT INTO route_points (route_id, sequence_number, latitude, longitude)
       VALUES
         ('disc-route-stand', 1, 22.8002, 88.4000),
         ('disc-route-stand', 2, 22.8007, 88.4000),
         ('disc-route-long-corridor', 1, 22.8200, 88.4000),
         ('disc-route-long-corridor', 2, 22.8200, 88.4200)`
    );

    // Pending contribution near (22.8000, 88.4000) — must never appear in discovery results
    await query(
      `INSERT INTO route_submissions (
         id, start_name, end_name, start_latitude, start_longitude,
         end_latitude, end_longitude, route_points, submitted_by, status, verification_notes
       ) VALUES (
         'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Pending Start', 'Pending End',
         22.8000, 88.4000, 22.8050, 88.4050,
         '[{"latitude":22.8000,"longitude":88.4000,"sequence":1},{"latitude":22.8050,"longitude":88.4050,"sequence":2}]'::jsonb,
         'secret-contributor@example.com', 'pending', 'Internal moderation note'
       )`
    );
  });

  test('1. Coordinate close to an existing stand returns stand, distanceMeters, and serving route', async () => {
    // ruby-more is at [22.5134, 88.3995] in seeded test DB; query ~22m north
    const res = await mockRequest(app, 'GET', '/api/discovery/nearby?lat=22.5136&lng=88.3995');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.center, { lat: 22.5136, lng: 88.3995 });
    assert.equal(res.body.radiusMeters, 100);
    assert.ok(res.headers['x-ratelimit-limit'], 'Rate limit header must be present');

    const ruby = res.body.nearbyStands.find(s => s.id === 'ruby-more');
    assert.ok(ruby, 'Ruby More should be found within 100m');
    assert.equal(ruby.name, 'Ruby More');
    assert.ok(ruby.bengaliName);
    assert.equal(ruby.latitude, 22.5134);
    assert.equal(ruby.longitude, 88.3995);
    assert.equal(ruby.isActive, true);
    const expectedDist = calculateHaversineMeters(22.5136, 88.3995, 22.5134, 88.3995);
    assert.ok(Math.abs(ruby.distanceMeters - expectedDist) < 0.05);

    assert.equal(res.body.counts.stands, res.body.nearbyStands.length);
    assert.equal(res.body.counts.routes, res.body.nearbyRoutes.length);
    assert.ok(res.body.nearbyRoutes.length >= 1, 'Routes serving Ruby More should be returned');
    assert.ok(res.body.nearbyRoutes.every(r => r.isActive === true));
    assert.ok(res.body.nearbyRoutes.every(r => r.matchedViaStand === true));
    assert.ok(res.body.nearbyRoutes.every(r => r.nearbyStandIds.includes('ruby-more')));
    assert.ok(res.body.nearbyRoutes.every(r => r.matchType === 'both' || r.matchType === 'nearby_stand'));
    assert.ok(res.body.nearbyRoutes.every(r => r.id !== 'nearby'));
    assert.ok(res.body.nearbyRoutes.every(r => Array.isArray(r.geometry) && r.geometry.length >= 2));
    assert.ok(res.body.nearbyRoutes.every(r => r.nearestPoint && Number.isFinite(r.nearestPoint.lat) && Number.isFinite(r.nearestPoint.lng)));
  });

  test('2. Multiple stands ordered nearest first; inactive stands, inactive routes, non-stands, and pending submissions excluded', async () => {
    const res = await mockRequest(app, 'GET', '/api/discovery/nearby?lat=22.8000&lng=88.4000&radius=100');
    assert.equal(res.status, 200);
    assert.equal(res.body.radiusMeters, 100);

    const ids = res.body.nearbyStands.map(s => s.id);
    assert.deepEqual(ids, ['disc-near', 'disc-far'], 'Must return only active stands ordered nearest first');
    assert.ok(res.body.nearbyStands[0].distanceMeters < res.body.nearbyStands[1].distanceMeters);
    assert.equal(res.body.nearbyStands[0].bengaliName, 'কাছের স্ট্যান্ড');
    assert.equal(res.body.nearbyStands[1].bengaliName, null);

    // Ensure inactive, non-stand, and pending records are excluded
    assert.equal(ids.includes('disc-inactive'), false);
    assert.equal(ids.includes('disc-nonstand'), false);

    const routeIds = res.body.nearbyRoutes.map(r => r.id);
    assert.deepEqual(routeIds, ['disc-route-stand']);
    assert.equal(routeIds.includes('disc-route-inactive'), false);
    assert.equal(res.body.nearbyRoutes[0].matchType, 'both');
    assert.equal(res.body.nearbyRoutes[0].matchedViaStand, true);
    assert.equal(res.body.nearbyRoutes[0].matchedViaCorridor, true);

    // Ensure no private/contributor/moderation data leaked
    const serialized = JSON.stringify(res.body);
    for (const forbidden of [
      'contributedByUserId',
      'contributed_by_user_id',
      'verification_notes',
      'submitted_by',
      'secret-contributor',
      'Internal moderation note',
      'reviewed_by',
      'metadata'
    ]) {
      assert.equal(serialized.includes(forbidden), false, `Must not expose ${forbidden}`);
    }
  });

  test('3. Long corridor segment intersecting the 100m circle is detected even when endpoints are far outside', async () => {
    // User is 40m north of midpoint (22.8200, 88.4100); both stands are ~1 km east/west
    const res = await mockRequest(app, 'GET', '/api/discovery/nearby?lat=22.82036&lng=88.4100&radius=100');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.nearbyStands, []);
    assert.equal(res.body.counts.stands, 0);
    assert.equal(res.body.counts.routes, 1);

    const r = res.body.nearbyRoutes[0];
    assert.equal(r.id, 'disc-route-long-corridor');
    assert.equal(r.matchType, 'corridor_intersection');
    assert.equal(r.matchedViaStand, false);
    assert.equal(r.matchedViaCorridor, true);
    assert.deepEqual(r.nearbyStandIds, []);
    assert.deepEqual(r.geometry, [[22.82, 88.4], [22.82, 88.42]]);
    assert.ok(r.nearestPoint, 'nearestPoint must be returned');
    assert.ok(Math.abs(r.nearestPoint.lat - 22.82) < 0.0001);
    assert.ok(Math.abs(r.nearestPoint.lng - 88.41) < 0.0001);

    const expectedSegDist = distancePointToSegmentMeters(22.82036, 88.4100, 22.8200, 88.4000, 22.8200, 88.4200);
    assert.ok(expectedSegDist > 30 && expectedSegDist < 50);
    assert.ok(Math.abs(r.corridorDistanceMeters - expectedSegDist) < 0.05);
    assert.ok(Math.abs(r.distanceMeters - expectedSegDist) < 0.05);
  });

  test('4. Coordinate with no stand or corridor within 100m returns valid empty arrays', async () => {
    const res = await mockRequest(app, 'GET', '/api/discovery/nearby?lat=22.5700&lng=88.3600&radius=100');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      center: { lat: 22.57, lng: 88.36 },
      radiusMeters: 100,
      nearbyStands: [],
      nearbyRoutes: [],
      counts: {
        stands: 0,
        routes: 0
      }
    });
  });

  test('5. Custom valid radii (25m, 1000m) are respected', async () => {
    // disc-near is ~22.2m away from 22.8000, 88.4000; disc-far is ~77.8m away
    const r25 = await mockRequest(app, 'GET', '/api/discovery/nearby?lat=22.8000&lng=88.4000&radius=25');
    assert.equal(r25.status, 200);
    assert.equal(r25.body.radiusMeters, 25);
    assert.deepEqual(r25.body.nearbyStands.map(s => s.id), ['disc-near']);

    // Test gapped sequence numbers on route_points (e.g. deleted point seq=2 -> 1, 3)
    await query(
      `INSERT INTO stops (id, stop_name, bengali_name, latitude, longitude, is_stand, is_active)
       VALUES
         ('disc-gap-a', 'Gap West End', NULL, 22.8400, 88.4000, TRUE, TRUE),
         ('disc-gap-b', 'Gap East End', NULL, 22.8400, 88.4200, TRUE, TRUE)`
    );
    await query(
      `INSERT INTO routes (id, route_code, route_name, source_stop_id, destination_stop_id, is_active, is_bidirectional)
       VALUES ('disc-route-gap', 'DR-GAP', 'Gap West – Gap East', 'disc-gap-a', 'disc-gap-b', TRUE, TRUE)`
    );
    await query(
      `INSERT INTO route_points (route_id, sequence_number, latitude, longitude)
       VALUES
         ('disc-route-gap', 1, 22.8400, 88.4000),
         ('disc-route-gap', 5, 22.8400, 88.4200)`
    );

    const rGap = await mockRequest(app, 'GET', '/api/discovery/nearby?lat=22.84036&lng=88.4100&radius=100');
    assert.equal(rGap.status, 200);
    assert.equal(rGap.body.nearbyStands.length, 0);
    assert.equal(rGap.body.nearbyRoutes.length, 1);
    assert.equal(rGap.body.nearbyRoutes[0].id, 'disc-route-gap');
    assert.equal(rGap.body.nearbyRoutes[0].matchType, 'corridor_intersection');

    const r1000 = await mockRequest(app, 'GET', '/api/discovery/nearby?lat=22.8000&lng=88.4000&radius=1000');
    assert.equal(r1000.status, 200);
    assert.equal(r1000.body.radiusMeters, 1000);
    assert.ok(r1000.body.nearbyStands.length >= 2);
  });

  test('6. Invalid lat, lng, and radius query parameters return HTTP 400 with clear errors', async () => {
    const invalidUrls = [
      '/api/discovery/nearby',
      '/api/discovery/nearby?lat=22.57',
      '/api/discovery/nearby?lng=88.36',
      '/api/discovery/nearby?lat=abc&lng=88.36',
      '/api/discovery/nearby?lat=22.57&lng=xyz',
      '/api/discovery/nearby?lat=91&lng=88.36',
      '/api/discovery/nearby?lat=-90.1&lng=88.36',
      '/api/discovery/nearby?lat=22.57&lng=181',
      '/api/discovery/nearby?lat=22.57&lng=-180.5',
      '/api/discovery/nearby?lat=22.57&lng=88.36&radius=24',
      '/api/discovery/nearby?lat=22.57&lng=88.36&radius=1001',
      '/api/discovery/nearby?lat=22.57&lng=88.36&radius=-50',
      '/api/discovery/nearby?lat=22.57&lng=88.36&radius=0',
      '/api/discovery/nearby?lat=22.57&lng=88.36&radius=wide'
    ];

    for (const url of invalidUrls) {
      const res = await mockRequest(app, 'GET', url);
      assert.equal(res.status, 400, `Expected 400 for ${url}, got ${res.status}`);
      assert.equal(res.body.success, false);
      assert.ok(res.body.message && res.body.message.length > 5);
    }
  });

  test('7. Discovery rate limiter enforces HTTP 429 when limit exceeded', async () => {
    const limiter = createDiscoveryLimiter({ windowMs: 60000, max: 2 });
    const makeRes = () => {
      const headers = {};
      return {
        headers,
        setHeader(k, v) { headers[k.toLowerCase()] = v; }
      };
    };
    const fakeReq = { headers: {}, ip: '198.51.100.10', socket: {} };

    let lastErr = null;
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => {
        limiter(fakeReq, makeRes(), (err) => {
          lastErr = err || null;
          resolve();
        });
      });
    }
    assert.ok(lastErr, 'Third request should be rate-limited');
    assert.equal(lastErr.statusCode, 429);
  });
});
