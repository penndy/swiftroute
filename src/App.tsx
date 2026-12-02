import { useCallback, useEffect, useState } from 'react';
import { AdminPortal } from './components/AdminPortal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Footer } from './components/Footer';
import { Header, type AppRoute } from './components/Header';
import { LegalModal, LegalPageView, type LegalTopic } from './components/LegalPages';
import { LogiChatbot } from './components/LogiChatbot';
import { TrackingView } from './components/TrackingView';
import { formatTrackingId } from './utils/swiftroute';

function parseRouteFromLocation(): AppRoute {
  const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');
  const queryRoute = new URLSearchParams(window.location.search).get('route');
  if (queryRoute) {
    if (queryRoute === '/admin') return '/admin';
    if (queryRoute === '/privacy') return '/privacy';
    if (queryRoute === '/terms') return '/terms';
    if (queryRoute === '/about') return '/about';
  }
  const pathname = window.location.pathname
    .toLowerCase()
    .replace(basePath, '')
    .replace(/\/+$/, '') || '/';
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return '/admin';
  if (pathname === '/privacy') return '/privacy';
  if (pathname === '/terms') return '/terms';
  if (pathname === '/about') return '/about';
  return '/';
}

function parseTrackQueryParam(): string {
  const params = new URLSearchParams(window.location.search);
  return params.get('track') || '';
}

export function App() {
  const [route, setRoute] = useState<AppRoute>(() => parseRouteFromLocation());
  const [trackParam, setTrackParam] = useState<string>(() => parseTrackQueryParam());
  const [activeTrackingId, setActiveTrackingId] = useState<string | null>(null);
  const [legalModalTopic, setLegalModalTopic] = useState<LegalTopic | null>(null);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  useEffect(() => {
    const onQuotaExceeded = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseRouteFromLocation());
      setTrackParam(parseTrackQueryParam());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((nextRoute: AppRoute, hash?: string) => {
    const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');
    const appUrl = `${basePath}${nextRoute === '/' ? '/' : nextRoute}${hash ? `#${hash}` : ''}`;
    window.history.pushState({}, '', appUrl);
    setRoute(nextRoute);
    if (nextRoute !== '/') {
      setTrackParam('');
      setActiveTrackingId(null);
    }
    if (hash) {
      window.requestAnimationFrame(() => {
        const el = document.getElementById(hash);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth' });
        }
      });
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const handleInspectPublicTracking = useCallback((trackingId: string) => {
    const formatted = formatTrackingId(trackingId);
    const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');
    window.history.pushState({}, '', `${basePath}/?track=${encodeURIComponent(formatted)}`);
    setTrackParam(formatted);
    setRoute('/');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  return (
    <ErrorBoundary>
      <div className="min-h-screen flex flex-col bg-white text-slate-900">
        {mapsQuotaExceeded && (
          <div
            role="alert"
            className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm"
          >
            <span>
              Google Maps Platform quota reached. If you are the app owner, visit{' '}
              <a
                href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-amber-950 hover:text-amber-800"
              >
                maps developer site
              </a>{' '}
              for instructions to update your account.
            </span>
          </div>
        )}

        <Header currentRoute={route} onNavigate={navigate} />

        {route === '/' && (
          <TrackingView
            initialTrackingParam={trackParam}
            onActiveTrackingIdChange={setActiveTrackingId}
          />
        )}
        {route === '/admin' && (
          <AdminPortal onInspectPublicTracking={handleInspectPublicTracking} />
        )}
        {route === '/privacy' && (
          <LegalPageView topic="privacy" onNavigate={navigate} />
        )}
        {route === '/terms' && (
          <LegalPageView topic="terms" onNavigate={navigate} />
        )}
        {route === '/about' && (
          <LegalPageView topic="about" onNavigate={navigate} />
        )}

        <Footer
          onNavigate={navigate}
          onOpenLegalModal={(topic) => setLegalModalTopic(topic)}
        />

        <LegalModal
          topic={legalModalTopic}
          onClose={() => setLegalModalTopic(null)}
          onOpenFullPage={(nextRoute) => navigate(nextRoute)}
        />

        <LogiChatbot activeTrackingId={activeTrackingId || trackParam || null} />
      </div>
    </ErrorBoundary>
  );
}

export default App;
