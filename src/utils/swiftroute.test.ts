import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIVE_GLOBAL_CORRIDORS,
  buildGeodesicSurfacePath,
  buildGreatCirclePoints,
  calculateDeliveryCountdown,
  computeCorridorFraming,
  computeLivePackageProgress,
  computePathProgressAtPoint,
  extractRouteLatLngPath,
  formatRouteDistance,
  formatRouteDuration,
  haversineDistanceMeters,
  resolveCityHubCoords,
  sampleGreatCircleArc,
  samplePointAlongPath,
  slicePathSegment,
  splitPathAtProgress,
} from './globeMath';
import {
  DEMO_DISPLAY_TRACKING_ID,
  DEMO_TRACKING_ID,
  SHIPMENT_STATUSES,
  buildDemoShipment,
  formatTrackingId,
  generateCryptoTrackingId,
  getStatusProgressPercent,
  isValidTrackingId,
  normalizeTrackingId,
  sanitizePublicShipment,
  validateCreateShipmentInput,
} from './swiftroute';

test('normalizes and formats 12-character SwiftRoute tracking IDs', () => {
  assert.equal(normalizeTrackingId(' sr-8x92k4m1p0 '), 'SR8X92K4M1P0');
  assert.equal(formatTrackingId('SR8X92K4M1P0'), 'SR-8X92K4M1P0');
  assert.equal(isValidTrackingId(DEMO_DISPLAY_TRACKING_ID), true);
  assert.equal(isValidTrackingId(DEMO_TRACKING_ID), true);
  assert.equal(isValidTrackingId('SR-123'), false);
});

test('generates cryptographically random non-sequential 12-char tracking IDs', () => {
  const generated = new Set<string>();
  for (let i = 0; i < 25; i += 1) {
    const id = generateCryptoTrackingId();
    assert.equal(id.length, 12);
    assert.equal(id.startsWith('SR'), true);
    assert.equal(isValidTrackingId(id), true);
    generated.add(id);
  }
  assert.equal(generated.size, 25);
});

test('computes status progress percentages across all 5 milestone stages', () => {
  assert.equal(SHIPMENT_STATUSES.length, 5);
  assert.equal(getStatusProgressPercent('Order Created'), 20);
  assert.equal(getStatusProgressPercent('Picked Up'), 40);
  assert.equal(getStatusProgressPercent('In Transit at Hub'), 60);
  assert.equal(getStatusProgressPercent('Out for Delivery'), 80);
  assert.equal(getStatusProgressPercent('Delivered'), 100);
});

test('sanitizePublicShipment strips any accidental PII or GPS fields', () => {
  const dirtyDoc: Record<string, unknown> = {
    trackingId: 'SR8X92K4M1P0',
    displayTrackingId: 'SR-8X92K4M1P0',
    status: 'In Transit at Hub',
    originCity: 'Chicago, IL',
    destinationCity: 'Seattle, WA',
    currentHub: 'Denver Regional Sort Hub, CO',
    estimatedDeliveryDate: '2026-11-27',
    serviceTier: 'SwiftRoute Priority Ground',
    milestones: [
      {
        id: 'ms-1',
        status: 'In Transit at Hub',
        hubCity: 'Denver Regional Sort Hub, CO',
        note: 'Sorted for westbound transfer',
        timestampIso: '2026-11-24T10:00:00.000Z',
      },
    ],
    recipientName: 'Secret Person',
    streetAddress: '123 Private Ln',
    recipientPhone: '555-0199',
    exactLat: 47.6062,
    exactLng: -122.3321,
  };

  const clean = sanitizePublicShipment(dirtyDoc, 'SR8X92K4M1P0');
  const serialized = JSON.stringify(clean);
  assert.equal(serialized.includes('Secret Person'), false);
  assert.equal(serialized.includes('123 Private Ln'), false);
  assert.equal(serialized.includes('555-0199'), false);
  assert.equal(serialized.includes('47.6062'), false);
});

test('buildDemoShipment contains zero customer PII and valid public milestones', () => {
  const demo = buildDemoShipment(Date.UTC(2026, 10, 24, 18, 0, 0));
  assert.equal(demo.trackingId, 'SR8X92K4M1P0');
  assert.equal(demo.displayTrackingId, 'SR-8X92K4M1P0');
  assert.equal(demo.milestones.length, 3);
  assert.equal(demo.originCity, 'Chicago, IL');
  assert.equal(demo.destinationCity, 'Seattle, WA');
});

test('validateCreateShipmentInput rejects invalid blueprint fields and accepts valid data', () => {
  const validInput = {
    trackingId: 'SR8X92K4M1P0',
    originCity: 'Chicago, IL',
    destinationCity: 'Seattle, WA',
    currentHub: 'Chicago Regional Hub, IL',
    estimatedDeliveryDate: '2026-11-28',
    initialNote: 'Manifest created',
    recipientName: 'Jordan Lee',
    recipientPhone: '+1 206 555 0144',
    recipientEmail: 'jordan@example.com',
    streetAddress: '410 Pine St, Suite 800, Seattle, WA 98101',
    internalDispatchNotes: 'Deliver to loading bay B',
  };
  assert.equal(validateCreateShipmentInput(validInput), null);
  assert.notEqual(
    validateCreateShipmentInput({ ...validInput, trackingId: '123' }),
    null,
  );
  assert.notEqual(
    validateCreateShipmentInput({ ...validInput, streetAddress: '12' }),
    null,
  );
});

test('resolves regional hub coordinates, corridors, and arc sampling', () => {
  const chicago = resolveCityHubCoords('Chicago, IL');
  const seattle = resolveCityHubCoords('Seattle, WA');
  assert.ok(Math.abs(chicago.lat - 41.8781) < 0.01);
  assert.ok(Math.abs(seattle.lng - -122.3321) < 0.01);
  const arc = buildGreatCirclePoints(chicago, seattle, 1, 16, 0.25);
  assert.equal(arc.length, 17);
  const mid = sampleGreatCircleArc(chicago, seattle, 1, 0.5, 0.25);
  const midRadius = Math.hypot(mid[0], mid[1], mid[2]);
  assert.ok(Math.abs(midRadius - 1.25) < 0.001);
  assert.ok(LIVE_GLOBAL_CORRIDORS.length >= 8);
});

test('calculates live delivery countdown from estimated delivery date', () => {
  const now = Date.UTC(2026, 10, 24, 18, 0, 0);
  const active = calculateDeliveryCountdown('2026-11-26', 'In Transit at Hub', now);
  assert.equal(active.isDelivered, false);
  assert.equal(active.days, 2);
  assert.equal(active.hours, 0);

  const delivered = calculateDeliveryCountdown('2026-11-26', 'Delivered', now);
  assert.equal(delivered.isDelivered, true);
  assert.equal(delivered.label, 'Delivered to Destination');
});

test('builds geodesic surface paths and corridor framing for Google Maps 3D', () => {
  const chicago = resolveCityHubCoords('Chicago, IL');
  const seattle = resolveCityHubCoords('Seattle, WA');

  const path = buildGeodesicSurfacePath(chicago, seattle, 16);
  assert.equal(path.length, 17);
  assert.ok(Math.abs(path[0].lat - chicago.lat) < 0.01);
  assert.ok(Math.abs(path[0].lng - chicago.lng) < 0.01);
  assert.ok(Math.abs(path[16].lat - seattle.lat) < 0.01);
  assert.ok(Math.abs(path[16].lng - seattle.lng) < 0.01);
  assert.equal(path[8].altitude, 0);

  const dist = haversineDistanceMeters(chicago, seattle);
  assert.ok(dist > 2600000 && dist < 3000000);

  const framing = computeCorridorFraming(chicago, seattle);
  assert.ok(framing.range > 3000000 && framing.range < 7000000);
  assert.ok(framing.center.lat > 43 && framing.center.lat < 46);
});

test('formats Google Routes API distance and duration cleanly', () => {
  assert.equal(formatRouteDistance(3321000), '3,321 km (2,064 mi)');
  assert.equal(formatRouteDuration(2700000), '45 min');
  assert.equal(formatRouteDuration(110700000), '30h 45m');
});

test('extracts route path from both LatLngAltitude properties and LatLng methods', () => {
  const mixed = [
    { lat: 41.8781, lng: -87.6298, altitude: 0 },
    { lat: () => 39.7392, lng: () => -104.9903 },
    { invalid: true },
  ];
  const parsed = extractRouteLatLngPath(mixed);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], { lat: 41.8781, lng: -87.6298 });
  assert.deepEqual(parsed[1], { lat: 39.7392, lng: -104.9903 });
});

test('splits route path at real-time package progress and anchors hub telemetry', () => {
  const chicago = resolveCityHubCoords('Chicago, IL');
  const denver = resolveCityHubCoords('Denver Regional Sort Hub, CO');
  const seattle = resolveCityHubCoords('Seattle, WA');
  const path = [chicago, denver, seattle];

  const denverProgress = computePathProgressAtPoint(path, denver);
  assert.ok(denverProgress > 0.35 && denverProgress < 0.65);

  const liveMid = computeLivePackageProgress(
    path,
    'In Transit at Hub',
    denver,
    Date.UTC(2026, 10, 25, 12, 0, 0),
  );
  assert.ok(liveMid >= 0.25 && liveMid <= 0.85);
  assert.equal(computeLivePackageProgress(path, 'Delivered', denver), 1);

  const split = splitPathAtProgress(path, liveMid);
  assert.ok(split.completedPath.length >= 2);
  assert.ok(split.remainingPath.length >= 2);
  const lastCompleted = split.completedPath[split.completedPath.length - 1];
  assert.deepEqual(lastCompleted, split.livePoint);
  assert.deepEqual(split.remainingPath[0], split.livePoint);

  const sampled = samplePointAlongPath(path, 0.5);
  assert.ok(sampled.lat > 39 && sampled.lat < 48);

  const pulse = slicePathSegment(path, 0.2, 0.45);
  assert.ok(pulse.length >= 2);
});


