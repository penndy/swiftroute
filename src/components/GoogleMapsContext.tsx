import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';

declare const __MAPS_API_KEY__: string;

const LIBRARIES: string[] = ['maps', 'maps3d', 'marker', 'routes'];

export interface CachedRouteSummary {
  path: google.maps.LatLngLiteral[];
  distanceMeters: number;
  durationMillis: number;
  viewport: google.maps.LatLngBounds | null;
}

interface GoogleMapsStateValue {
  hasApiKey: boolean;
  mapsAvailable: boolean;
  reportMapsError: (reason?: string) => void;
  getCachedRoute: (key: string) => CachedRouteSummary | undefined;
  setCachedRoute: (key: string, summary: CachedRouteSummary) => void;
}

const GoogleMapsStateContext = createContext<GoogleMapsStateValue>({
  hasApiKey: false,
  mapsAvailable: false,
  reportMapsError: () => {},
  getCachedRoute: () => undefined,
  setCachedRoute: () => {},
});

export function useGoogleMapsState(): GoogleMapsStateValue {
  return useContext(GoogleMapsStateContext);
}

export const GoogleMapsProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const apiKey = typeof __MAPS_API_KEY__ === 'string' ? __MAPS_API_KEY__.trim() : '';
  const hasApiKey = apiKey.length > 0;
  const [mapsFailed, setMapsFailed] = useState(false);
  const routeCacheRef = useRef<Map<string, CachedRouteSummary>>(new Map());

  useEffect(() => {
    const onQuotaExceeded = () => setMapsFailed(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  const reportMapsError = useCallback((reason?: string) => {
    if (
      reason &&
      (reason.includes('OverQuota') ||
        reason.includes('RESOURCE_EXHAUSTED') ||
        reason.includes('Quota'))
    ) {
      window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    }
    setMapsFailed(true);
  }, []);

  const getCachedRoute = useCallback((key: string) => {
    return routeCacheRef.current.get(key);
  }, []);

  const setCachedRoute = useCallback((key: string, summary: CachedRouteSummary) => {
    routeCacheRef.current.set(key, summary);
  }, []);

  const handleProviderError = useCallback(() => {
    setMapsFailed(true);
  }, []);

  const contextValue = useMemo<GoogleMapsStateValue>(
    () => ({
      hasApiKey,
      mapsAvailable: hasApiKey && !mapsFailed,
      reportMapsError,
      getCachedRoute,
      setCachedRoute,
    }),
    [hasApiKey, mapsFailed, reportMapsError, getCachedRoute, setCachedRoute],
  );

  if (!hasApiKey) {
    return (
      <GoogleMapsStateContext.Provider value={contextValue}>
        {children}
      </GoogleMapsStateContext.Provider>
    );
  }

  return (
    <GoogleMapsStateContext.Provider value={contextValue}>
      <APIProvider
        apiKey={apiKey}
        libraries={LIBRARIES}
        language="en"
        region="US"
        onError={handleProviderError}
      >
        {children}
      </APIProvider>
    </GoogleMapsStateContext.Provider>
  );
};
