import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AltitudeMode, Pin, useMapsLibrary } from '@vis.gl/react-google-maps';
import {
  GestureHandling,
  Map3D,
  type Map3DRef,
  MapMode,
  Marker3D,
  Polyline3D,
} from '@vis.gl/react-google-maps/3d';
import { Building2, Compass, Globe2, Layers, Sun } from 'lucide-react';
import {
  buildGeodesicSurfacePath,
  computeCorridorFraming,
  computeLivePackageProgress,
  extractRouteLatLngPath,
  resolveCityHubCoords,
  slicePathSegment,
  splitPathAtProgress,
} from '../utils/globeMath';
import { useGoogleMapsState } from './GoogleMapsContext';
import { LivePackageSvgBeacon } from './LivePackageBeacon';
import { ThreeEarthFallback } from './ThreeEarthFallback';
import { installGoogle3DWhiteBackdrop } from '../utils/google3dBackdrop';

installGoogle3DWhiteBackdrop();

interface GlobeCanvasProps {
  originCity?: string;
  destinationCity?: string;
  currentHub?: string;
  status?: string;
  updatedAtIso?: string;
  heightClassName?: string;
}

type EarthViewPreset = 'globe' | 'corridor' | 'street';

export const GlobeCanvas: React.FC<GlobeCanvasProps> = ({
  originCity,
  destinationCity,
  currentHub,
  status,
  updatedAtIso,
  heightClassName = 'h-[360px] sm:h-[420px]',
}) => {
  const { mapsAvailable, reportMapsError, getCachedRoute, setCachedRoute } =
    useGoogleMapsState();

  const [useSolarFallback, setUseSolarFallback] = useState(false);
  const [map3dMode, setMap3dMode] = useState<MapMode>(MapMode.HYBRID);
  const [preset, setPreset] = useState<EarthViewPreset>('corridor');
  const [computedRoadPath, setComputedRoadPath] = useState<
    Array<{ lat: number; lng: number; altitude: number }> | null
  >(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [pulsePhase, setPulsePhase] = useState(0.25);

  const map3dRef = useRef<Map3DRef | null>(null);
  const routesLib = useMapsLibrary('routes');

  const routeNodes = useMemo(() => {
    if (!originCity || !destinationCity) return null;
    return {
      origin: resolveCityHubCoords(originCity, 0),
      dest: resolveCityHubCoords(destinationCity, 4),
      current: currentHub ? resolveCityHubCoords(currentHub, 2) : null,
    };
  }, [originCity, destinationCity, currentHub]);

  // Compute driving corridor via modern Routes API SDK wrapper when parcel is active
  useEffect(() => {
    if (!mapsAvailable || useSolarFallback || !routesLib || !routeNodes) {
      setComputedRoadPath(null);
      return;
    }

    const cacheKey = `${routeNodes.origin.lat.toFixed(4)},${routeNodes.origin.lng.toFixed(4)}->${routeNodes.current ? `${routeNodes.current.lat.toFixed(4)},${routeNodes.current.lng.toFixed(4)}->` : ''}${routeNodes.dest.lat.toFixed(4)},${routeNodes.dest.lng.toFixed(4)}`;
    const cached = getCachedRoute(cacheKey);
    if (cached && cached.path.length >= 2) {
      setComputedRoadPath(
        cached.path.map((pt) => ({ lat: pt.lat, lng: pt.lng, altitude: 0 })),
      );
      return;
    }

    const intermediates =
      routeNodes.current &&
      (Math.abs(routeNodes.current.lat - routeNodes.origin.lat) > 0.05 ||
        Math.abs(routeNodes.current.lng - routeNodes.origin.lng) > 0.05) &&
      (Math.abs(routeNodes.current.lat - routeNodes.dest.lat) > 0.05 ||
        Math.abs(routeNodes.current.lng - routeNodes.dest.lng) > 0.05)
        ? [{ location: { lat: routeNodes.current.lat, lng: routeNodes.current.lng }, via: true }]
        : undefined;

    let cancelled = false;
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
        origin: { lat: routeNodes.origin.lat, lng: routeNodes.origin.lng },
        destination: { lat: routeNodes.dest.lat, lng: routeNodes.dest.lng },
        ...(intermediates ? { intermediates } : {}),
        travelMode: 'DRIVING',
        fields: ['path', 'distanceMeters', 'durationMillis', 'viewport'],
      })
      .then((response) => {
        if (cancelled) return;
        const primary = response.routes?.[0];
        const literalPath = extractRouteLatLngPath(primary?.path);
        if (!primary || literalPath.length < 2) {
          setComputedRoadPath(null);
          return;
        }
        setCachedRoute(cacheKey, {
          path: literalPath,
          distanceMeters: primary.distanceMeters ?? 0,
          durationMillis: primary.durationMillis ?? 0,
          viewport: primary.viewport ?? null,
        });
        setComputedRoadPath(
          literalPath.map((pt) => ({ lat: pt.lat, lng: pt.lng, altitude: 0 })),
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('OVER_QUERY_LIMIT')) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        setComputedRoadPath(null);
      });

    return () => {
      cancelled = true;
    };
  }, [
    mapsAvailable,
    useSolarFallback,
    routesLib,
    routeNodes,
    getCachedRoute,
    setCachedRoute,
  ]);

  const routePath3D = useMemo(() => {
    if (!routeNodes) return null;
    if (computedRoadPath && computedRoadPath.length >= 2) {
      return computedRoadPath;
    }
    return buildGeodesicSurfacePath(routeNodes.origin, routeNodes.dest, 36);
  }, [routeNodes, computedRoadPath]);

  // Live 1s position tick & smooth glowing pulse animation along Google Earth route
  useEffect(() => {
    if (!routePath3D || routePath3D.length < 2) return;
    const posTimer =
      status === 'Delivered'
        ? undefined
        : window.setInterval(() => {
            if (!document.hidden) {
              setNowMs(Date.now());
            }
          }, 1000);
    const pulseTimer = window.setInterval(() => {
      if (!document.hidden) {
        setPulsePhase((prev) => (prev >= 1 ? 0.16 : prev + 0.045));
      }
    }, 110);
    return () => {
      if (posTimer !== undefined) window.clearInterval(posTimer);
      window.clearInterval(pulseTimer);
    };
  }, [routePath3D, status]);

  const liveProgress = useMemo(() => {
    if (!routePath3D || !routeNodes) return 0.5;
    return computeLivePackageProgress(
      routePath3D,
      status || 'In Transit at Hub',
      routeNodes.current,
      nowMs,
      updatedAtIso,
    );
  }, [status, routePath3D, routeNodes, nowMs, updatedAtIso]);

  const splitPath3D = useMemo(() => {
    if (!routePath3D || routePath3D.length < 2) return null;
    const split = splitPathAtProgress(routePath3D, liveProgress);
    return {
      livePoint: { ...split.livePoint, altitude: 0 },
      traveled: split.completedPath.map((pt) => ({ ...pt, altitude: 0 })),
      remaining: split.remainingPath.map((pt) => ({ ...pt, altitude: 0 })),
    };
  }, [routePath3D, liveProgress]);

  const livePointRef = useRef<{ lat: number; lng: number; altitude: number } | null>(null);
  livePointRef.current = splitPath3D?.livePoint ?? null;

  const pulseTrail3D = useMemo(() => {
    if (!splitPath3D || splitPath3D.traveled.length < 2) return [];
    const startFrac = Math.max(0, pulsePhase - 0.22);
    return slicePathSegment(splitPath3D.traveled, startFrac, pulsePhase).map((pt) => ({
      ...pt,
      altitude: 0,
    }));
  }, [splitPath3D, pulsePhase]);

  const applyCameraPreset = useCallback(
    (nextPreset: EarthViewPreset) => {
      setPreset(nextPreset);
      const map3d = map3dRef.current;
      if (!map3d) return;

      if (nextPreset === 'globe') {
        map3d.flyCameraTo({
          endCamera: {
            center: { lat: 37.5, lng: -95.0, altitude: 0 },
            range: 13500000,
            tilt: 0,
            heading: 0,
            roll: 0,
          },
          durationMillis: 900,
        });
        return;
      }

      if (nextPreset === 'street') {
        const focusNode =
          livePointRef.current ||
          routeNodes?.current ||
          routeNodes?.dest ||
          resolveCityHubCoords('Chicago, IL', 0);
        map3d.flyCameraTo({
          endCamera: {
            center: { lat: focusNode.lat, lng: focusNode.lng, altitude: 60 },
            range: 2200,
            tilt: 58,
            heading: 24,
            roll: 0,
          },
          durationMillis: 1000,
        });
        return;
      }

      if (routeNodes) {
        const framing = computeCorridorFraming(routeNodes.origin, routeNodes.dest);
        map3d.flyCameraTo({
          endCamera: {
            center: framing.center,
            range: framing.range,
            tilt: framing.tilt,
            heading: 0,
            roll: 0,
          },
          durationMillis: 900,
        });
      } else {
        map3d.flyCameraTo({
          endCamera: {
            center: { lat: 39.5, lng: -98.35, altitude: 0 },
            range: 5200000,
            tilt: 20,
            heading: 0,
            roll: 0,
          },
          durationMillis: 900,
        });
      }
    },
    [routeNodes],
  );

  // Reframe cleanly whenever tracked parcel changes
  useEffect(() => {
    if (!mapsAvailable || useSolarFallback || !routeNodes) return;
    const framing = computeCorridorFraming(routeNodes.origin, routeNodes.dest);
    setPreset('corridor');
    map3dRef.current?.flyCameraTo({
      endCamera: {
        center: framing.center,
        range: framing.range,
        tilt: framing.tilt,
        heading: 0,
        roll: 0,
      },
      durationMillis: 950,
    });
  }, [mapsAvailable, useSolarFallback, routeNodes]);

  const showGoogleMaps3D = mapsAvailable && !useSolarFallback;

  return (
    <div
      data-testid="earth-globe-container"
      className={`flex flex-col w-full ${heightClassName} select-none rounded-2xl overflow-hidden bg-white border border-sky-100/90 shadow-xs`}
    >
      {/* Clean White Header Bar (keeps Google Maps 3D viewport 100% unobstructed) */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-2 bg-white border-b border-sky-100 shrink-0">
        {mapsAvailable ? (
          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 border border-slate-200/80">
            <button
              type="button"
              onClick={() => setUseSolarFallback(false)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                !useSolarFallback
                  ? 'bg-[#00553F] text-white'
                  : 'text-slate-700 hover:bg-white'
              }`}
            >
              <Globe2 className="w-3 h-3" />
              <span>Google 3D</span>
            </button>
            <button
              type="button"
              onClick={() => setUseSolarFallback(true)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                useSolarFallback
                  ? 'bg-[#00553F] text-white'
                  : 'text-slate-700 hover:bg-white'
              }`}
            >
              <Sun className="w-3 h-3" />
              <span>Solar Earth</span>
            </button>
          </div>
        ) : (
          <span className="text-[11px] font-semibold text-slate-600 px-1">
            Interactive 3D Earth
          </span>
        )}

        {showGoogleMaps3D && (
          <div className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-slate-100 border border-slate-200/80">
            <button
              type="button"
              onClick={() => applyCameraPreset('globe')}
              aria-label="Zoom out to global Earth view"
              className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                preset === 'globe'
                  ? 'bg-white text-sky-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Globe
            </button>
            <button
              type="button"
              onClick={() => applyCameraPreset('corridor')}
              aria-label="Frame regional hub corridor"
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                preset === 'corridor'
                  ? 'bg-white text-sky-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Compass className="w-3 h-3" />
              <span>Corridor</span>
            </button>
            <button
              type="button"
              onClick={() => applyCameraPreset('street')}
              aria-label="Inspect street-level 3D buildings"
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                preset === 'street'
                  ? 'bg-white text-sky-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Building2 className="w-3 h-3" />
              <span>Street 3D</span>
            </button>
            <button
              type="button"
              onClick={() =>
                setMap3dMode((m) =>
                  m === MapMode.HYBRID ? MapMode.SATELLITE : MapMode.HYBRID,
                )
              }
              aria-label="Toggle street and city labels"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold text-slate-700 hover:bg-white border-l border-slate-200 ml-0.5 pl-2"
            >
              <Layers className="w-3 h-3 text-sky-700" />
              <span>{map3dMode === MapMode.HYBRID ? 'Labels' : 'Satellite'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Unobstructed 3D Viewport */}
      <div className="relative flex-1 min-h-0 bg-white">
        {showGoogleMaps3D ? (
          <div data-testid="google-earth-3d" className="w-full h-full bg-white">
            <Map3D
              ref={map3dRef}
              id="hero-earth-3d"
              mode={map3dMode}
              defaultCenter={{ lat: 39.5, lng: -98.35, altitude: 0 }}
              defaultRange={5400000}
              defaultTilt={20}
              defaultHeading={0}
              defaultRoll={0}
              gestureHandling={GestureHandling.COOPERATIVE}
              internalUsageAttributionIds={['gmp_git_agentskills_v1']}
              onError={() => reportMapsError('Map3D runtime error')}
              style={{ width: '100%', height: '100%', backgroundColor: '#ffffff' }}
            >
              {routePath3D && routePath3D.length >= 2 && (
                <>
                  {/* Outer wide emerald glow aura along the traveled corridor up to the live package */}
                  <Polyline3D
                    path={
                      splitPath3D && splitPath3D.traveled.length >= 2
                        ? splitPath3D.traveled
                        : routePath3D
                    }
                    strokeColor="rgba(16, 185, 129, 0.32)"
                    strokeWidth={24}
                    outerColor="rgba(52, 211, 153, 0.18)"
                    outerWidth={0.95}
                    geodesic
                    zIndex={2}
                    altitudeMode={AltitudeMode.CLAMP_TO_GROUND}
                  />

                  {/* Upcoming corridor ahead of live package */}
                  {splitPath3D && splitPath3D.remaining.length >= 2 && (
                    <Polyline3D
                      path={splitPath3D.remaining}
                      strokeColor="rgba(14, 165, 233, 0.72)"
                      strokeWidth={6}
                      outerColor="rgba(224, 242, 254, 0.5)"
                      outerWidth={0.4}
                      geodesic
                      zIndex={2}
                      altitudeMode={AltitudeMode.CLAMP_TO_GROUND}
                    />
                  )}

                  {/* Active glowing corridor line from origin to real-time package position */}
                  <Polyline3D
                    path={
                      splitPath3D && splitPath3D.traveled.length >= 2
                        ? splitPath3D.traveled
                        : routePath3D
                    }
                    strokeColor="#10B981"
                    strokeWidth={10}
                    outerColor="#A7F3D0"
                    outerWidth={0.65}
                    geodesic
                    zIndex={3}
                    altitudeMode={AltitudeMode.CLAMP_TO_GROUND}
                  />

                  {/* Bright inner core filament */}
                  <Polyline3D
                    path={
                      splitPath3D && splitPath3D.traveled.length >= 2
                        ? splitPath3D.traveled
                        : routePath3D
                    }
                    strokeColor="#ECFDF5"
                    strokeWidth={3.5}
                    geodesic
                    zIndex={4}
                    altitudeMode={AltitudeMode.CLAMP_TO_GROUND}
                  />

                  {/* Animated glowing energy pulse streaming toward live package */}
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
                </>
              )}

              {routeNodes && (
                <>
                  <Marker3D
                    position={{
                      lat: routeNodes.origin.lat,
                      lng: routeNodes.origin.lng,
                      altitude: 0,
                    }}
                    altitudeMode={AltitudeMode.CLAMP_TO_GROUND}
                    title={`Origin Hub: ${originCity}`}
                  >
                    <Pin
                      background="#0284C7"
                      borderColor="#FFFFFF"
                      glyphColor="#FFFFFF"
                      scale={0.9}
                    />
                  </Marker3D>

                  {splitPath3D && (
                    <Marker3D
                      position={{
                        lat: splitPath3D.livePoint.lat,
                        lng: splitPath3D.livePoint.lng,
                        altitude: 0,
                      }}
                      altitudeMode={AltitudeMode.CLAMP_TO_GROUND}
                      zIndex={25}
                      title={`Live Package Location (${Math.round(liveProgress * 100)}%): ${currentHub || originCity}`}
                    >
                      <LivePackageSvgBeacon size={44} />
                    </Marker3D>
                  )}

                  <Marker3D
                    position={{
                      lat: routeNodes.dest.lat,
                      lng: routeNodes.dest.lng,
                      altitude: 0,
                    }}
                    altitudeMode={AltitudeMode.CLAMP_TO_GROUND}
                    title={`Destination Hub: ${destinationCity}`}
                  >
                    <Pin
                      background="#0F172A"
                      borderColor="#FFFFFF"
                      glyphColor="#FFFFFF"
                      scale={0.9}
                    />
                  </Marker3D>
                </>
              )}
            </Map3D>
          </div>
        ) : (
          <ThreeEarthFallback
            originCity={originCity}
            destinationCity={destinationCity}
            currentHub={currentHub}
            status={status}
            updatedAtIso={updatedAtIso}
          />
        )}
      </div>

      {/* Clean White Status Footer (zero overlap with Google Maps watermark) */}
      <div className="px-3 py-1.5 bg-white border-t border-sky-100 text-[11px] font-medium text-slate-600 text-center truncate shrink-0">
        {originCity && destinationCity
          ? `Live Corridor: ${originCity} → ${destinationCity}`
          : showGoogleMaps3D
            ? 'Google Maps Photorealistic 3D · Click Street 3D or scroll for building detail'
            : 'Drag to rotate · 23.4° Axial Tilt & Real-Time Day/Night Lights'}
      </div>
    </div>
  );
};
