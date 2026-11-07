import test, { before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import app from '../src/app.js';
import { setupTestEnvironment } from './setup.js';
import { getRouteById } from '../src/services/routeService.js';

let authToken = null;

function mockRequest(app, method, url, options = {}) {
  return new Promise((resolve, reject) => {
    const { headers = {}, body = null } = options;

    const req = new EventEmitter();
    req.method = method.toUpperCase();
    const parsedUrl = new URL(url, 'http://localhost:5000');
    req.url = parsedUrl.pathname + parsedUrl.search;
    req.originalUrl = req.url;
    req.socket = { remoteAddress: '127.0.0.1' };
    req.connection = req.socket;
    req.ip = '127.0.0.1';
    req.headers = {
      'content-type': 'application/json',
      accept: 'application/json',
      ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
    };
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
      json(data) {
        resHeaders['content-type'] = 'application/json';
        resBody = data;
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

before(async () => {
  const env = await setupTestEnvironment();
  authToken = env.token;
});

describe('AutoPath Community Route Contribution System Tests', () => {

  let submissionIdToApprove = null;
  let submissionIdToReject = null;

  const validPayload = {
    start_name: 'Jadavpur 8B Bus Stand',
    end_name: 'Tollygunge Metro Station',
    start_latitude: 22.4988,
    start_longitude: 88.3712,
    end_latitude: 22.4998,
    end_longitude: 88.3456,
    route_name: 'Jadavpur 8B – Tollygunge Metro Direct',
    description: 'Direct auto corridor via Prince Anwar Shah Road connecting Jadavpur with Tollygunge Metro.',
    estimated_fare: '₹15 Fixed',
    submitted_by: 'commuter@autopath.kolkata.in',
    route_points: [
      { sequence: 1, latitude: 22.4988, longitude: 88.3712 },
      { sequence: 2, latitude: 22.5010, longitude: 88.3615 },
      { sequence: 3, latitude: 22.5005, longitude: 88.3530 },
      { sequence: 4, latitude: 22.4998, longitude: 88.3456 }
    ]
  };

  test('1. Rejects submission with missing start_name (400)', async () => {
    const invalid = { ...validPayload, start_name: '' };
    const res = await mockRequest(app, 'POST', '/api/contributions', { body: invalid });
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.match(res.body.message, /start_name/i);
  });

  test('2. Rejects submission with missing destination end_name (400)', async () => {
    const invalid = { ...validPayload, end_name: '   ' };
    const res = await mockRequest(app, 'POST', '/api/contributions', { body: invalid });
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.match(res.body.message, /end_name/i);
  });

  test('3. Rejects identical start and destination names (400)', async () => {
    const invalid = { ...validPayload, end_name: 'Jadavpur 8B Bus Stand' };
    const res = await mockRequest(app, 'POST', '/api/contributions', { body: invalid });
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.match(res.body.message, /identical/i);
  });

  test('4. Rejects coordinates outside AutoPath service area (e.g. New Delhi) (400)', async () => {
    const outsideKolkata = {
      ...validPayload,
      start_latitude: 28.6139, // New Delhi
      start_longitude: 77.2090
    };
    const res = await mockRequest(app, 'POST', '/api/contributions', { body: outsideKolkata });
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.match(res.body.message, /service area/i);
  });

  test('5. Rejects repeated consecutive coordinates (400)', async () => {
    const duplicatePoints = {
      ...validPayload,
      route_points: [
        { sequence: 1, latitude: 22.4988, longitude: 88.3712 },
        { sequence: 2, latitude: 22.4988, longitude: 88.3712 }, // Duplicate consecutive!
        { sequence: 3, latitude: 22.4998, longitude: 88.3456 }
      ]
    };
    const res = await mockRequest(app, 'POST', '/api/contributions', { body: duplicatePoints });
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.match(res.body.message, /duplicate consecutive/i);
  });

  test('6. Rejects implausibly short route (< 150 meters) (400)', async () => {
    const tooShort = {
      ...validPayload,
      start_latitude: 22.49880,
      start_longitude: 88.37120,
      end_latitude: 22.49885, // ~6 meters away
      end_longitude: 88.37122,
      route_points: [
        { sequence: 1, latitude: 22.49880, longitude: 88.37120 },
        { sequence: 2, latitude: 22.49885, longitude: 88.37122 }
      ]
    };
    const res = await mockRequest(app, 'POST', '/api/contributions', { body: tooShort });
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.match(res.body.message, /too close|too short/i);
  });

  test('7. Successfully submits a valid route and returns status pending (201)', async () => {
    const res = await mockRequest(app, 'POST', '/api/contributions', { body: validPayload });
    assert.equal(res.status, 201);
    assert.equal(res.body.success, true);
    assert.ok(res.body.data.submission_id);
    assert.equal(res.body.data.status, 'pending');
    assert.equal(res.body.data.start_name, validPayload.start_name);
    assert.equal(res.body.data.end_name, validPayload.end_name);
    assert.ok(res.body.data.distance_km > 0.5);

    submissionIdToApprove = res.body.data.submission_id;
  });

  test('8. Prevents duplicate pending submissions for the same corridor (409 Conflict)', async () => {
    const res = await mockRequest(app, 'POST', '/api/contributions', { body: validPayload });
    assert.equal(res.status, 409);
    assert.equal(res.body.success, false);
    assert.match(res.body.message, /already pending/i);
  });

  test('9. Prevents duplicate submission for an existing approved corridor (e.g. Ruby More to Gariahat) (409 Conflict)', async () => {
    const existingCorridor = {
      start_name: 'Ruby More Auto Stand',
      end_name: 'Gariahat Crossing Auto Stand',
      start_latitude: 22.5134, // Ruby More seed coords
      start_longitude: 88.3995,
      end_latitude: 22.5190,   // Gariahat seed coords
      end_longitude: 88.3645,
      route_points: [
        { sequence: 1, latitude: 22.5134, longitude: 88.3995 },
        { sequence: 2, latitude: 22.5190, longitude: 88.3645 }
      ]
    };
    const res = await mockRequest(app, 'POST', '/api/contributions', { body: existingCorridor });
    assert.equal(res.status, 409);
    assert.equal(res.body.success, false);
    assert.match(res.body.message, /already exists/i);
  });

  test('10. Creates a second distinct submission for rejection test', async () => {
    const secondRoute = {
      start_name: 'Ultadanga Hudco More',
      end_name: 'Karunamoyee Salt Lake',
      start_latitude: 22.5930,
      start_longitude: 88.3965,
      end_latitude: 22.5855,
      end_longitude: 88.4180,
      route_name: 'Ultadanga – Karunamoyee Express',
      description: 'Corridor connecting Ultadanga railway station to Salt Lake Sector 2.',
      route_points: [
        { sequence: 1, latitude: 22.5930, longitude: 88.3965 },
        { sequence: 2, latitude: 22.5890, longitude: 88.4070 },
        { sequence: 3, latitude: 22.5855, longitude: 88.4180 }
      ]
    };
    const res = await mockRequest(app, 'POST', '/api/contributions', { body: secondRoute });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.status, 'pending');
    submissionIdToReject = res.body.data.submission_id;
  });

  test('11. GET /api/admin/contributions requires Admin Authentication (401)', async () => {
    const res = await mockRequest(app, 'GET', '/api/admin/contributions');
    assert.equal(res.status, 401);
    assert.equal(res.body.success, false);
  });

  test('12. GET /api/admin/contributions with valid JWT lists submissions', async () => {
    const res = await mockRequest(app, 'GET', '/api/admin/contributions', {
      headers: { Authorization: `Bearer ${authToken}` }
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.ok(Array.isArray(res.body.data));
    assert.ok(res.body.data.length >= 2);
    assert.ok(res.body.counts.pending >= 2);
  });

  test('13. GET /api/admin/contributions/:id retrieves submission details', async () => {
    const res = await mockRequest(app, 'GET', `/api/admin/contributions/${submissionIdToApprove}`, {
      headers: { Authorization: `Bearer ${authToken}` }
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.id, submissionIdToApprove);
    assert.equal(res.body.data.start_name, validPayload.start_name);
    assert.ok(Array.isArray(res.body.data.route_points));
    assert.equal(res.body.data.route_points.length, 4);
  });

  test('14. POST /api/admin/contributions/:id/approve publishes route to production', async () => {
    const res = await mockRequest(app, 'POST', `/api/admin/contributions/${submissionIdToApprove}/approve`, {
      headers: { Authorization: `Bearer ${authToken}` },
      body: { notes: 'Verified route coordinates against KMC auto registry.' }
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.submission.status, 'approved');
    assert.ok(res.body.data.submission.approved_route_id);
    assert.ok(res.body.data.published_route);
    assert.equal(res.body.data.published_route.id, res.body.data.submission.approved_route_id);

    // Verify published route is now retrievable via public route API
    const publicRouteRes = await mockRequest(app, 'GET', `/api/routes/${res.body.data.published_route.id}`);
    assert.equal(publicRouteRes.status, 200);
    assert.equal(publicRouteRes.body.success, true);
    assert.equal(publicRouteRes.body.data.id, res.body.data.published_route.id);

    // Verify published route geometry is retrievable
    const geometryRes = await mockRequest(app, 'GET', `/api/routes/${res.body.data.published_route.id}/geometry`);
    assert.equal(geometryRes.status, 200);
    assert.ok(geometryRes.body.data.geometry);
    assert.equal(geometryRes.body.data.geometry.coordinates.length, 4);
  });

  test('15. Attempting to approve an already-approved submission is rejected (400)', async () => {
    const res = await mockRequest(app, 'POST', `/api/admin/contributions/${submissionIdToApprove}/approve`, {
      headers: { Authorization: `Bearer ${authToken}` }
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.match(res.body.message, /already been reviewed/i);
  });

  test('16. POST /api/admin/contributions/:id/reject rejects submission with reason', async () => {
    const res = await mockRequest(app, 'POST', `/api/admin/contributions/${submissionIdToReject}/reject`, {
      headers: { Authorization: `Bearer ${authToken}` },
      body: { reason: 'Duplicate corridor with pending metro extension.' }
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.status, 'rejected');
    assert.equal(res.body.data.verification_notes, 'Duplicate corridor with pending metro extension.');

    // Verify that NO production route was published for this rejected contribution
    const checkSub = await mockRequest(app, 'GET', `/api/admin/contributions/${submissionIdToReject}`, {
      headers: { Authorization: `Bearer ${authToken}` }
    });
    assert.equal(checkSub.body.data.status, 'rejected');
    assert.equal(checkSub.body.data.approved_route_id, null);
  });

  test('17. Attempting to reject an already-rejected submission is rejected (400)', async () => {
    const res = await mockRequest(app, 'POST', `/api/admin/contributions/${submissionIdToReject}/reject`, {
      headers: { Authorization: `Bearer ${authToken}` },
      body: { reason: 'Another reason' }
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.match(res.body.message, /already been reviewed/i);
  });

});
