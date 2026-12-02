export interface HubGeoPoint {
  lat: number;
  lng: number;
  label: string;
}

export interface CountdownBreakdown {
  isDelivered: boolean;
  isOverdue: boolean;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  label: string;
}

export const SWIFTROUTE_HUB_COORDS: Array<{
  keywords: string[];
  lat: number;
  lng: number;
  label: string;
}> = [
  { keywords: ['chicago', 'ord'], lat: 41.8781, lng: -87.6298, label: 'Chicago Hub, IL' },
  { keywords: ['seattle', 'sea'], lat: 47.6062, lng: -122.3321, label: 'Seattle Hub, WA' },
  { keywords: ['denver', 'den'], lat: 39.7392, lng: -104.9903, label: 'Denver Sort Hub, CO' },
  { keywords: ['austin', 'aus'], lat: 30.2672, lng: -97.7431, label: 'Austin Hub, TX' },
  { keywords: ['dallas', 'dfw'], lat: 32.7767, lng: -96.797, label: 'Dallas Hub, TX' },
  { keywords: ['boston', 'bos'], lat: 42.3601, lng: -71.0589, label: 'Boston Hub, MA' },
  { keywords: ['new york', 'newark', 'nyc', 'ewr'], lat: 40.7128, lng: -74.006, label: 'Newark / NY Hub' },
  { keywords: ['atlanta', 'atl'], lat: 33.749, lng: -84.388, label: 'Atlanta Hub, GA' },
  { keywords: ['miami', 'mia'], lat: 25.7617, lng: -80.1918, label: 'Miami Hub, FL' },
  { keywords: ['los angeles', 'lax'], lat: 34.0522, lng: -118.2437, label: 'Los Angeles Hub, CA' },
  { keywords: ['san francisco', 'oakland', 'sfo'], lat: 37.7749, lng: -122.4194, label: 'Bay Area Hub, CA' },
  { keywords: ['phoenix', 'phx'], lat: 33.4484, lng: -112.074, label: 'Phoenix Hub, AZ' },
  { keywords: ['minneapolis', 'msp'], lat: 44.9778, lng: -93.265, label: 'Minneapolis Hub, MN' },
  { keywords: ['memphis', 'mem'], lat: 35.1495, lng: -90.049, label: 'Memphis Hub, TN' },
  { keywords: ['columbus', 'cmh'], lat: 39.9612, lng: -82.9988, label: 'Columbus Hub, OH' },
  { keywords: ['charlotte', 'clt'], lat: 35.2271, lng: -80.8431, label: 'Charlotte Hub, NC' },
  { keywords: ['salt lake', 'slc'], lat: 40.7608, lng: -111.891, label: 'Salt Lake Hub, UT' },
  { keywords: ['portland', 'pdx'], lat: 45.5152, lng: -122.6784, label: 'Portland Hub, OR' },
  { keywords: ['houston', 'iah'], lat: 29.7604, lng: -95.3698, label: 'Houston Hub, TX' },
  { keywords: ['toronto', 'yyz'], lat: 43.6532, lng: -79.3832, label: 'Toronto Hub, ON' },
  { keywords: ['vancouver', 'yvr'], lat: 49.2827, lng: -123.1207, label: 'Vancouver Hub, BC' },
  { keywords: ['london', 'lhr'], lat: 51.5072, lng: -0.1276, label: 'London Gateway, UK' },
  { keywords: ['frankfurt', 'fra'], lat: 50.1109, lng: 8.6821, label: 'Frankfurt Gateway, DE' },
  { keywords: ['amsterdam', 'ams'], lat: 52.3676, lng: 4.9041, label: 'Amsterdam Gateway, NL' },
  { keywords: ['tokyo', 'nrt'], lat: 35.6762, lng: 139.6503, label: 'Tokyo Gateway, JP' },
  { keywords: ['singapore', 'sin'], lat: 1.3521, lng: 103.8198, label: 'Singapore Gateway, SG' },
];

export function resolveCityHubCoords(cityOrHub: string, fallbackIndex = 0): HubGeoPoint {
  const lower = cityOrHub.toLowerCase();
  for (const hub of SWIFTROUTE_HUB_COORDS) {
    if (hub.keywords.some((kw) => lower.includes(kw))) {
      return { lat: hub.lat, lng: hub.lng, label: cityOrHub || hub.label };
    }
  }
  // Deterministic regional hash fallback within major North American logistics corridor
  let hash = 0;
  for (let i = 0; i < lower.length; i += 1) {
    hash = (hash * 31 + lower.charCodeAt(i)) >>> 0;
  }
  const preset = SWIFTROUTE_HUB_COORDS[(hash + fallbackIndex) % 12];
  return {
    lat: preset.lat,
    lng: preset.lng,
    label: cityOrHub || preset.label,
  };
}

export function latLngToVector3(
  lat: number,
  lng: number,
  radius: number,
): [number, number, number] {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (lng + 180) * (Math.PI / 180);
  const x = -(radius * Math.sin(phi) * Math.cos(theta));
  const z = radius * Math.sin(phi) * Math.sin(theta);
  const y = radius * Math.cos(phi);
  return [x, y, z];
}

export interface GlobalTransitCorridor {
  id: string;
  from: { lat: number; lng: number; label: string };
  to: { lat: number; lng: number; label: string };
  speed: number;
  phase: number;
  altitude: number;
}

export const LIVE_GLOBAL_CORRIDORS: GlobalTransitCorridor[] = [
  {
    id: 'ord-sea',
    from: { lat: 41.8781, lng: -87.6298, label: 'Chicago Hub, IL' },
    to: { lat: 47.6062, lng: -122.3321, label: 'Seattle Hub, WA' },
    speed: 0.22,
    phase: 0.1,
    altitude: 0.16,
  },
  {
    id: 'ewr-lhr',
    from: { lat: 40.7128, lng: -74.006, label: 'Newark / NY Hub' },
    to: { lat: 51.5072, lng: -0.1276, label: 'London Gateway, UK' },
    speed: 0.18,
    phase: 0.35,
    altitude: 0.2,
  },
  {
    id: 'lax-nrt',
    from: { lat: 34.0522, lng: -118.2437, label: 'Los Angeles Hub, CA' },
    to: { lat: 35.6762, lng: 139.6503, label: 'Tokyo Gateway, JP' },
    speed: 0.15,
    phase: 0.62,
    altitude: 0.24,
  },
  {
    id: 'dfw-ewr',
    from: { lat: 32.7767, lng: -96.797, label: 'Dallas Hub, TX' },
    to: { lat: 40.7128, lng: -74.006, label: 'Newark / NY Hub' },
    speed: 0.26,
    phase: 0.48,
    altitude: 0.14,
  },
  {
    id: 'mia-fra',
    from: { lat: 25.7617, lng: -80.1918, label: 'Miami Hub, FL' },
    to: { lat: 50.1109, lng: 8.6821, label: 'Frankfurt Gateway, DE' },
    speed: 0.17,
    phase: 0.78,
    altitude: 0.21,
  },
  {
    id: 'den-bos',
    from: { lat: 39.7392, lng: -104.9903, label: 'Denver Sort Hub, CO' },
    to: { lat: 42.3601, lng: -71.0589, label: 'Boston Hub, MA' },
    speed: 0.24,
    phase: 0.21,
    altitude: 0.15,
  },
  {
    id: 'sfo-sin',
    from: { lat: 37.7749, lng: -122.4194, label: 'Bay Area Hub, CA' },
    to: { lat: 1.3521, lng: 103.8198, label: 'Singapore Gateway, SG' },
    speed: 0.14,
    phase: 0.88,
    altitude: 0.24,
  },
  {
    id: 'atl-ams',
    from: { lat: 33.749, lng: -84.388, label: 'Atlanta Hub, GA' },
    to: { lat: 52.3676, lng: 4.9041, label: 'Amsterdam Gateway, NL' },
    speed: 0.19,
    phase: 0.54,
    altitude: 0.2,
  },
  {
    id: 'lhr-sin',
    from: { lat: 51.5072, lng: -0.1276, label: 'London Gateway, UK' },
    to: { lat: 1.3521, lng: 103.8198, label: 'Singapore Gateway, SG' },
    speed: 0.16,
    phase: 0.05,
    altitude: 0.22,
  },
  {
    id: 'aus-yyz',
    from: { lat: 30.2672, lng: -97.7431, label: 'Austin Hub, TX' },
    to: { lat: 43.6532, lng: -79.3832, label: 'Toronto Hub, ON' },
    speed: 0.25,
    phase: 0.67,
    altitude: 0.14,
  },
];

export function sampleGreatCircleArc(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
  radius: number,
  t: number,
  maxAltitude = 0.22,
): [number, number, number] {
  const clamped = Math.max(0, Math.min(1, t));
  const [x1, y1, z1] = latLngToVector3(from.lat, from.lng, 1);
  const [x2, y2, z2] = latLngToVector3(to.lat, to.lng, 1);
  const lx = x1 * (1 - clamped) + x2 * clamped;
  const ly = y1 * (1 - clamped) + y2 * clamped;
  const lz = z1 * (1 - clamped) + z2 * clamped;
  const len = Math.hypot(lx, ly, lz) || 1;
  const arcLift = Math.sin(clamped * Math.PI) * maxAltitude;
  const r = radius + arcLift;
  return [(lx / len) * r, (ly / len) * r, (lz / len) * r];
}

export function buildGreatCirclePoints(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
  radius: number,
  segments = 48,
  maxAltitude = 0.22,
): Array<[number, number, number]> {
  const pts: Array<[number, number, number]> = [];
  for (let i = 0; i <= segments; i += 1) {
    pts.push(sampleGreatCircleArc(from, to, radius, i / segments, maxAltitude));
  }
  return pts;
}

export function calculateDeliveryCountdown(
  estimatedDeliveryDate: string,
  status: string,
  nowMs = Date.now(),
): CountdownBreakdown {
  if (status === 'Delivered') {
    return {
      isDelivered: true,
      isOverdue: false,
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 0,
      label: 'Delivered to Destination',
    };
  }

  // Target end-of-business delivery window (18:00 UTC) on the ETA date
  const parsed = Date.parse(`${estimatedDeliveryDate}T18:00:00Z`);
  if (Number.isNaN(parsed)) {
    return {
      isDelivered: false,
      isOverdue: false,
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 0,
      label: 'Scheduled Transit',
    };
  }

  const diffMs = parsed - nowMs;
  if (diffMs <= 0) {
    return {
      isDelivered: false,
      isOverdue: true,
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 0,
      label: 'Final Delivery Window Active',
    };
  }

  const totalSeconds = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return {
    isDelivered: false,
    isOverdue: false,
    days,
    hours,
    minutes,
    seconds,
    label: `${days}d ${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`,
  };
}

export interface LatLngAltitudePoint {
  lat: number;
  lng: number;
  altitude: number;
}

export function buildGeodesicSurfacePath(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
  segments = 32,
): LatLngAltitudePoint[] {
  const count = Math.max(2, segments);
  const points: LatLngAltitudePoint[] = [];
  const [x1, y1, z1] = latLngToVector3(from.lat, from.lng, 1);
  const [x2, y2, z2] = latLngToVector3(to.lat, to.lng, 1);

  for (let i = 0; i <= count; i += 1) {
    const t = i / count;
    const lx = x1 * (1 - t) + x2 * t;
    const ly = y1 * (1 - t) + y2 * t;
    const lz = z1 * (1 - t) + z2 * t;
    const len = Math.hypot(lx, ly, lz) || 1;
    const nx = lx / len;
    const ny = ly / len;
    const nz = lz / len;

    const lat = 90 - Math.acos(Math.max(-1, Math.min(1, ny))) * (180 / Math.PI);
    const theta = Math.atan2(nz, -nx);
    let lng = theta * (180 / Math.PI) - 180;
    if (lng < -180) lng += 360;
    if (lng > 180) lng -= 360;

    points.push({
      lat: Number(lat.toFixed(5)),
      lng: Number(lng.toFixed(5)),
      altitude: 0,
    });
  }

  return points;
}

export function haversineDistanceMeters(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
): number {
  const toRad = Math.PI / 180;
  const dLat = (to.lat - from.lat) * toRad;
  const dLng = (to.lng - from.lng) * toRad;
  const lat1 = from.lat * toRad;
  const lat2 = to.lat * toRad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(6371000 * c);
}

export function computeCorridorFraming(
  origin: { lat: number; lng: number },
  destination: { lat: number; lng: number },
): { center: LatLngAltitudePoint; range: number; tilt: number } {
  const midLat = (origin.lat + destination.lat) / 2;
  const midLng = (origin.lng + destination.lng) / 2;
  const spanMeters = haversineDistanceMeters(origin, destination);
  const range = Math.max(850000, Math.min(11000000, Math.round(spanMeters * 1.95)));
  return {
    center: { lat: midLat, lng: midLng, altitude: 0 },
    range,
    tilt: spanMeters > 4500000 ? 12 : 28,
  };
}

export function formatRouteDistance(distanceMeters: number): string {
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) {
    return 'Calculating';
  }
  const km = distanceMeters / 1000;
  const miles = distanceMeters / 1609.344;
  return `${Math.round(km).toLocaleString('en-US')} km (${Math.round(miles).toLocaleString('en-US')} mi)`;
}

export function formatRouteDuration(durationMillis: number): string {
  if (!Number.isFinite(durationMillis) || durationMillis <= 0) {
    return 'Calculating';
  }
  const totalMinutes = Math.max(1, Math.round(durationMillis / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours === 0) {
    return `${mins} min`;
  }
  if (mins === 0) {
    return `${hours}h`;
  }
  return `${hours}h ${mins}m`;
}

export function extractRouteLatLngPath(
  rawPath: unknown[] | null | undefined,
): Array<{ lat: number; lng: number }> {
  if (!Array.isArray(rawPath)) return [];
  const out: Array<{ lat: number; lng: number }> = [];
  for (const item of rawPath) {
    if (!item || typeof item !== 'object') continue;
    const pt = item as {
      lat?: number | (() => number);
      lng?: number | (() => number);
    };
    const lat = typeof pt.lat === 'function' ? pt.lat() : pt.lat;
    const lng = typeof pt.lng === 'function' ? pt.lng() : pt.lng;
    if (
      typeof lat === 'number' &&
      typeof lng === 'number' &&
      Number.isFinite(lat) &&
      Number.isFinite(lng)
    ) {
      out.push({ lat, lng });
    }
  }
  return out;
}

function buildCumulativeDistances(
  path: Array<{ lat: number; lng: number }>,
): { cumulative: number[]; total: number } {
  const cumulative = [0];
  let total = 0;
  for (let i = 1; i < path.length; i += 1) {
    total += haversineDistanceMeters(path[i - 1], path[i]);
    cumulative.push(total);
  }
  return { cumulative, total };
}

export function samplePointAlongPath(
  path: Array<{ lat: number; lng: number }>,
  progress: number,
): { lat: number; lng: number } {
  if (path.length === 0) return { lat: 0, lng: 0 };
  if (path.length === 1) return { lat: path[0].lat, lng: path[0].lng };

  const clamped = Math.max(0, Math.min(1, progress));
  if (clamped <= 0) return { lat: path[0].lat, lng: path[0].lng };
  if (clamped >= 1) {
    const last = path[path.length - 1];
    return { lat: last.lat, lng: last.lng };
  }

  const { cumulative, total } = buildCumulativeDistances(path);
  if (total <= 0) {
    return { lat: path[0].lat, lng: path[0].lng };
  }

  const targetDist = clamped * total;
  for (let i = 1; i < cumulative.length; i += 1) {
    if (cumulative[i] >= targetDist) {
      const prevDist = cumulative[i - 1];
      const segLen = cumulative[i] - prevDist;
      const frac = segLen > 0 ? (targetDist - prevDist) / segLen : 0;
      const a = path[i - 1];
      const b = path[i];
      return {
        lat: Number((a.lat + (b.lat - a.lat) * frac).toFixed(6)),
        lng: Number((a.lng + (b.lng - a.lng) * frac).toFixed(6)),
      };
    }
  }

  const last = path[path.length - 1];
  return { lat: last.lat, lng: last.lng };
}

export function computePathProgressAtPoint(
  path: Array<{ lat: number; lng: number }>,
  target: { lat: number; lng: number },
): number {
  if (path.length < 2) return 0.5;
  const { cumulative, total } = buildCumulativeDistances(path);
  if (total <= 0) return 0.5;

  const cosLat = Math.cos((target.lat * Math.PI) / 180) || 1;
  let bestDistSq = Infinity;
  let bestMetersAlong = total * 0.5;

  for (let i = 0; i < path.length - 1; i += 1) {
    const a = path[i];
    const b = path[i + 1];
    const ax = a.lng * cosLat;
    const ay = a.lat;
    const bx = b.lng * cosLat;
    const by = b.lat;
    const px = target.lng * cosLat;
    const py = target.lat;

    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq > 0
        ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq))
        : 0;
    const projX = ax + dx * t;
    const projY = ay + dy * t;
    const dSq = (px - projX) * (px - projX) + (py - projY) * (py - projY);

    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      const segLen = cumulative[i + 1] - cumulative[i];
      bestMetersAlong = cumulative[i] + segLen * t;
    }
  }

  return Math.max(0, Math.min(1, bestMetersAlong / total));
}

export function computeLivePackageProgress(
  path: Array<{ lat: number; lng: number }>,
  status: string,
  currentHub: { lat: number; lng: number } | null,
  nowMs = Date.now(),
  updatedAtIso?: string,
): number {
  if (status === 'Delivered') return 1;
  if (status === 'Order Created') return 0.015;

  const hubRatio =
    currentHub && path.length >= 2
      ? computePathProgressAtPoint(path, currentHub)
      : 0.5;

  let base = 0.5;
  let minBound = 0.08;
  let maxBound = 0.96;

  if (status === 'Picked Up') {
    minBound = 0.1;
    maxBound = 0.36;
    base = Math.max(minBound, Math.min(maxBound, hubRatio > 0.08 ? hubRatio : 0.22));
  } else if (status === 'In Transit at Hub') {
    minBound = 0.25;
    maxBound = 0.82;
    base = Math.max(minBound, Math.min(maxBound, hubRatio));
  } else if (status === 'Out for Delivery') {
    minBound = 0.84;
    maxBound = 0.965;
    base = Math.max(minBound, Math.min(maxBound, Math.max(0.87, hubRatio)));
  }

  // Smooth deterministic real-time motion along the active corridor segment
  const anchorMs = updatedAtIso ? Date.parse(updatedAtIso) : NaN;
  const elapsedMs = Number.isFinite(anchorMs)
    ? Math.max(0, nowMs - anchorMs)
    : nowMs;
  const liveOffset = ((elapsedMs % 45_000) / 45_000) * 0.014;
  return Math.max(minBound, Math.min(maxBound, base + liveOffset));
}

export function splitPathAtProgress(
  path: Array<{ lat: number; lng: number }>,
  progress: number,
): {
  livePoint: { lat: number; lng: number };
  completedPath: Array<{ lat: number; lng: number }>;
  remainingPath: Array<{ lat: number; lng: number }>;
} {
  if (path.length === 0) {
    return {
      livePoint: { lat: 0, lng: 0 },
      completedPath: [],
      remainingPath: [],
    };
  }
  if (path.length === 1) {
    const pt = { lat: path[0].lat, lng: path[0].lng };
    return {
      livePoint: pt,
      completedPath: [pt],
      remainingPath: [pt],
    };
  }

  const clamped = Math.max(0, Math.min(1, progress));
  if (clamped <= 0) {
    const first = { lat: path[0].lat, lng: path[0].lng };
    return {
      livePoint: first,
      completedPath: [],
      remainingPath: path.map((p) => ({ lat: p.lat, lng: p.lng })),
    };
  }
  if (clamped >= 1) {
    const last = { lat: path[path.length - 1].lat, lng: path[path.length - 1].lng };
    return {
      livePoint: last,
      completedPath: path.map((p) => ({ lat: p.lat, lng: p.lng })),
      remainingPath: [],
    };
  }

  const { cumulative, total } = buildCumulativeDistances(path);
  if (total <= 0) {
    const first = { lat: path[0].lat, lng: path[0].lng };
    return {
      livePoint: first,
      completedPath: [first, first],
      remainingPath: path.map((p) => ({ lat: p.lat, lng: p.lng })),
    };
  }

  const targetDist = clamped * total;
  const completedPath: Array<{ lat: number; lng: number }> = [
    { lat: path[0].lat, lng: path[0].lng },
  ];

  for (let i = 1; i < cumulative.length; i += 1) {
    if (cumulative[i] >= targetDist) {
      const prevDist = cumulative[i - 1];
      const segLen = cumulative[i] - prevDist;
      const frac = segLen > 0 ? (targetDist - prevDist) / segLen : 0;
      const a = path[i - 1];
      const b = path[i];
      const livePoint = {
        lat: Number((a.lat + (b.lat - a.lat) * frac).toFixed(6)),
        lng: Number((a.lng + (b.lng - a.lng) * frac).toFixed(6)),
      };
      completedPath.push(livePoint);
      const remainingPath = [
        livePoint,
        ...path.slice(i).map((p) => ({ lat: p.lat, lng: p.lng })),
      ];
      return { livePoint, completedPath, remainingPath };
    }
    completedPath.push({ lat: path[i].lat, lng: path[i].lng });
  }

  const last = { lat: path[path.length - 1].lat, lng: path[path.length - 1].lng };
  return {
    livePoint: last,
    completedPath: path.map((p) => ({ lat: p.lat, lng: p.lng })),
    remainingPath: [],
  };
}

export function slicePathSegment(
  path: Array<{ lat: number; lng: number }>,
  startFraction: number,
  endFraction: number,
): Array<{ lat: number; lng: number }> {
  if (path.length < 2) return [];
  const start = Math.max(0, Math.min(1, startFraction));
  const end = Math.max(start, Math.min(1, endFraction));
  if (end - start < 0.002) return [];

  const { cumulative, total } = buildCumulativeDistances(path);
  if (total <= 0) return [];

  const startDist = start * total;
  const endDist = end * total;
  const segment: Array<{ lat: number; lng: number }> = [
    samplePointAlongPath(path, start),
  ];

  for (let i = 1; i < path.length - 1; i += 1) {
    if (cumulative[i] > startDist && cumulative[i] < endDist) {
      segment.push({ lat: path[i].lat, lng: path[i].lng });
    }
  }

  segment.push(samplePointAlongPath(path, end));
  return segment;
}




