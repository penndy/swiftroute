import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AdvancedMarker,
  AltitudeMode,
  Map as GoogleMap,
  type MapCameraChangedEvent,
  type MapCameraProps,
  Pin,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import {
  GestureHandling,
  Map3D,
  type Map3DRef,
  MapMode,
  Marker3D,
  Polyline3D,
} from '@vis.gl/react-google-maps/3d';
import {
  Building2,
  Clock,
  Layers,
  MapPin,
  Mountain,
  Navigation,
  Route,
  Satellite,
  ShieldCheck,
} from 'lucide-react';
import {
  buildGeodesicSurfacePath,
  computeCorridorFraming,
  computeLivePackageProgress,
  extractRouteLatLngPath,
  formatRouteDistance,
  formatRouteDuration,
  haversineDistanceMeters,
  resolveCityHubCoords,
  slicePathSegment,
  splitPathAtProgress,
} from '../utils/globeMath';
import type { PublicShipment } from '../utils/swiftroute';
import { useGoogleMapsState } from './GoogleMapsContext';
import { LivePackageAdvancedPin, LivePackageSvgBeacon } from './LivePackageBeacon';
import { installGoogle3DWhiteBackdrop } from '../utils/google3dBackdrop';

installGoogle3DWhiteBackdrop();

interface RouteHubMapProps {
  shipment: PublicShipment;
  highlightDestinationPin: boolean;
}

type MapDisplayMode = 'hybrid' | 'roadmap' | 'terrain' | '3d';

interface RouteStats {
  distanceMeters: number;
  durationMillis: number;
  isRoadRoute: boolean;
}

interface RouteCorridorLayerProps {
  origin: { lat: number; lng: number };
  current: { lat: number; lng: number };
  destination: { lat: number; lng: number };
  liveProgress: number;
  highlightDestinationPin: boolean;
  onStatsResolved: (
    stats: RouteStats,
    path: google.maps.LatLngLiteral[] | null,
  ) => void;
}

const RouteCorridorLayer: React.FC<RouteCorridorLayerProps> = ({
  origin,
  current,
  destination,
  liveProgress,
  highlightDestinationPin,
  onStatsResolved,
}) => {
  const map = useMap();
  const routesLib = useMapsLibrary('routes');
  const { getCachedRoute, setCachedRoute } = useGoogleMapsState();

  const layersRef = useRef<{
    haloOuter: google.maps.Polyline;
    haloInner: google.maps.Polyline;
    upcoming: google.maps.Polyline;
    traveled: google.maps.Polyline;
    corePulse: google.maps.Polyline;
  } | null>(null);
  const fullPathRef = useRef<google.maps.LatLngLiteral[] | null>(null);
  const liveProgressRef = useRef<number>(liveProgress);
  liveProgressRef.current = liveProgress;

  // Initialize persistent layered polylines once per map instance
  useEffect(() => {
    if (!map) return;

    const haloOuter = new google.maps.Polyline({
      strokeColor: '#34D399',
      strokeOpacity: 0.22,
      strokeWeight: 18,
      geodesic: true,
      zIndex: 1,
      map,
    });
    const haloInner = new google.maps.Polyline({
      strokeColor: '#10B981',
      strokeOpacity: 0.36,
      strokeWeight: 11,
      geodesic: true,
      zIndex: 2,
      map,
    });
    const upcoming = new google.maps.Polyline({
      strokeColor: '#0EA5E9',
      strokeOpacity: 0.78,
      strokeWeight: 5,
      geodesic: true,
      zIndex: 3,
      map,
    });
    const traveled = new google.maps.Polyline({
      strokeColor: '#10B981',
      strokeOpacity: 0.96,
      strokeWeight: 6,
      geodesic: true,
      zIndex: 4,
      map,
    });
    const corePulse = new google.maps.Polyline({
      strokeColor: '#ECFDF5',
      strokeOpacity: 0.88,
      strokeWeight: 2.5,
      geodesic: true,
      zIndex: 5,
      icons: [
        {
          icon: {
            path: google.maps.SymbolPath.CIRCLE,
            scale: 4,
            fillColor: '#FFFFFF',
            fillOpacity: 1,
            strokeColor: '#34D399',
            strokeWeight: 2,
          },
          offset: '0%',
          repeat: '56px',
        },
      ],
      map,
    });

    layersRef.current = { haloOuter, haloInner, upcoming, traveled, corePulse };

    let offsetPct = 0;
    const animTimer = window.setInterval(() => {
      if (document.hidden) return;
      offsetPct = (offsetPct + 2.5) % 100;
      corePulse.set('icons', [
        {
          icon: {
            path: google.maps.SymbolPath.CIRCLE,
            scale: 4,
            fillColor: '#FFFFFF',
            fillOpacity: 1,
            strokeColor: '#34D399',
            strokeWeight: 2,
          },
          offset: `${offsetPct}%`,
          repeat: '56px',
        },
      ]);
    }, 85);

    return () => {
      window.clearInterval(animTimer);
      haloOuter.setMap(null);
      haloInner.setMap(null);
      upcoming.setMap(null);
      traveled.setMap(null);
      corePulse.setMap(null);
      layersRef.current = null;
    };
  }, [map]);

  // Apply split path whenever route path or live package progress changes
  const syncPolylineSplit = useCallback(
    (path: google.maps.LatLngLiteral[], progress: number) => {
      const layers = layersRef.current;
      if (!layers || path.length < 2) return;
      const split = splitPathAtProgress(path, progress);
      const traveledPath =
        split.completedPath.length >= 2 ? split.completedPath : path;
      layers.haloOuter.setPath(traveledPath);
      layers.haloInner.setPath(traveledPath);
      layers.traveled.setPath(traveledPath);
      layers.corePulse.setPath(traveledPath);
      layers.upcoming.setPath(split.remainingPath);
    },
    [],
  );

  useEffect(() => {
    if (fullPathRef.current && fullPathRef.current.length >= 2) {
      syncPolylineSplit(fullPathRef.current, liveProgress);
    }
  }, [liveProgress, syncPolylineSplit]);

  // Compute street & highway corridor via modern Routes API SDK wrapper
  useEffect(() => {
    if (!map || !routesLib) return;

    const cacheKey = `${origin.lat.toFixed(4)},${origin.lng.toFixed(4)}->${current.lat.toFixed(4)},${current.lng.toFixed(4)}->${destination.lat.toFixed(4)},${destination.lng.toFixed(4)}`;
    const cached = getCachedRoute(cacheKey);

    let cancelled = false;

    if (cached && cached.path.length >= 2) {
      fullPathRef.current = cached.path;
      syncPolylineSplit(cached.path, liveProgressRef.current);
      if (!highlightDestinationPin && cached.viewport) {
        map.fitBounds(cached.viewport, 48);
      }
      onStatsResolved(
        {
          distanceMeters: cached.distanceMeters,
          durationMillis: cached.durationMillis,
          isRoadRoute: true,
        },
        cached.path,
      );
      return;
    }

    const intermediates =
      (Math.abs(current.lat - origin.lat) > 0.05 ||
        Math.abs(current.lng - origin.lng) > 0.05) &&
      (Math.abs(current.lat - destination.lat) > 0.05 ||
        Math.abs(current.lng - destination.lng) > 0.05)
        ? [{ location: { lat: current.lat, lng: current.lng }, via: true }]
        : undefined;

    (routesLib.Route as unknown as {
      computeRoutes: (req: Record<string, unknown>) => Promise<{
        routes?: Array<{
          path?: unknown[];
          distanceMeters?: number;
          durationMillis?: number;
          viewport?: google.maps.LatLngBounds;
        }>;
      }>;
    })
      .computeRoutes({
        origin: { lat: origin.lat, lng: origin.lng },
        destination: { lat: destination.lat, lng: destination.lng },
        ...(intermediates ? { intermediates } : {}),
        travelMode: 'DRIVING',
        fields: ['path', 'distanceMeters', 'durationMillis', 'viewport'],
      })
      .then((response) => {
        if (cancelled) return;
        const primaryRoute = response.routes?.[0];
        const literalPath = extractRouteLatLngPath(primaryRoute?.path);
        if (!primaryRoute || literalPath.length < 2) {
          const geodesicFallback = buildGeodesicSurfacePath(origin, destination, 36).map(
            (pt) => ({ lat: pt.lat, lng: pt.lng }),
          );
          fullPathRef.current = geodesicFallback;
          syncPolylineSplit(geodesicFallback, liveProgressRef.current);
          onStatsResolved(
            {
              distanceMeters: haversineDistanceMeters(origin, destination),
              durationMillis: 0,
              isRoadRoute: false,
            },
            null,
          );
          return;
        }

        fullPathRef.current = literalPath;
        syncPolylineSplit(literalPath, liveProgressRef.current);

        if (!highlightDestinationPin && primaryRoute.viewport) {
          map.fitBounds(primaryRoute.viewport, 48);
        }

        const distanceMeters =
          primaryRoute.distanceMeters ?? haversineDistanceMeters(origin, destination);
        const durationMillis = primaryRoute.durationMillis ?? 0;

        setCachedRoute(cacheKey, {
          path: literalPath,
          distanceMeters,
          durationMillis,
          viewport: primaryRoute.viewport ?? null,
        });

        onStatsResolved(
          {
            distanceMeters,
            durationMillis,
            isRoadRoute: true,
          },
          literalPath,
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('OVER_QUERY_LIMIT')) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        const geodesicFallback = buildGeodesicSurfacePath(origin, destination, 36).map(
          (pt) => ({ lat: pt.lat, lng: pt.lng }),
        );
        fullPathRef.current = geodesicFallback;
        syncPolylineSplit(geodesicFallback, liveProgressRef.current);
        onStatsResolved(
          {
            distanceMeters: haversineDistanceMeters(origin, destination),
            durationMillis: 0,
            isRoadRoute: false,
          },
          null,
        );
      });

    return () => {
      cancelled = true;
    };
  }, [
    map,
    routesLib,
    origin,
    current,
    destination,
    highlightDestinationPin,
    getCachedRoute,
    setCachedRoute,
    onStatsResolved,
    syncPolylineSplit,
  ]);

  return null;
};

export const RouteHubMap: React.FC<RouteHubMapProps> = ({
  shipment,
  highlightDestinationPin,
}) => {
  const { mapsAvailable, reportMapsError, getCachedRoute } = useGoogleMapsState();

  const [displayMode, setDisplayMode] = useState<MapDisplayMode>('hybrid');
  const [routeStats, setRouteStats] = useState<RouteStats | null>(null);
  const [roadPath, setRoadPath] = useState<google.maps.LatLngLiteral[] | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [pulsePhase, setPulsePhase] = useState(0.25);
  const map3dRef = useRef<Map3DRef | null>(null);

  const routeNodes = useMemo(() => {
    const origin = resolveCityHubCoords(shipment.originCity, 0);
    const current = resolveCityHubCoords(shipment.currentHub, 2);
    const destination = resolveCityHubCoords(shipment.destinationCity, 4);
    return { origin, current, destination };
  }, [shipment.originCity, shipment.currentHub, shipment.destinationCity]);

  useEffect(() => {
    if (shipment.status === 'Delivered') return;
    const posTimer = window.setInterval(() => {
      if (!document.hidden) {
        setNowMs(Date.now());
      }
    }, 1000);
    return () => window.clearInterval(posTimer);
  }, [shipment.status]);

  useEffect(() => {
    if (displayMode !== '3d') return;
    const pulseTimer = window.setInterval(() => {
      if (!document.hidden) {
        setPulsePhase((prev) => (prev >= 1 ? 0.16 : prev + 0.045));
      }
    }, 110);
    return () => window.clearInterval(pulseTimer);
  }, [displayMode]);

  const targetCamera = useMemo<MapCameraProps>(() => {
    if (highlightDestinationPin) {
      return {
        center: { lat: routeNodes.destination.lat, lng: routeNodes.destination.lng },
        zoom: 12,
      };
    }
    return {
      center: {
        lat: (routeNodes.origin.lat + routeNodes.destination.lat) / 2,
        lng: (routeNodes.origin.lng + routeNodes.destination.lng) / 2,
      },
      zoom: 4,
    };
  }, [highlightDestinationPin, routeNodes]);

  const [cameraProps, setCameraProps] = useState<MapCameraProps>(targetCamera);

  useEffect(() => {
    setCameraProps(targetCamera);
  }, [targetCamera]);

  // Pre-hydrate road path from shared context cache if Hero already fetched it
  useEffect(() => {
    const cacheKey = `${routeNodes.origin.lat.toFixed(4)},${routeNodes.origin.lng.toFixed(4)}->${routeNodes.current.lat.toFixed(4)},${routeNodes.current.lng.toFixed(4)}->${routeNodes.destination.lat.toFixed(4)},${routeNodes.destination.lng.toFixed(4)}`;
    const cached = getCachedRoute(cacheKey);
    if (cached && cached.path.length >= 2) {
      setRoadPath(cached.path);
      setRouteStats({
        distanceMeters: cached.distanceMeters,
        durationMillis: cached.durationMillis,
        isRoadRoute: true,
      });
    } else {
      setRoadPath(null);
      setRouteStats({
        distanceMeters: haversineDistanceMeters(
          routeNodes.origin,
          routeNodes.destination,
        ),
        durationMillis: 0,
        isRoadRoute: false,
      });
    }
  }, [routeNodes, getCachedRoute]);

  const handleCameraChange = useCallback((ev: MapCameraChangedEvent) => {
    setCameraProps(ev.detail);
  }, []);

  const handleStatsResolved = useCallback(
    (stats: RouteStats, path: google.maps.LatLngLiteral[] | null) => {
      setRouteStats(stats);
      if (path && path.length >= 2) {
        setRoadPath(path);
      }
    },
    [],
  );

  const corridorPath3D = useMemo(() => {
    if (roadPath && roadPath.length >= 2) {
      return roadPath.map((pt) => ({ lat: pt.lat, lng: pt.lng, altitude: 0 }));
    }
    return buildGeodesicSurfacePath(routeNodes.origin, routeNodes.destination, 36);
  }, [roadPath, routeNodes]);

  const liveProgress = useMemo(
    () =>
      computeLivePackageProgress(
        corridorPath3D,
        shipment.status,
        routeNodes.current,
        nowMs,
        shipment.updatedAtIso,
      ),
    [corridorPath3D, shipment.status, routeNodes, nowMs, shipment.updatedAtIso],
  );

  const splitCorridor3D = useMemo(() => {
    const split = splitPathAtProgress(corridorPath3D, liveProgress);
    return {
      livePoint: { ...split.livePoint, altitude: 0 },
      traveled: split.completedPath.map((pt) => ({ ...pt, altitude: 0 })),
      remaining: split.remainingPath.map((pt) => ({ ...pt, altitude: 0 })),
    };
  }, [corridorPath3D, liveProgress]);

  const pulseTrail3D = useMemo(() => {
    if (!splitCorridor3D || splitCorridor3D.traveled.length < 2) return [];
    const startFrac = Math.max(0, pulsePhase - 0.22);
    return slicePathSegment(splitCorridor3D.traveled, startFrac, pulsePhase).map((pt) => ({
      ...pt,
      altitude: 0,
    }));
  }, [splitCorridor3D, pulsePhase]);

  const livePackagePoint = splitCorridor3D.livePoint || {
    lat: routeNodes.current.lat,
    lng: routeNodes.current.lng,
    altitude: 0,
  };
  const livePackagePointRef = useRef(livePackagePoint);
  livePackagePointRef.current = livePackagePoint;

  // Fallback SVG quadratic Bezier live position for non-Maps environments
  const fallbackBeaconPos = useMemo(() => {
    const t = Math.max(0.03, Math.min(0.98, liveProgress));
    const oneMinusT = 1 - t;
    const x = oneMinusT * oneMinusT * 120 + 2 * oneMinusT * t * 400 + t * t * 680;
    const y = oneMinusT * oneMinusT * 205 + 2 * oneMinusT * t * 55 + t * t * 145;
    return { x, y };
  }, [liveProgress]);

  const focusNode = useCallback(
    (target: 'corridor' | 'origin' | 'current' | 'destination') => {
      if (target === 'corridor') {
        const framing = computeCorridorFraming(
          routeNodes.origin,
          routeNodes.destination,
        );
        setCameraProps({
          center: { lat: framing.center.lat, lng: framing.center.lng },
          zoom: 4,
        });
        map3dRef.current?.flyCameraTo({
          endCamera: {
            center: framing.center,
            range: framing.range,
            tilt: framing.tilt,
            heading: 0,
            roll: 0,
          },
          durationMillis: 850,
        });
        return;
      }

      const node = target === 'current' ? livePackagePointRef.current : routeNodes[target];
      setCameraProps({
        center: { lat: node.lat, lng: node.lng },
        zoom: 13,
      });
      map3dRef.current?.flyCameraTo({
        endCamera: {
          center: { lat: node.lat, lng: node.lng, altitude: 60 },
          range: 2400,
          tilt: 56,
          heading: 20,
          roll: 0,
        },
        durationMillis: 900,
      });
    },
    [routeNodes],
  );

  // Sync 3D camera when switching into 3D mode or clicking View on Map
  useEffect(() => {
    if (displayMode !== '3d' || !mapsAvailable) return;
    if (highlightDestinationPin) {
      focusNode('destination');
    } else {
      focusNode('corridor');
    }
  }, [displayMode, mapsAvailable, highlightDestinationPin, focusNode]);

  const initial3DFraming = useMemo(
    () =>
      highlightDestinationPin
        ? {
            center: {
              lat: routeNodes.destination.lat,
              lng: routeNodes.destination.lng,
              altitude: 60,
            },
            range: 2400,
            tilt: 56,
          }
        : computeCorridorFraming(routeNodes.origin, routeNodes.destination),
    [highlightDestinationPin, routeNodes],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-sky-50/70 border border-sky-200 rounded-xl px-4 py-3 text-xs text-slate-700">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
          <span>
            <strong>Privacy-Protected City/Hub Map:</strong> Markers display regional
            consolidation cities only. Street-level delivery addresses and GPS pins are
            never rendered publicly.
          </span>
        </div>
        {highlightDestinationPin && (
          <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-800">
            <MapPin className="w-3.5 h-3.5 text-emerald-700" />
            Destination Hub Highlighted: {shipment.destinationCity}
          </span>
        )}
      </div>

      {mapsAvailable ? (
        <div className="space-y-3">
          {/* Layer & Hub Focus Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              role="group"
              aria-label="Google Maps layer mode"
              className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200"
            >
              <button
                type="button"
                onClick={() => setDisplayMode('hybrid')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                  displayMode === 'hybrid'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Satellite className="w-3.5 h-3.5 text-sky-700" />
                Hybrid Satellite
              </button>
              <button
                type="button"
                onClick={() => setDisplayMode('roadmap')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                  displayMode === 'roadmap'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Layers className="w-3.5 h-3.5 text-sky-700" />
                Road Map
              </button>
              <button
                type="button"
                onClick={() => setDisplayMode('terrain')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                  displayMode === 'terrain'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Mountain className="w-3.5 h-3.5 text-emerald-700" />
                Terrain
              </button>
              <button
                type="button"
                onClick={() => setDisplayMode('3d')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                  displayMode === '3d'
                    ? 'bg-[#00553F] text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Building2 className="w-3.5 h-3.5" />
                3D Buildings
              </button>
            </div>

            <div className="inline-flex flex-wrap items-center gap-1 text-xs">
              <button
                type="button"
                onClick={() => focusNode('corridor')}
                className="px-2.5 py-1 rounded-md border border-slate-200 bg-white text-slate-700 font-medium hover:bg-sky-50"
              >
                Full Route
              </button>
              <button
                type="button"
                onClick={() => focusNode('origin')}
                className="px-2.5 py-1 rounded-md border border-sky-200 bg-sky-50/70 text-sky-900 font-medium hover:bg-sky-100"
              >
                Origin
              </button>
              <button
                type="button"
                onClick={() => focusNode('current')}
                className="px-2.5 py-1 rounded-md border border-emerald-200 bg-emerald-50/70 text-emerald-900 font-medium hover:bg-emerald-100"
              >
                Active Hub
              </button>
              <button
                type="button"
                onClick={() => focusNode('destination')}
                className="px-2.5 py-1 rounded-md border border-slate-300 bg-slate-50 text-slate-900 font-medium hover:bg-slate-100"
              >
                Destination
              </button>
            </div>
          </div>

          <div
            data-testid="google-hub-map"
            className="w-full h-[380px] rounded-xl overflow-hidden border border-slate-200 bg-white"
          >
            {displayMode === '3d' ? (
              <Map3D
                ref={map3dRef}
                id="route-hub-3d"
                mode={MapMode.HYBRID}
                defaultCenter={initial3DFraming.center}
                defaultRange={initial3DFraming.range}
                defaultTilt={initial3DFraming.tilt}
                defaultHeading={0}
                gestureHandling={GestureHandling.COOPERATIVE}
                internalUsageAttributionIds={['gmp_git_agentskills_v1']}
                onError={() => reportMapsError('Route Map3D runtime error')}
                style={{ width: '100%', height: '100%', backgroundColor: '#ffffff' }}
              >
                {/* Outer wide glowing aura along traveled 3D street & highway corridor */}
                <Polyline3D
                  path={
                    splitCorridor3D && splitCorridor3D.traveled.length >= 2
                      ? splitCorridor3D.traveled
                      : corridorPath3D
                  }
                  strokeColor="rgba(16, 185, 129, 0.32)"
                  strokeWidth={24}
                  outerColor="rgba(52, 211, 153, 0.18)"
                  outerWidth={0.95}
                  geodesic
                  zIndex={2}
                  altitudeMode={AltitudeMode.CLAMP_TO_GROUND}
                />
                {splitCorridor3D && splitCorridor3D.remaining.length >= 2 && (
                  <Polyline3D
                    path={splitCorridor3D.remaining}
                    strokeColor="rgba(14, 165, 233, 0.72)"
                    strokeWidth={6}
                    outerColor="rgba(224, 242, 254, 0.5)"
                    outerWidth={0.4}
                    geodesic
                    zIndex={2}
                    altitudeMode={AltitudeMode.CLAMP_TO_GROUND}
                  />
                )}
                <Polyline3D
                  path={
                    splitCorridor3D && splitCorridor3D.traveled.length >= 2
                      ? splitCorridor3D.traveled
                      : corridorPath3D
                  }
                  strokeColor="#10B981"
                  strokeWidth={10}
                  outerColor="#A7F3D0"
                  outerWidth={0.65}
                  geodesic
                  zIndex={3}
                  altitudeMode={AltitudeMode.CLAMP_TO_GROUND}
                />
                <Polyline3D
                  path={
                    splitCorridor3D && splitCorridor3D.traveled.length >= 2
                      ? splitCorridor3D.traveled
                      : corridorPath3D
                  }
                  strokeColor="#ECFDF5"
                  strokeWidth={3.5}
                  geodesic
                  zIndex={4}
                  altitudeMode={AltitudeMode.CLAMP_TO_GROUND}
                />
                {pulseTrail3D.length >= 2 && (
                  <Polyline3D
                    path={pulseTrail3D}
                    strokeColor="#6EE7B7"
                    strokeWidth={12}
                    outerColor="#FFFFFF"
                    outerWidth={0.45}
                    geodesic
                    zIndex={5}
                    altitudeMode={AltitudeMode.CLAMP_TO_GROUND}
                  />
                )}
                <Marker3D
                  position={{
                    lat: routeNodes.origin.lat,
                    lng: routeNodes.origin.lng,
                    altitude: 0,
                  }}
                  altitudeMode={AltitudeMode.CLAMP_TO_GROUND}
                  title={`Origin Hub: ${shipment.originCity}`}
                >
                  <Pin background="#0284C7" borderColor="#0369A1" glyphColor="#FFFFFF" />
                </Marker3D>
                <Marker3D
                  position={{
                    lat: livePackagePoint.lat,
                    lng: livePackagePoint.lng,
                    altitude: 0,
                  }}
                  altitudeMode={AltitudeMode.CLAMP_TO_GROUND}
                  zIndex={25}
                  title={`Live Package Location (${Math.round(liveProgress * 100)}%): ${shipment.currentHub}`}
                >
                  <LivePackageSvgBeacon size={44} />
                </Marker3D>
                <Marker3D
                  position={{
                    lat: routeNodes.destination.lat,
                    lng: routeNodes.destination.lng,
                    altitude: 0,
                  }}
                  altitudeMode={AltitudeMode.CLAMP_TO_GROUND}
                  title={`Destination Hub: ${shipment.destinationCity}`}
                >
                  <Pin
                    background={highlightDestinationPin ? '#047857' : '#0F172A'}
                    borderColor="#FFFFFF"
                    glyphColor="#FFFFFF"
                    scale={highlightDestinationPin ? 1.2 : 1}
                  />
                </Marker3D>
              </Map3D>
            ) : (
              <GoogleMap
                {...cameraProps}
                onCameraChanged={handleCameraChange}
                mapId="DEMO_MAP_ID"
                mapTypeId={displayMode}
                internalUsageAttributionIds={['gmp_git_agentskills_v1']}
                gestureHandling="cooperative"
                disableDefaultUI={false}
                className="w-full h-full"
              >
                <RouteCorridorLayer
                  origin={routeNodes.origin}
                  current={routeNodes.current}
                  destination={routeNodes.destination}
                  liveProgress={liveProgress}
                  highlightDestinationPin={highlightDestinationPin}
                  onStatsResolved={handleStatsResolved}
                />

                <AdvancedMarker
                  position={{
                    lat: routeNodes.origin.lat,
                    lng: routeNodes.origin.lng,
                  }}
                  title={`Origin Hub: ${shipment.originCity}`}
                >
                  <Pin background="#0284C7" borderColor="#0369A1" glyphColor="#FFFFFF" />
                </AdvancedMarker>

                <AdvancedMarker
                  position={{
                    lat: livePackagePoint.lat,
                    lng: livePackagePoint.lng,
                  }}
                  zIndex={20}
                  title={`Live Package Location (${Math.round(liveProgress * 100)}%): ${shipment.currentHub}`}
                >
                  <LivePackageAdvancedPin
                    label={`${Math.round(liveProgress * 100)}% · Live`}
                  />
                </AdvancedMarker>

                <AdvancedMarker
                  position={{
                    lat: routeNodes.destination.lat,
                    lng: routeNodes.destination.lng,
                  }}
                  title={`Destination Regional Hub: ${shipment.destinationCity}`}
                >
                  <Pin
                    background={highlightDestinationPin ? '#047857' : '#0F172A'}
                    borderColor="#FFFFFF"
                    glyphColor="#FFFFFF"
                    scale={highlightDestinationPin ? 1.25 : 1}
                  />
                </AdvancedMarker>
              </GoogleMap>
            )}
          </div>

          {/* Calculated Corridor Summary Strip */}
          {routeStats && (
            <div
              data-testid="route-corridor-summary"
              className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-xs"
            >
              <div className="flex items-center gap-2 text-slate-700">
                <Route className="w-4 h-4 text-emerald-700 shrink-0" />
                <div>
                  <p className="text-[11px] text-slate-500">
                    {routeStats.isRoadRoute ? 'Highway Corridor Distance' : 'Corridor Span'}
                  </p>
                  <p className="font-semibold text-slate-900 tabular-nums">
                    {formatRouteDistance(routeStats.distanceMeters)}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 text-slate-700">
                <Clock className="w-4 h-4 text-sky-700 shrink-0" />
                <div>
                  <p className="text-[11px] text-slate-500">Linehaul Drive Time</p>
                  <p className="font-semibold text-slate-900 tabular-nums">
                    {routeStats.durationMillis > 0
                      ? formatRouteDuration(routeStats.durationMillis)
                      : 'Multi-Modal Air / Linehaul'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 text-slate-700">
                <Navigation className="w-4 h-4 text-slate-600 shrink-0" />
                <div className="min-w-0">
                  <p className="text-[11px] text-slate-500">Active Regional Chain</p>
                  <p className="font-semibold text-slate-900 truncate">
                    {shipment.originCity} → {shipment.destinationCity}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Crisp interactive regional corridor map when Google Maps key is unavailable */
        <div
          data-testid="regional-hub-map-fallback"
          className="relative w-full h-[360px] rounded-xl overflow-hidden border border-sky-200 bg-gradient-to-br from-sky-50 via-white to-emerald-50/70 p-6 flex flex-col justify-between"
        >
          <svg
            viewBox="0 0 800 300"
            className="w-full h-56"
            role="img"
            aria-label={`Regional transit route from ${shipment.originCity} via ${shipment.currentHub} to ${shipment.destinationCity}`}
          >
            <defs>
              <linearGradient id="srRouteGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#0284C7" />
                <stop offset="50%" stopColor="#10B981" />
                <stop offset="100%" stopColor="#0F172A" />
              </linearGradient>
              <filter id="srGlow" x="-20%" y="-40%" width="140%" height="180%">
                <feGaussianBlur stdDeviation="5" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {[60, 120, 180, 240].map((y) => (
              <line
                key={y}
                x1="30"
                y1={y}
                x2="770"
                y2={y}
                stroke="#E0F2FE"
                strokeWidth="1"
              />
            ))}
            {[150, 300, 450, 600].map((x) => (
              <line
                key={x}
                x1={x}
                y1="24"
                x2={x}
                y2="270"
                stroke="#E0F2FE"
                strokeWidth="1"
              />
            ))}

            <path
              d="M 120 205 Q 400 55 680 145"
              fill="none"
              stroke="#34D399"
              strokeOpacity="0.35"
              strokeWidth="12"
              strokeLinecap="round"
              filter="url(#srGlow)"
            />
            <path
              d="M 120 205 Q 400 55 680 145"
              fill="none"
              stroke="url(#srRouteGrad)"
              strokeWidth="4.5"
              strokeLinecap="round"
            />
            <path
              d="M 120 205 Q 400 55 680 145"
              fill="none"
              stroke="#ECFDF5"
              strokeWidth="2"
              strokeDasharray="10 14"
              strokeLinecap="round"
            >
              <animate
                attributeName="stroke-dashoffset"
                from="48"
                to="0"
                dur="1.6s"
                repeatCount="indefinite"
              />
            </path>

            <circle cx="120" cy="205" r="10" fill="#0284C7" stroke="#FFFFFF" strokeWidth="3" />
            <text x="120" y="236" textAnchor="middle" className="fill-slate-900 text-[13px] font-semibold">
              {shipment.originCity}
            </text>
            <text x="120" y="254" textAnchor="middle" className="fill-sky-700 text-[11px]">
              Origin City Hub
            </text>

            <circle
              cx={fallbackBeaconPos.x}
              cy={fallbackBeaconPos.y}
              r="18"
              fill="#10B981"
              fillOpacity="0.25"
            >
              <animate attributeName="r" values="12;24;12" dur="2s" repeatCount="indefinite" />
              <animate attributeName="fill-opacity" values="0.45;0.08;0.45" dur="2s" repeatCount="indefinite" />
            </circle>
            <circle
              cx={fallbackBeaconPos.x}
              cy={fallbackBeaconPos.y}
              r="12"
              fill="#059669"
              stroke="#FFFFFF"
              strokeWidth="3"
            />
            <text
              x={fallbackBeaconPos.x}
              y={Math.max(24, fallbackBeaconPos.y - 34)}
              textAnchor="middle"
              className="fill-slate-900 text-[13px] font-semibold"
            >
              {shipment.currentHub}
            </text>
            <text
              x={fallbackBeaconPos.x}
              y={Math.max(40, fallbackBeaconPos.y - 18)}
              textAnchor="middle"
              className="fill-emerald-700 text-[11px] font-medium"
            >
              Live Package Beacon ({Math.round(liveProgress * 100)}%)
            </text>

            <circle
              cx="680"
              cy="145"
              r={highlightDestinationPin ? 16 : 11}
              fill={highlightDestinationPin ? '#059669' : '#0F172A'}
              stroke="#FFFFFF"
              strokeWidth="3"
            />
            {highlightDestinationPin && (
              <circle
                cx="680"
                cy="145"
                r="24"
                fill="none"
                stroke="#10B981"
                strokeWidth="2"
                strokeDasharray="4 4"
              />
            )}
            <text x="680" y="184" textAnchor="middle" className="fill-slate-900 text-[13px] font-semibold">
              {shipment.destinationCity}
            </text>
            <text x="680" y="202" textAnchor="middle" className="fill-emerald-800 text-[11px] font-semibold">
              {highlightDestinationPin
                ? 'Highlighted Destination Hub'
                : 'Destination Regional Depot'}
            </text>
          </svg>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-sky-200/80 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <Navigation className="w-3.5 h-3.5 text-sky-700" />
              City-level corridor view ({shipment.originCity} → {shipment.destinationCity})
            </span>
            <span className="font-mono tabular-nums text-slate-500">
              {shipment.displayTrackingId}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
