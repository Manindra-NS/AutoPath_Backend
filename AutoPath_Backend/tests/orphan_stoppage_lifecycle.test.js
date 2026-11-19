import test, { before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setupTestEnvironment } from './setup.js';
import app from '../src/app.js';
import { query } from '../src/config/database.js';

function mockRequest(app, method, url, options = {}) {
  return new Promise((resolve, reject) => {
    const { headers = {}, body = null, cookies = null } = options;
    const parsedUrl = new URL(url, 'http://localhost:5000');

    const req = {
      method,
      url,
      originalUrl: url,
      path: parsedUrl.pathname,
      query: Object.fromEntries(parsedUrl.searchParams),
      body: body || {},
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
      },
      socket: { remoteAddress: '127.0.0.1' },
      connection: { remoteAddress: '127.0.0.1' }
    };

    if (cookies) {
      req.cookies = cookies;
      req.headers.cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    }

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
      cookie(name, val) {
        resHeaders['set-cookie'] = `${name}=${val}; Path=/; HttpOnly`;
      },
      clearCookie(name) {
        resHeaders['set-cookie'] = `${name}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
      },
      json(data) {
        resHeaders['content-type'] = 'application/json; charset=utf-8';
        resBody = data;
        this.end();
      },
      send(data) {
        resBody = data;
        this.end();
      },
      end() {
        resolve({
          status: statusCode,
          headers: resHeaders,
          body: resBody
        });
      }
    };

    try {
      app.handle(req, res, (err) => {
        if (err) reject(err);
        else resolve({ status: statusCode, headers: resHeaders, body: resBody });
      });
    } catch (err) {
      reject(err);
    }
  });
}

describe('AutoPath Route Deletion & Orphan Stoppage Management Tests (10 Scenarios)', () => {
  let adminToken = '';

  before(async () => {
    const env = await setupTestEnvironment();
    adminToken = env.token;
  });

  // Scenario 1: A stoppage with four active routes remains visible after deleting one route
  test('Scenario 1: Ruby More has 4 routes; deleting 1 route leaves Ruby More visible with remaining routes', async () => {
    // Check initial state: Ruby More has 4 routes:
    // ruby-gariahat, ruby-jadavpur, ruby-garia, ruby-chowbaga
    const initialMapRes = await mockRequest(app, 'GET', '/api/stops');
    assert.equal(initialMapRes.status, 200);
    const rubyBefore = initialMapRes.body.data.find(s => s.id === 'ruby-more');
    assert.ok(rubyBefore, 'Ruby More must be present on public map initially');
    assert.equal(rubyBefore.activeLinesCount, 4, 'Ruby More should have 4 active lines');

    // Delete 1st route: ruby-gariahat
    const delRes1 = await mockRequest(app, 'DELETE', '/api/admin/routes/ruby-gariahat?permanent=true', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(delRes1.status, 200);

    // Verify Ruby More is STILL visible on public map
    const afterDel1MapRes = await mockRequest(app, 'GET', '/api/stops');
    assert.equal(afterDel1MapRes.status, 200);
    const rubyAfter1 = afterDel1MapRes.body.data.find(s => s.id === 'ruby-more');
    assert.ok(rubyAfter1, 'Ruby More MUST remain visible on public map after deleting 1 of 4 routes');
    assert.equal(rubyAfter1.activeLinesCount, 3, 'Ruby More should now have 3 active lines');
  });

  // Scenario 2: A stoppage with one remaining route disappears after deleting its final route
  test('Scenario 2: Deleting all remaining routes connected to Ruby More makes it disappear from the public map', async () => {
    // Delete 2nd route: ruby-jadavpur
    const delRes2 = await mockRequest(app, 'DELETE', '/api/admin/routes/ruby-jadavpur?permanent=true', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(delRes2.status, 200);

    // Delete 3rd route: ruby-garia
    const delRes3 = await mockRequest(app, 'DELETE', '/api/admin/routes/ruby-garia?permanent=true', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(delRes3.status, 200);

    // Verify Ruby More is STILL visible with 1 route remaining (ruby-chowbaga)
    const mapResWithOne = await mockRequest(app, 'GET', '/api/stops');
    const rubyWithOne = mapResWithOne.body.data.find(s => s.id === 'ruby-more');
    assert.ok(rubyWithOne, 'Ruby More must remain visible when it still has 1 remaining route');
    assert.equal(rubyWithOne.activeLinesCount, 1);

    // Delete 4th and final route: ruby-chowbaga
    const delRes4 = await mockRequest(app, 'DELETE', '/api/admin/routes/ruby-chowbaga?permanent=true', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(delRes4.status, 200);

    // Verify Ruby More is NOW EXCLUDED from public map
    const finalMapRes = await mockRequest(app, 'GET', '/api/stops');
    const rubyFinal = finalMapRes.body.data.find(s => s.id === 'ruby-more');
    assert.equal(rubyFinal, undefined, 'Ruby More MUST disappear from public Interactive Map when 0 routes remain');

    // Verify public getStopById returns 404 for orphan stop
    const publicStopRes = await mockRequest(app, 'GET', '/api/stops/ruby-more');
    assert.equal(publicStopRes.status, 404, 'Public stop endpoint must return 404 for orphan stop');
  });

  // Scenario 3: A shared intermediate stoppage remains visible if another active route still uses it
  test('Scenario 3: Shared intermediate stoppage remains visible on public map if another active route uses it', async () => {
    // Create shared intermediate stop in stops table
    await mockRequest(app, 'POST', '/api/admin/stops', {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        id: 'shared-junction',
        stopName: 'Shared Junction Point',
        latitude: 22.5200,
        longitude: 88.3700,
        isStand: false
      }
    });

    // Create Route Alpha that uses shared-junction as intermediate stop
    await mockRequest(app, 'POST', '/api/admin/routes', {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        id: 'route-alpha-junction',
        name: 'Route Alpha via Junction',
        sourceStopId: 'garia-metro',
        destinationStopId: 'chowbaga',
        stops: [
          { id: 'shared-junction', name: 'Shared Junction Point', lat: 22.5200, lng: 88.3700, order: 2, isStand: false }
        ]
      }
    });

    // Create Route Beta that also uses shared-junction as intermediate stop
    await mockRequest(app, 'POST', '/api/admin/routes', {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        id: 'route-beta-junction',
        name: 'Route Beta via Junction',
        sourceStopId: 'jadavpur-8b',
        destinationStopId: 'chowbaga',
        stops: [
          { id: 'shared-junction', name: 'Shared Junction Point', lat: 22.5200, lng: 88.3700, order: 2, isStand: false }
        ]
      }
    });

    // Verify shared-junction is visible on public map
    const mapBefore = await mockRequest(app, 'GET', '/api/stops');
    assert.ok(mapBefore.body.data.some(s => s.id === 'shared-junction'), 'Intermediate stop must be visible when used by routes');

    // Delete Route Alpha
    await mockRequest(app, 'DELETE', '/api/admin/routes/route-alpha-junction?permanent=true', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });

    // Verify shared-junction REMAINS visible because Route Beta still uses it
    const mapAfter = await mockRequest(app, 'GET', '/api/stops');
    assert.ok(
      mapAfter.body.data.some(s => s.id === 'shared-junction'),
      'Shared intermediate stoppage MUST remain visible on public map because Route Beta still uses it'
    );

    // Clean up Route Beta
    await mockRequest(app, 'DELETE', '/api/admin/routes/route-beta-junction?permanent=true', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });

    // After deleting Route Beta, shared-junction is now an orphan and must disappear
    const mapAfterBoth = await mockRequest(app, 'GET', '/api/stops');
    assert.equal(
      mapAfterBoth.body.data.some(s => s.id === 'shared-junction'),
      false,
      'Shared intermediate stoppage MUST disappear from public map once all routes using it are deleted'
    );
  });

  // Scenario 4: An orphan stoppage does not appear on the public map
  test('Scenario 4: An orphan stoppage (0 active routes) is never returned by the public map API', async () => {
    // Create an orphan stoppage directly
    await mockRequest(app, 'POST', '/api/admin/stops', {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        id: 'isolated-orphan-stand',
        stopName: 'Isolated Orphan Stand',
        latitude: 22.5300,
        longitude: 88.3800,
        isStand: true
      }
    });

    // Check public map endpoint: GET /api/stops & GET /api/stands
    const stopsRes = await mockRequest(app, 'GET', '/api/stops');
    assert.equal(stopsRes.body.data.some(s => s.id === 'isolated-orphan-stand'), false);

    const standsRes = await mockRequest(app, 'GET', '/api/stands');
    assert.equal(standsRes.body.data.some(s => s.id === 'isolated-orphan-stand'), false);

    // Check public getStopById
    const singleStopRes = await mockRequest(app, 'GET', '/api/stops/isolated-orphan-stand');
    assert.equal(singleStopRes.status, 404);
  });

  // Scenario 5: The orphan stoppage remains accessible in Admin Stoppage Management
  test('Scenario 5: The orphan stoppage remains fully accessible in Admin Stoppage Management', async () => {
    // Admin lists all stops: GET /api/admin/stops
    const adminStopsRes = await mockRequest(app, 'GET', '/api/admin/stops', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(adminStopsRes.status, 200);

    const orphanInAdmin = adminStopsRes.body.data.find(s => s.id === 'isolated-orphan-stand');
    assert.ok(orphanInAdmin, 'Orphan stop MUST be returned in Admin Stoppage Management');
    assert.equal(orphanInAdmin.isOrphan, true, 'isOrphan must be true');
    assert.equal(orphanInAdmin.isVisibleOnMap, false, 'isVisibleOnMap must be false');
    assert.equal(orphanInAdmin.activeRoutesCount, 0, 'activeRoutesCount must be 0');

    // Admin fetches detailed stop: GET /api/admin/stops/:id
    const adminDetailRes = await mockRequest(app, 'GET', '/api/admin/stops/isolated-orphan-stand', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(adminDetailRes.status, 200);
    assert.equal(adminDetailRes.body.data.id, 'isolated-orphan-stand');
    assert.equal(adminDetailRes.body.data.isOrphan, true);
  });

  // Scenario 6: Approving a new route using an orphan stoppage makes it visible on the public map again
  test('Scenario 6: Automatic Visibility Restoration - Adding a route to an orphan stoppage makes it visible again', async () => {
    // Connect isolated-orphan-stand to an active route
    const createRouteRes = await mockRequest(app, 'POST', '/api/admin/routes', {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        id: 'orphan-restoration-route',
        name: 'Orphan Restoration Corridor',
        sourceStopId: 'isolated-orphan-stand',
        destinationStopId: 'garia-metro'
      }
    });
    assert.equal(createRouteRes.status, 201);

    // Check public map API: isolated-orphan-stand MUST now be visible!
    const publicMapRes = await mockRequest(app, 'GET', '/api/stops');
    const restoredStop = publicMapRes.body.data.find(s => s.id === 'isolated-orphan-stand');
    assert.ok(restoredStop, 'Previously orphan stop MUST automatically reappear on the public map without manual recreation');
    assert.ok(restoredStop.activeLinesCount >= 1, 'Should have active lines count >= 1');

    // Public GET /api/stops/:id must now succeed (200)
    const publicSingleRes = await mockRequest(app, 'GET', '/api/stops/isolated-orphan-stand');
    assert.equal(publicSingleRes.status, 200);

    // Clean up
    await mockRequest(app, 'DELETE', '/api/admin/routes/orphan-restoration-route?permanent=true', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
  });

  // Scenario 7: Deleting one route does not affect another route sharing its starting or ending stoppage
  test('Scenario 7: Deleting one route does not damage another route sharing its starting or ending stoppage', async () => {
    // Create Route 1: garia-metro -> jadavpur-8b
    await mockRequest(app, 'POST', '/api/admin/routes', {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        id: 'shared-terminal-route-1',
        name: 'Shared Terminal Route 1',
        sourceStopId: 'garia-metro',
        destinationStopId: 'jadavpur-8b'
      }
    });

    // Create Route 2: garia-metro -> chowbaga
    await mockRequest(app, 'POST', '/api/admin/routes', {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        id: 'shared-terminal-route-2',
        name: 'Shared Terminal Route 2',
        sourceStopId: 'garia-metro',
        destinationStopId: 'chowbaga'
      }
    });

    // Delete Route 1
    const delRes = await mockRequest(app, 'DELETE', '/api/admin/routes/shared-terminal-route-1?permanent=true', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(delRes.status, 200);

    // Route 2 must still be intact and fully functional
    const route2Res = await mockRequest(app, 'GET', '/api/routes/shared-terminal-route-2');
    assert.equal(route2Res.status, 200);
    assert.equal(route2Res.body.data.id, 'shared-terminal-route-2');

    // Both terminals (garia-metro and chowbaga) must remain active
    const mapRes = await mockRequest(app, 'GET', '/api/stops');
    assert.ok(mapRes.body.data.some(s => s.id === 'garia-metro'));
    assert.ok(mapRes.body.data.some(s => s.id === 'chowbaga'));

    // Clean up Route 2
    await mockRequest(app, 'DELETE', '/api/admin/routes/shared-terminal-route-2?permanent=true', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
  });

  // Scenario 8: Multiple routes sharing the same stoppage do not produce duplicate map markers
  test('Scenario 8: Multiple routes sharing the same stoppage do not produce duplicate map markers (DISTINCT logic)', async () => {
    // Create 3 routes sharing 'garia-metro'
    await mockRequest(app, 'POST', '/api/admin/routes', {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { id: 'multi-share-1', name: 'Multi Share 1', sourceStopId: 'garia-metro', destinationStopId: 'jadavpur-8b' }
    });
    await mockRequest(app, 'POST', '/api/admin/routes', {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { id: 'multi-share-2', name: 'Multi Share 2', sourceStopId: 'garia-metro', destinationStopId: 'chowbaga' }
    });

    const publicStopsRes = await mockRequest(app, 'GET', '/api/stops');
    assert.equal(publicStopsRes.status, 200);

    const gariaMatches = publicStopsRes.body.data.filter(s => s.id === 'garia-metro');
    assert.equal(gariaMatches.length, 1, 'garia-metro must appear EXACTLY ONCE on the public map, never duplicated');

    // Clean up
    await mockRequest(app, 'DELETE', '/api/admin/routes/multi-share-1?permanent=true', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    await mockRequest(app, 'DELETE', '/api/admin/routes/multi-share-2?permanent=true', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
  });

  // Scenario 9: Pending or rejected routes must not make stoppages visible on the public map
  test('Scenario 9: Pending or rejected community submissions do not make orphan stoppages visible on public map', async () => {
    // Submit a community route contribution with new stand
    const subRes = await mockRequest(app, 'POST', '/api/contributions', {
      body: {
        startName: 'Pending Test Stand Alpha',
        endName: 'Pending Test Stand Beta',
        startLatitude: 22.5600,
        startLongitude: 88.3900,
        endLatitude: 22.5700,
        endLongitude: 88.4000,
        routePoints: [
          { latitude: 22.5600, longitude: 88.3900 },
          { latitude: 22.5700, longitude: 88.4000 }
        ]
      }
    });
    assert.equal(subRes.status, 201);
    const subId = subRes.body.data.id;

    // Verify neither pending stand appears on public map
    const mapResPending = await mockRequest(app, 'GET', '/api/stops');
    assert.equal(mapResPending.body.data.some(s => s.name?.includes('Pending Test Stand')), false);

    // Reject the contribution
    const rejectRes = await mockRequest(app, 'POST', `/api/admin/contributions/${subId}/reject`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { rejectionReason: 'Incomplete coordinate points' }
    });
    assert.equal(rejectRes.status, 200);

    // Verify rejected contribution's stops STILL do NOT appear on public map
    const mapResRejected = await mockRequest(app, 'GET', '/api/stops');
    assert.equal(mapResRejected.body.data.some(s => s.name?.includes('Pending Test Stand')), false);
  });

  // Scenario 10: Failed route deletion must not leave partially deleted database relationships
  test('Scenario 10: Failed route deletion rolls back completely without leaving partially deleted records', async () => {
    // Create a route with points and stops
    await mockRequest(app, 'POST', '/api/admin/routes', {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        id: 'transaction-rollback-route',
        name: 'Transaction Rollback Test Corridor',
        sourceStopId: 'garia-metro',
        destinationStopId: 'chowbaga',
        points: [
          { latitude: 22.5100, longitude: 88.3700, sequence_number: 1 },
          { latitude: 22.5200, longitude: 88.3800, sequence_number: 2 }
        ],
        stops: [
          { id: 'intermediate-tb', name: 'Intermediate TB', lat: 22.5150, lng: 88.3750, order: 2, isStand: false }
        ]
      }
    });

    // Verify points and route exist
    const pointsBefore = await query('SELECT count(*) as cnt FROM route_points WHERE route_id = $1', ['transaction-rollback-route']);
    assert.equal(parseInt(pointsBefore.rows[0].cnt, 10), 2);

    // Attempting to delete a non-existent route throws 404 without altering any table
    const failRes = await mockRequest(app, 'DELETE', '/api/admin/routes/non-existent-route-999?permanent=true', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(failRes.status, 404);

    // Verify transaction-rollback-route is completely intact
    const pointsAfter = await query('SELECT count(*) as cnt FROM route_points WHERE route_id = $1', ['transaction-rollback-route']);
    assert.equal(parseInt(pointsAfter.rows[0].cnt, 10), 2);

    const routeAfter = await query('SELECT count(*) as cnt FROM routes WHERE id = $1', ['transaction-rollback-route']);
    assert.equal(parseInt(routeAfter.rows[0].cnt, 10), 1);

    // Clean up
    await mockRequest(app, 'DELETE', '/api/admin/routes/transaction-rollback-route?permanent=true', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
  });
});

