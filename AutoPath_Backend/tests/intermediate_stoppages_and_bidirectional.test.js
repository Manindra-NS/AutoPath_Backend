import test, { before, describe } from 'node:test';
import assert from 'node:assert/strict';
import app from '../src/app.js';
import { setupTestEnvironment } from './setup.js';
import * as routeService from '../src/services/routeService.js';
import * as stopService from '../src/services/stopService.js';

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
      app(req, res, (err) => {
        if (err) reject(err);
      });
    } catch (err) {
      reject(err);
    }
  });
}

describe('AutoPath Intermediate Stoppage Contributions & Bidirectional Auto Routes (10 Scenarios)', () => {
  let adminToken;

  before(async () => {
    const env = await setupTestEnvironment();
    adminToken = env.token;
  });

  // ==========================================================================
  // Scenario 1: Geometry points without names appear in geometry but not as stoppage markers
  // ==========================================================================
  test('Scenario 1: Geometry points without names appear in route geometry but not as stoppage markers', async () => {
    const payload = {
      start_name: 'New Town Action Area 1 Terminal',
      start_latitude: 22.5800,
      start_longitude: 88.4500,
      end_name: 'Sector V Ring Stand',
      end_latitude: 22.5900,
      end_longitude: 88.4650,
      route_points: [
        { sequence: 1, latitude: 22.5800, longitude: 88.4500, is_intermediate_stoppage: false },
        { sequence: 2, latitude: 22.5830, longitude: 88.4550, is_intermediate_stoppage: false }, // Pure geometry bend
        { sequence: 3, latitude: 22.5860, longitude: 88.4600, is_intermediate_stoppage: false }, // Pure geometry turn
        { sequence: 4, latitude: 22.5900, longitude: 88.4650, is_intermediate_stoppage: false }
      ],
      route_name: 'New Town – Sector V Express Geometry Test',
      direction: 'bidirectional'
    };

    const submitRes = await mockRequest(app, 'POST', '/api/contributions', { body: payload });
    assert.equal(submitRes.status, 201);
    const subId = submitRes.body.id;

    // Approve the submission
    const approveRes = await mockRequest(app, 'POST', `/api/admin/contributions/${subId}/approve`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { notes: 'Approved pure geometry route' }
    });
    assert.equal(approveRes.status, 200);
    const routeId = approveRes.body.data.route.id;

    // Verify route geometry contains all 4 coordinates
    const routeDetail = await routeService.getRouteById(routeId);
    assert.equal(routeDetail.pathCoordinates.length, 4, 'Route must have all 4 geometry points for smooth polyline');

    // Verify intermediate stops on the route: only terminals exist
    const routeStops = await routeService.getRouteStops(routeId);
    assert.equal(routeStops.length, 2, 'Route should only have start and end passenger stops');

    // Verify public map API does NOT contain unnamed geometry points
    const publicStops = await stopService.getAllStops();
    const publicStopNames = publicStops.map(s => s.name);
    assert.ok(!publicStopNames.includes('Unnamed Point'), 'Unnamed points must never become stoppage markers');
    assert.ok(!publicStopNames.includes('Route point #2'), 'Unnamed points must never become stoppage markers');
  });

  // ==========================================================================
  // Scenario 2: Named intermediate stoppage checkbox checked -> appears on map after approval
  // ==========================================================================
  test('Scenario 2: Contributor adds a named intermediate stoppage and selects the checkbox -> appears on public map after approval', async () => {
    const intermediateStopName = 'Anwar Shah Bypass Crossing';
    const payload = {
      start_name: 'Jadavpur Central Terminal',
      start_latitude: 22.4950,
      start_longitude: 88.3650,
      end_name: 'Tollygunge Tram Depot Stand',
      end_latitude: 22.5100,
      end_longitude: 88.3450,
      route_points: [
        { sequence: 1, latitude: 22.4950, longitude: 88.3650, is_intermediate_stoppage: false },
        {
          sequence: 2,
          latitude: 22.5020,
          longitude: 88.3550,
          is_intermediate_stoppage: true,
          stoppage_name: intermediateStopName
        },
        { sequence: 3, latitude: 22.5100, longitude: 88.3450, is_intermediate_stoppage: false }
      ],
      route_name: 'Jadavpur – Tollygunge via Anwar Shah',
      direction: 'both_ways'
    };

    const submitRes = await mockRequest(app, 'POST', '/api/contributions', { body: payload });
    assert.equal(submitRes.status, 201);
    const subId = submitRes.body.id;

    // Prior to approval, intermediate stop must NOT be on public map
    const beforeApproval = await stopService.getAllStops();
    assert.ok(!beforeApproval.some(s => s.name === intermediateStopName), 'Intermediate stop must not appear before approval');

    // Admin approves the submission
    const approveRes = await mockRequest(app, 'POST', `/api/admin/contributions/${subId}/approve`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { notes: 'Approved with intermediate passenger stop' }
    });
    assert.equal(approveRes.status, 200);

    // After approval, it must appear on the public Interactive Map API
    const afterApproval = await stopService.getAllStops();
    const foundStop = afterApproval.find(s => s.name === intermediateStopName);
    assert.ok(foundStop, 'Approved intermediate stop must appear on the public map API');
    assert.equal(foundStop.latitude, 22.5020);
    assert.equal(foundStop.longitude, 88.3550);
  });

  // ==========================================================================
  // Scenario 3: Multiple named intermediate stoppages preserve correct order
  // ==========================================================================
  test('Scenario 3: Multiple named intermediate stoppages preserve their correct order', async () => {
    const payload = {
      start_name: 'Sealdah South Gate Auto Hub',
      start_latitude: 22.5650,
      start_longitude: 88.3700,
      end_name: 'Park Circus 7 Point Stand',
      end_latitude: 22.5350,
      end_longitude: 88.3500,
      route_points: [
        { sequence: 1, latitude: 22.5650, longitude: 88.3700, is_intermediate_stoppage: false },
        { sequence: 2, latitude: 22.5600, longitude: 88.3650, is_intermediate_stoppage: true, stoppage_name: 'Moulali Crossing Stop' },
        { sequence: 3, latitude: 22.5520, longitude: 88.3610, is_intermediate_stoppage: false }, // Pure geometry bend
        { sequence: 4, latitude: 22.5450, longitude: 88.3580, is_intermediate_stoppage: true, stoppage_name: 'Nonapukur Depot Stop' },
        { sequence: 5, latitude: 22.5400, longitude: 88.3540, is_intermediate_stoppage: true, stoppage_name: 'Mullick Bazar Crossing Stop' },
        { sequence: 6, latitude: 22.5350, longitude: 88.3500, is_intermediate_stoppage: false }
      ],
      route_name: 'Sealdah – Park Circus Multi-Stop Corridor',
      direction: 'bidirectional'
    };

    const submitRes = await mockRequest(app, 'POST', '/api/contributions', { body: payload });
    assert.equal(submitRes.status, 201);
    const subId = submitRes.body.id;

    // Approve submission
    const approveRes = await mockRequest(app, 'POST', `/api/admin/contributions/${subId}/approve`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { notes: 'Approved multi-stop corridor' }
    });
    assert.equal(approveRes.status, 200);
    const routeId = approveRes.body.data.route.id;

    // Verify passenger stops progression sequence
    const routeStops = await routeService.getRouteStops(routeId);
    assert.equal(routeStops.length, 5, 'Should have 2 terminal stands + 3 intermediate passenger stops');

    assert.equal(routeStops[0].name, 'Sealdah South Gate Auto Hub', 'Stop 1 must be origin terminal');
    assert.equal(routeStops[1].name, 'Moulali Crossing Stop', 'Stop 2 must be Moulali Crossing');
    assert.equal(routeStops[2].name, 'Nonapukur Depot Stop', 'Stop 3 must be Nonapukur Depot');
    assert.equal(routeStops[3].name, 'Mullick Bazar Crossing Stop', 'Stop 4 must be Mullick Bazar Crossing');
    assert.equal(routeStops[4].name, 'Park Circus 7 Point Stand', 'Stop 5 must be destination terminal');

    // Verify orders are 1, 2, 3, 4, 5
    routeStops.forEach((st, idx) => {
      assert.equal(st.order, idx + 1, `Order index of stop #${idx + 1} must match exact sequence`);
    });
  });

  // ==========================================================================
  // Scenario 4: A one-way route does not expose its reverse direction
  // ==========================================================================
  test('Scenario 4: A one-way route does not expose its reverse direction', async () => {
    const payload = {
      start_name: 'College Street Book Market Stand',
      start_latitude: 22.5750,
      start_longitude: 88.3630,
      end_name: 'Medical College Emergency Stand',
      end_latitude: 22.5710,
      end_longitude: 88.3590,
      route_points: [
        { sequence: 1, latitude: 22.5750, longitude: 88.3630, is_intermediate_stoppage: false },
        { sequence: 2, latitude: 22.5710, longitude: 88.3590, is_intermediate_stoppage: false }
      ],
      route_name: 'College Street to Medical College One-Way Lane',
      direction: 'one_way' // Explicitly One-Way
    };

    const submitRes = await mockRequest(app, 'POST', '/api/contributions', { body: payload });
    assert.equal(submitRes.status, 201);
    assert.equal(submitRes.body.data.is_bidirectional, false);
    assert.equal(submitRes.body.data.direction, 'one_way');
    const subId = submitRes.body.id;

    // Approve the one-way submission
    const approveRes = await mockRequest(app, 'POST', `/api/admin/contributions/${subId}/approve`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { notes: 'Approved as strict one-way corridor' }
    });
    assert.equal(approveRes.status, 200);
    const routeId = approveRes.body.data.route.id;

    // Verify canonical route detail reflects one-way
    const route = await routeService.getRouteById(routeId);
    assert.equal(route.isBidirectional, false);
    assert.equal(route.direction, 'forward');

    // Attempting to fetch the reverse route ID must return 404
    await assert.rejects(
      async () => {
        await routeService.getRouteById(`${routeId}-reverse`);
      },
      (err) => {
        assert.equal(err.statusCode, 404);
        assert.ok(err.message.includes('one-way'));
        return true;
      }
    );

    // Reverse search must NOT return this corridor
    const reverseSearch = await routeService.searchRoutes('Medical College', 'College Street');
    assert.ok(!reverseSearch.some(r => r.id.startsWith(routeId)), 'One-way corridor must not be matched in reverse search');
  });

  // ==========================================================================
  // Scenario 5: A bidirectional route exposes both directions
  // ==========================================================================
  test('Scenario 5: A bidirectional route exposes both directions', async () => {
    const payload = {
      start_name: 'Garia Metro Terminal Stand',
      start_latitude: 22.4650,
      start_longitude: 88.3800,
      end_name: 'Patuli Floating Market Stand',
      end_latitude: 22.4800,
      end_longitude: 88.3900,
      route_points: [
        { sequence: 1, latitude: 22.4650, longitude: 88.3800, is_intermediate_stoppage: false },
        { sequence: 2, latitude: 22.4720, longitude: 88.3850, is_intermediate_stoppage: false },
        { sequence: 3, latitude: 22.4800, longitude: 88.3900, is_intermediate_stoppage: false }
      ],
      route_name: 'Garia Metro – Patuli Floating Market Corridor',
      direction: 'bidirectional'
    };

    const submitRes = await mockRequest(app, 'POST', '/api/contributions', { body: payload });
    assert.equal(submitRes.status, 201);
    const subId = submitRes.body.id;

    const approveRes = await mockRequest(app, 'POST', `/api/admin/contributions/${subId}/approve`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { notes: 'Approved bidirectional corridor' }
    });
    assert.equal(approveRes.status, 200);
    const routeId = approveRes.body.data.route.id;

    // Both forward and reverse journeys exist in getAllRoutes
    const allRoutes = await routeService.getAllRoutes();
    const forwardJourney = allRoutes.find(r => r.id === routeId);
    const reverseJourney = allRoutes.find(r => r.id === `${routeId}-reverse`);

    assert.ok(forwardJourney, 'Forward route journey must exist');
    assert.ok(reverseJourney, 'Reverse route journey must exist');

    assert.equal(forwardJourney.isBidirectional, true);
    assert.equal(reverseJourney.isBidirectional, true);
    assert.equal(reverseJourney.isReverse, true);
  });

  // ==========================================================================
  // Scenario 6: The reverse route displays intermediate stoppages in reverse order
  // ==========================================================================
  test('Scenario 6: The reverse route displays intermediate stoppages in reverse order', async () => {
    const payload = {
      start_name: 'Ultadanga Hudco Stand',
      start_latitude: 22.5950,
      start_longitude: 88.3900,
      end_name: 'Salt Lake Karunamoyee Stand',
      end_latitude: 22.5850,
      end_longitude: 88.4200,
      route_points: [
        { sequence: 1, latitude: 22.5950, longitude: 88.3900, is_intermediate_stoppage: false },
        { sequence: 2, latitude: 22.5920, longitude: 88.4000, is_intermediate_stoppage: true, stoppage_name: 'Salt Lake Gate 1 Stop' },
        { sequence: 3, latitude: 22.5880, longitude: 88.4100, is_intermediate_stoppage: true, stoppage_name: 'Salt Lake City Centre Stop' },
        { sequence: 4, latitude: 22.5850, longitude: 88.4200, is_intermediate_stoppage: false }
      ],
      route_name: 'Ultadanga – Karunamoyee via City Centre',
      direction: 'bidirectional'
    };

    const submitRes = await mockRequest(app, 'POST', '/api/contributions', { body: payload });
    assert.equal(submitRes.status, 201);
    const subId = submitRes.body.id;

    const approveRes = await mockRequest(app, 'POST', `/api/admin/contributions/${subId}/approve`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { notes: 'Approved with reverse stoppage ordering check' }
    });
    assert.equal(approveRes.status, 200);
    const routeId = approveRes.body.data.route.id;

    // Fetch forward journey stops
    const forwardStops = await routeService.getRouteStops(routeId);
    assert.equal(forwardStops[0].name, 'Ultadanga Hudco Stand');
    assert.equal(forwardStops[1].name, 'Salt Lake Gate 1 Stop');
    assert.equal(forwardStops[2].name, 'Salt Lake City Centre Stop');
    assert.equal(forwardStops[3].name, 'Salt Lake Karunamoyee Stand');

    // Fetch reverse journey stops
    const reverseStops = await routeService.getRouteStops(`${routeId}-reverse`);
    assert.equal(reverseStops.length, 4);
    assert.equal(reverseStops[0].name, 'Salt Lake Karunamoyee Stand', 'Reverse stop 1 must be destination terminal');
    assert.equal(reverseStops[1].name, 'Salt Lake City Centre Stop', 'Reverse stop 2 must be City Centre');
    assert.equal(reverseStops[2].name, 'Salt Lake Gate 1 Stop', 'Reverse stop 3 must be Gate 1');
    assert.equal(reverseStops[3].name, 'Ultadanga Hudco Stand', 'Reverse stop 4 must be origin terminal');

    // Verify reverse path coordinates are reversed
    const forwardRoute = await routeService.getRouteById(routeId);
    const reverseRoute = await routeService.getRouteById(`${routeId}-reverse`);

    assert.deepEqual(
      reverseRoute.pathCoordinates[0],
      forwardRoute.pathCoordinates[forwardRoute.pathCoordinates.length - 1],
      'Reverse start coordinate must match forward destination coordinate'
    );
    assert.deepEqual(
      reverseRoute.pathCoordinates[reverseRoute.pathCoordinates.length - 1],
      forwardRoute.pathCoordinates[0],
      'Reverse end coordinate must match forward start coordinate'
    );
  });

  // ==========================================================================
  // Scenario 7: Selecting either endpoint displays the appropriate journey
  // ==========================================================================
  test('Scenario 7: Selecting either endpoint displays the appropriate journey', async () => {
    const payload = {
      start_name: 'Behala Chowrasta Stand',
      start_latitude: 22.4900,
      start_longitude: 88.3150,
      end_name: 'Taratala Junction Stand',
      end_latitude: 22.5150,
      end_longitude: 88.3200,
      route_points: [
        { sequence: 1, latitude: 22.4900, longitude: 88.3150, is_intermediate_stoppage: false },
        { sequence: 2, latitude: 22.5150, longitude: 88.3200, is_intermediate_stoppage: false }
      ],
      route_name: 'Behala Chowrasta – Taratala Junction Direct',
      direction: 'bidirectional'
    };

    const submitRes = await mockRequest(app, 'POST', '/api/contributions', { body: payload });
    assert.equal(submitRes.status, 201);
    const subId = submitRes.body.id;

    const approveRes = await mockRequest(app, 'POST', `/api/admin/contributions/${subId}/approve`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { notes: 'Approved bidirectional Behala corridor' }
    });
    assert.equal(approveRes.status, 200);
    const routeId = approveRes.body.data.route.id;

    // Find the created source and destination stops
    const stops = await stopService.getAllStops();
    const behalaStop = stops.find(s => s.name === 'Behala Chowrasta Stand');
    const taratalaStop = stops.find(s => s.name === 'Taratala Junction Stand');
    assert.ok(behalaStop, 'Behala stop must exist');
    assert.ok(taratalaStop, 'Taratala stop must exist');

    // Clicking Behala Chowrasta displays forward journey: Behala -> Taratala
    const behalaRoutes = await stopService.getRoutesByStopId(behalaStop.id);
    const behalaDeparture = behalaRoutes.find(r => r.canonicalRouteId === routeId || r.id === routeId);
    assert.ok(behalaDeparture, 'Behala departure must exist');
    assert.equal(behalaDeparture.originStandId, behalaStop.id);
    assert.equal(behalaDeparture.destinationStandId, taratalaStop.id);

    // Clicking Taratala displays reverse journey: Taratala -> Behala
    const taratalaRoutes = await stopService.getRoutesByStopId(taratalaStop.id);
    const taratalaDeparture = taratalaRoutes.find(r => r.canonicalRouteId === routeId || r.id === `${routeId}-reverse`);
    assert.ok(taratalaDeparture, 'Taratala departure must exist as return journey');
    assert.equal(taratalaDeparture.originStandId, taratalaStop.id);
    assert.equal(taratalaDeparture.destinationStandId, behalaStop.id);
  });

  // ==========================================================================
  // Scenario 8: Route search works in both directions when permitted
  // ==========================================================================
  test('Scenario 8: Route search works in both directions when permitted', async () => {
    // Search forward: Behala to Taratala
    const forwardSearch = await routeService.searchRoutes('Behala Chowrasta', 'Taratala');
    assert.ok(forwardSearch.length >= 1, 'Forward search must find route from Behala to Taratala');
    const fwd = forwardSearch[0];
    assert.equal(fwd.direction, 'forward');

    // Search reverse: Taratala to Behala
    const reverseSearch = await routeService.searchRoutes('Taratala', 'Behala Chowrasta');
    assert.ok(reverseSearch.length >= 1, 'Reverse search must find route from Taratala to Behala');
    const rev = reverseSearch[0];
    assert.equal(rev.direction, 'reverse');
    assert.equal(rev.isReverse, true);
  });

  // ==========================================================================
  // Scenario 9: Pending and rejected contributions do not appear on the public map
  // ==========================================================================
  test('Scenario 9: Pending and rejected contributions do not appear on the public map', async () => {
    const ghostStopName = 'Unapproved Ghost Passenger Stoppage';
    const payload = {
      start_name: 'Ghost Origin Terminal',
      start_latitude: 22.5200,
      start_longitude: 88.4100,
      end_name: 'Ghost Destination Terminal',
      end_latitude: 22.5300,
      end_longitude: 88.4200,
      route_points: [
        { sequence: 1, latitude: 22.5200, longitude: 88.4100, is_intermediate_stoppage: false },
        { sequence: 2, latitude: 22.5250, longitude: 88.4150, is_intermediate_stoppage: true, stoppage_name: ghostStopName },
        { sequence: 3, latitude: 22.5300, longitude: 88.4200, is_intermediate_stoppage: false }
      ],
      route_name: 'Ghost Pending Corridor',
      direction: 'bidirectional'
    };

    const submitRes = await mockRequest(app, 'POST', '/api/contributions', { body: payload });
    assert.equal(submitRes.status, 201);
    const subId = submitRes.body.id;

    // While pending: intermediate stop must NOT appear on public map
    const publicStopsWhilePending = await stopService.getAllStops();
    assert.ok(!publicStopsWhilePending.some(s => s.name === ghostStopName), 'Ghost stop must not appear on map while pending');

    // Admin rejects submission
    const rejectRes = await mockRequest(app, 'POST', `/api/admin/contributions/${subId}/reject`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { reason: 'Rejected spam submission' }
    });
    assert.equal(rejectRes.status, 200);

    // After rejection: intermediate stop still must NOT appear on public map
    const publicStopsAfterRejection = await stopService.getAllStops();
    assert.ok(!publicStopsAfterRejection.some(s => s.name === ghostStopName), 'Ghost stop must never appear on map after rejection');
  });

  // ==========================================================================
  // Scenario 10: Existing approved routes continue functioning
  // ==========================================================================
  test('Scenario 10: Existing approved routes continue functioning', async () => {
    // Check Ruby More - Gariahat corridor
    const rubyGariahat = await routeService.getRouteById('ruby-gariahat');
    assert.ok(rubyGariahat, 'Canonical route ruby-gariahat must exist');
    assert.equal(rubyGariahat.name, 'Ruby More ⇄ Gariahat');
    assert.equal(rubyGariahat.startStop.name, 'Ruby More');
    assert.equal(rubyGariahat.destinationStop.name, 'Gariahat Crossing');
    assert.ok(rubyGariahat.hasValidGeometry, 'Must have valid geometry');
    assert.ok(rubyGariahat.stops.length >= 2, 'Must have stops');

    // Public map stops endpoint
    const allStops = await stopService.getAllStops();
    assert.ok(allStops.length >= 7, 'All registered auto hubs must be returned on the map');

    // Departing routes from Ruby More
    const departingRuby = await stopService.getRoutesByStopId('ruby-more');
    assert.ok(departingRuby.length >= 3, 'Ruby More must have departing corridors');
  });
});
