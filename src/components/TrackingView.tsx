import React, { useEffect, useRef, useState } from 'react';
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  Bell,
  BellRing,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  List,
  Loader2,
  Lock,
  LogOut,
  Map as MapIcon,
  MapPin,
  Package,
  Radio,
  Search,
  ShieldCheck,
  Timer,
  Truck,
} from 'lucide-react';
import { OperationType, auth, db, handleFirestoreError } from '../lib/firebase';
import { apiUrl } from '../lib/api';
import { calculateDeliveryCountdown } from '../utils/globeMath';
import {
  buildNotificationSubscriptionId,
  formatAuthNotificationError,
  validateNotificationSubscriptionPayload,
} from '../utils/notifications';
import {
  DEMO_DISPLAY_TRACKING_ID,
  DEMO_TRACKING_ID,
  SHIPMENT_STATUSES,
  buildDemoShipment,
  formatDisplayDate,
  formatMilestoneTimestamp,
  formatTrackingId,
  getStatusProgressPercent,
  getStatusStepIndex,
  isValidTrackingId,
  normalizeTrackingId,
  sanitizePublicShipment,
  type PublicShipment,
  type ShipmentStatus,
} from '../utils/swiftroute';
import { GlobeCanvas } from './GlobeCanvas';
import { GoogleMapsProvider } from './GoogleMapsContext';
import { RouteHubMap } from './RouteHubMap';

const MARQUEE_ROW_ONE = [
  'Chicago Central Hub',
  'Seattle Northwest Hub',
  'Denver Sortation Center',
  'Austin Metro Terminal',
  'Boston Harbor Hub',
  'Atlanta Air Freight',
  'Dallas Crossroads Hub',
  'Newark Atlantic Hub',
];

const MARQUEE_ROW_TWO = [
  'SwiftRoute Priority Ground',
  'SwiftRoute Express Air',
  'SwiftRoute Commercial Freight',
  'Real-Time Hub Telemetry',
  'Zero-PII Public Tracking',
  'Automated Linehaul Sync',
];

function getStatusBadgeStyle(status: ShipmentStatus): string {
  switch (status) {
    case 'Delivered':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'Out for Delivery':
      return 'bg-sky-50 text-sky-800 border-sky-200';
    case 'In Transit at Hub':
      return 'bg-sky-50 text-sky-900 border-sky-200';
    case 'Picked Up':
      return 'bg-emerald-50/70 text-emerald-900 border-emerald-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

function StatusIcon({ status }: { status: ShipmentStatus }) {
  switch (status) {
    case 'Delivered':
      return <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />;
    case 'Out for Delivery':
      return <Truck className="w-4 h-4 text-sky-700 shrink-0" />;
    case 'In Transit at Hub':
      return <MapPin className="w-4 h-4 text-sky-700 shrink-0" />;
    case 'Picked Up':
      return <Package className="w-4 h-4 text-emerald-700 shrink-0" />;
    default:
      return <Clock className="w-4 h-4 text-slate-600 shrink-0" />;
  }
}

interface TrackingViewProps {
  initialTrackingParam?: string;
  onActiveTrackingIdChange?: (trackingId: string | null) => void;
}

export const TrackingView: React.FC<TrackingViewProps> = ({
  initialTrackingParam,
  onActiveTrackingIdChange,
}) => {
  const [inputValue, setInputValue] = useState(
    initialTrackingParam ? formatTrackingId(initialTrackingParam) : '',
  );
  const [activeTrackingId, setActiveTrackingId] = useState<string | null>(() => {
    if (initialTrackingParam && isValidTrackingId(initialTrackingParam)) {
      return normalizeTrackingId(initialTrackingParam);
    }
    return null;
  });
  const [validationError, setValidationError] = useState<string | null>(null);
  const [shipment, setShipment] = useState<PublicShipment | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [notFoundId, setNotFoundId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState(false);
  const [workspaceView, setWorkspaceView] = useState<'list' | 'map'>('list');
  const [highlightDestinationPin, setHighlightDestinationPin] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [fatalError, setFatalError] = useState<Error | null>(null);
  const resultsRef = useRef<HTMLElement | null>(null);

  // Firebase Auth & Email Notification Subscription State
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [notificationEnabled, setNotificationEnabled] = useState(false);
  const [notificationLoading, setNotificationLoading] = useState(false);
  const [notificationSaving, setNotificationSaving] = useState(false);
  const [notificationFeedback, setNotificationFeedback] = useState<{
    type: 'success' | 'info' | 'error';
    message: string;
  } | null>(null);

  if (fatalError) {
    throw fatalError;
  }

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setAuthUser(nextUser);
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    setNotificationFeedback(null);
  }, [activeTrackingId]);

  useEffect(() => {
    if (
      !authReady ||
      !authUser ||
      !authUser.emailVerified ||
      !activeTrackingId ||
      !isValidTrackingId(activeTrackingId)
    ) {
      setNotificationEnabled(false);
      setNotificationLoading(false);
      return;
    }

    let subId = '';
    try {
      subId = buildNotificationSubscriptionId(activeTrackingId, authUser.uid);
    } catch {
      setNotificationEnabled(false);
      setNotificationLoading(false);
      return;
    }

    setNotificationLoading(true);
    const subPath = `notificationSubscriptions/${subId}`;
    const subRef = doc(db, 'notificationSubscriptions', subId);
    let cancelled = false;

    const unsubscribe = onSnapshot(
      subRef,
      (snap) => {
        if (cancelled) return;
        setNotificationLoading(false);
        setNotificationEnabled(snap.exists() && snap.data()?.enabled === true);
      },
      (error) => {
        if (cancelled) return;
        setNotificationLoading(false);
        try {
          handleFirestoreError(error, OperationType.GET, subPath);
        } catch (wrapped) {
          setFatalError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
        }
      },
    );

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [authReady, authUser, activeTrackingId]);

  const hasActiveShipment = Boolean(shipment);
  const shipmentStatus = shipment?.status;

  // Real-time 1-second tick for Delivery Countdown timer when a parcel is active
  useEffect(() => {
    if (!hasActiveShipment || shipmentStatus === 'Delivered') return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveShipment, shipmentStatus]);

  useEffect(() => {
    onActiveTrackingIdChange?.(activeTrackingId);
  }, [activeTrackingId, onActiveTrackingIdChange]);

  useEffect(() => {
    if (initialTrackingParam && isValidTrackingId(initialTrackingParam)) {
      const canonical = normalizeTrackingId(initialTrackingParam);
      setInputValue(formatTrackingId(canonical));
      setActiveTrackingId(canonical);
      setValidationError(null);
    }
  }, [initialTrackingParam]);

  useEffect(() => {
    if (!activeTrackingId) {
      setShipment(null);
      setNotFoundId(null);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setNotFoundId(null);
    setHighlightDestinationPin(false);
    const path = `shipments/${activeTrackingId}`;
    const docRef = doc(db, 'shipments', activeTrackingId);

    let cancelled = false;
    let activeController: AbortController | null = null;

    const unsubscribe = onSnapshot(
      docRef,
      (snapshot) => {
        if (cancelled) return;
        activeController?.abort();
        activeController = null;
        if (snapshot.exists()) {
          setIsLoading(false);
          const clean = sanitizePublicShipment(
            snapshot.data() as Record<string, unknown>,
            snapshot.id,
          );
          setShipment(clean);
          setNotFoundId(null);
          return;
        }

        const controller = new AbortController();
        activeController = controller;
        fetch(apiUrl(`/api/shipments/${encodeURIComponent(activeTrackingId)}`), {
          signal: controller.signal,
        })
          .then(async (res) => {
            if (cancelled || controller.signal.aborted) return;
            if (res.ok) {
              const json = (await res.json()) as { shipment?: Record<string, unknown> };
              if (json.shipment) {
                setShipment(sanitizePublicShipment(json.shipment, activeTrackingId));
                setNotFoundId(null);
                setIsLoading(false);
                return;
              }
            }
            if (activeTrackingId === DEMO_TRACKING_ID) {
              setShipment(buildDemoShipment());
              setNotFoundId(null);
            } else {
              setShipment(null);
              setNotFoundId(activeTrackingId);
            }
            setIsLoading(false);
          })
          .catch(() => {
            if (cancelled || controller.signal.aborted) return;
            if (activeTrackingId === DEMO_TRACKING_ID) {
              setShipment(buildDemoShipment());
              setNotFoundId(null);
            } else {
              setShipment(null);
              setNotFoundId(activeTrackingId);
            }
            setIsLoading(false);
          });
      },
      (error) => {
        if (cancelled) return;
        setIsLoading(false);
        try {
          handleFirestoreError(error, OperationType.GET, path);
        } catch (wrapped) {
          setFatalError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
        }
      },
    );

    return () => {
      cancelled = true;
      activeController?.abort();
      unsubscribe();
    };
  }, [activeTrackingId]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inputValue.trim();
    if (!trimmed) {
      setValidationError('Enter a 12-character SwiftRoute tracking ID (e.g., SR-8X92K4M1P0).');
      return;
    }
    const normalized = normalizeTrackingId(trimmed);
    if (!isValidTrackingId(normalized)) {
      setValidationError(
        'Tracking IDs must be exactly 12 alphanumeric characters (e.g., SR-8X92K4M1P0).',
      );
      return;
    }
    setValidationError(null);
    setInputValue(formatTrackingId(normalized));
    setActiveTrackingId(normalized);
    window.requestAnimationFrame(() => {
      resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleLoadDemo = () => {
    setValidationError(null);
    setInputValue(DEMO_DISPLAY_TRACKING_ID);
    setActiveTrackingId(DEMO_TRACKING_ID);
    window.requestAnimationFrame(() => {
      resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleViewDestinationOnMap = () => {
    setWorkspaceView('map');
    setHighlightDestinationPin(true);
  };

  const handleCopyId = async () => {
    if (!shipment) return;
    try {
      await navigator.clipboard.writeText(shipment.displayTrackingId);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1800);
    } catch {
      // Clipboard blocked; ignore quietly
    }
  };

  const handleToggleEmailNotifications = async () => {
    if (!shipment || notificationSaving) return;

    setNotificationSaving(true);
    setNotificationFeedback(null);

    try {
      let currentUser = authUser;
      if (!currentUser) {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        const credential = await signInWithPopup(auth, provider);
        currentUser = credential.user;
        await currentUser.getIdToken();
      }

      const verifiedEmail = currentUser.email?.trim() || '';
      if (!verifiedEmail || !currentUser.emailVerified) {
        setNotificationFeedback({
          type: 'error',
          message: 'Please sign in with a verified Google account to receive Email Notifications.',
        });
        return;
      }

      const subscriptionId = buildNotificationSubscriptionId(
        shipment.trackingId,
        currentUser.uid,
      );
      const subPath = `notificationSubscriptions/${subscriptionId}`;
      const subRef = doc(db, 'notificationSubscriptions', subscriptionId);

      let existingSnap;
      try {
        existingSnap = await getDoc(subRef);
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, subPath);
      }

      if (!existingSnap.exists()) {
        const validationErrorMsg = validateNotificationSubscriptionPayload({
          subscriptionId,
          trackingId: shipment.trackingId,
          displayTrackingId: shipment.displayTrackingId,
          uid: currentUser.uid,
          email: verifiedEmail,
          enabled: true,
        });
        if (validationErrorMsg) {
          setNotificationFeedback({ type: 'error', message: validationErrorMsg });
          return;
        }

        try {
          await setDoc(subRef, {
            subscriptionId,
            trackingId: shipment.trackingId,
            displayTrackingId: shipment.displayTrackingId,
            uid: currentUser.uid,
            email: verifiedEmail,
            enabled: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.CREATE, subPath);
        }

        setNotificationEnabled(true);
        setNotificationFeedback({
          type: 'success',
          message: `Push updates enabled for ${verifiedEmail}.`,
        });
      } else {
        const nextEnabled = !(existingSnap.data()?.enabled === true);
        const validationErrorMsg = validateNotificationSubscriptionPayload({
          subscriptionId,
          trackingId: shipment.trackingId,
          displayTrackingId: shipment.displayTrackingId,
          uid: currentUser.uid,
          email: verifiedEmail,
          enabled: nextEnabled,
        });
        if (validationErrorMsg) {
          setNotificationFeedback({ type: 'error', message: validationErrorMsg });
          return;
        }

        try {
          await updateDoc(subRef, {
            enabled: nextEnabled,
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, subPath);
        }

        setNotificationEnabled(nextEnabled);
        setNotificationFeedback({
          type: nextEnabled ? 'success' : 'info',
          message: nextEnabled
            ? `Push updates re-enabled for ${verifiedEmail}.`
            : `Email notifications paused for ${shipment.displayTrackingId}.`,
        });
      }
    } catch (error) {
      setNotificationFeedback({
        type: 'error',
        message: formatAuthNotificationError(error),
      });
    } finally {
      setNotificationSaving(false);
    }
  };

  const handleNotificationSignOut = async () => {
    if (notificationSaving) return;
    try {
      await signOut(auth);
      setNotificationEnabled(false);
      setNotificationFeedback({
        type: 'info',
        message: 'Signed out of push email notifications.',
      });
    } catch (error) {
      setNotificationFeedback({
        type: 'error',
        message: formatAuthNotificationError(error),
      });
    }
  };

  const currentStepIdx = shipment ? getStatusStepIndex(shipment.status) : 0;
  const progressPercent = shipment ? getStatusProgressPercent(shipment.status) : 0;
  const countdown = shipment
    ? calculateDeliveryCountdown(
        shipment.estimatedDeliveryDate,
        shipment.status,
        nowMs,
      )
    : null;

  return (
    <GoogleMapsProvider>
    <main className="flex-1 bg-white">
      {/* ParcelTracking-Inspired Hero with White, Green & Light Blue Palette + Rotating 3D Earth */}
      <section className="relative isolate overflow-hidden bg-white border-b border-sky-100">
        {/* Subtle Light-Blue & Emerald Atmospheric Backdrop fading smoothly to White */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-10"
          style={{
            background:
              'radial-gradient(ellipse 80% 60% at 50% 0%, rgba(224, 242, 254, 0.72) 0%, rgba(236, 253, 245, 0.45) 45%, rgba(255, 255, 255, 1) 100%)',
          }}
        />

        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 pb-10 lg:py-12">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
            {/* Left Column: Editorial Headline + Universal Pill Search Bar */}
            <div className="lg:col-span-7 text-center lg:text-left">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-emerald-700">
                SwiftRoute Commercial Parcel Network
              </p>
              <h1
                className="mt-3 font-display font-bold tracking-tight text-slate-900 leading-[1.06]"
                style={{ fontSize: 'clamp(2.25rem, 4vw, 3.6rem)', textWrap: 'balance' }}
              >
                Track any parcel, across every SwiftRoute hub.
              </h1>
              <p className="mt-4 text-base sm:text-lg text-slate-600 leading-relaxed max-w-xl mx-auto lg:mx-0">
                One unified milestone view for every shipment. Enter your 12-character
                tracking ID to stream real-time hub scans, delivery countdown, and
                privacy-protected city routing.
              </p>

              {/* Pill-Shaped Search Form (ParcelTracking Style) */}
              <form
                onSubmit={handleSubmit}
                className="mt-7 max-w-2xl mx-auto lg:mx-0"
                role="search"
                noValidate
              >
                <label htmlFor="tracking-search-input" className="sr-only">
                  12-Character SwiftRoute Tracking ID
                </label>
                <div className="flex flex-col sm:flex-row sm:h-16 items-stretch rounded-2xl sm:rounded-full bg-white p-1.5 sm:p-2 shadow-md ring-1 ring-sky-200/90 transition-shadow focus-within:ring-2 focus-within:ring-emerald-600 gap-2 sm:gap-1.5">
                  <div className="relative flex-1 flex items-center">
                    <Search className="w-4 h-4 text-sky-600 ml-3.5 shrink-0 pointer-events-none" />
                    <input
                      id="tracking-search-input"
                      type="text"
                      value={inputValue}
                      onChange={(e) => {
                        setInputValue(e.target.value.toUpperCase());
                        if (validationError) setValidationError(null);
                      }}
                      placeholder="Tracking ID (e.g., SR-8X92K4M1P0)"
                      maxLength={18}
                      autoComplete="off"
                      spellCheck={false}
                      className="w-full min-w-0 bg-transparent px-3 py-2.5 text-sm sm:text-base font-mono tabular-nums uppercase text-slate-900 outline-none placeholder:normal-case placeholder:font-sans placeholder:text-sm placeholder:text-slate-400"
                    />
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={handleLoadDemo}
                      className="px-4 py-2.5 sm:py-0 sm:h-full rounded-xl sm:rounded-full text-xs sm:text-sm font-semibold text-sky-800 bg-sky-50 border border-sky-200 hover:bg-sky-100 transition-colors whitespace-nowrap shrink-0"
                    >
                      Try Demo ID
                    </button>
                    <button
                      type="submit"
                      className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-6 py-2.5 sm:py-0 sm:h-full rounded-xl sm:rounded-full text-sm sm:text-base font-semibold text-white bg-[#00553F] hover:bg-[#00382E] transition-colors whitespace-nowrap shrink-0"
                    >
                      <span>Track</span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {validationError && (
                  <p role="alert" className="mt-2.5 text-xs font-medium text-red-700 px-3">
                    {validationError}
                  </p>
                )}

                <div className="mt-3 flex flex-wrap items-center justify-center lg:justify-start gap-x-3 gap-y-1 text-xs font-medium text-slate-500 px-2">
                  <span>12-character alphanumeric ID (SR-8X92K4M1P0)</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-emerald-700">
                    Live Cloud Sync · Names &amp; street addresses hidden
                  </span>
                </div>
              </form>
            </div>

            {/* Right Column: Interactive Rotating Realistic 3D Earth */}
            <div className="lg:col-span-5">
              <GlobeCanvas
                originCity={shipment?.originCity}
                destinationCity={shipment?.destinationCity}
                currentHub={shipment?.currentHub}
                status={shipment?.status}
                updatedAtIso={shipment?.updatedAtIso}
              />
            </div>
          </div>
        </div>
      </section>

      {/* Dual-Track SwiftRoute Hub & Capability Marquee (ParcelTracking Style, Zero 3P Couriers) */}
      <section className="bg-white border-b border-slate-100 py-6">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-3">
          <div className="marquee-group relative overflow-hidden marquee-mask">
            <div className="flex w-max items-center gap-10 animate-marquee">
              {[...MARQUEE_ROW_ONE, ...MARQUEE_ROW_ONE].map((hub, idx) => (
                <span
                  key={`${hub}-${idx}`}
                  className="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 whitespace-nowrap"
                >
                  <MapPin className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                  <span>{hub}</span>
                </span>
              ))}
            </div>
          </div>

          <div className="marquee-group relative overflow-hidden marquee-mask">
            <div className="flex w-max items-center gap-10 animate-marquee-reverse">
              {[...MARQUEE_ROW_TWO, ...MARQUEE_ROW_TWO].map((item, idx) => (
                <span
                  key={`${item}-${idx}`}
                  className="inline-flex items-center gap-2 text-xs font-medium text-emerald-800 whitespace-nowrap"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span>{item}</span>
                </span>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Live Real-Time ShipmentWorkspace */}
      {activeTrackingId && (
        <section
          ref={resultsRef}
          aria-live="polite"
          data-testid="public-tracking-results"
          className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 scroll-mt-24"
        >
          {isLoading && !shipment && (
            <div className="border border-sky-200 rounded-2xl p-8 bg-white">
              <div className="animate-pulse space-y-4">
                <div className="h-5 w-48 bg-sky-100 rounded" />
                <div className="h-8 w-72 bg-slate-100 rounded" />
                <div className="grid grid-cols-1 md:grid-cols-4 gap-4 pt-4">
                  <div className="h-20 bg-slate-50 rounded-xl" />
                  <div className="h-20 bg-slate-50 rounded-xl" />
                  <div className="h-20 bg-slate-50 rounded-xl" />
                  <div className="h-20 bg-slate-50 rounded-xl" />
                </div>
              </div>
            </div>
          )}

          {!isLoading && notFoundId && (
            <div
              data-testid="shipment-not-found"
              className="border border-sky-200 rounded-2xl p-8 bg-white max-w-3xl mx-auto text-center shadow-xs"
            >
              <div className="w-12 h-12 rounded-xl bg-sky-50 border border-sky-200 flex items-center justify-center mx-auto">
                <Package className="w-6 h-6 text-sky-700" />
              </div>
              <h2 className="mt-4 font-display text-xl font-bold text-slate-900">
                Package Cannot Be Found
              </h2>
              <p className="mt-2 text-sm text-slate-600 max-w-md mx-auto">
                Package cannot be found for tracking ID{' '}
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {formatTrackingId(notFoundId)}
                </span>
                . Double-check your 12-character SwiftRoute tracking ID or try the live
                demo parcel.
              </p>
              <div className="mt-6 flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={handleLoadDemo}
                  className="px-5 py-2.5 text-sm font-semibold text-white bg-[#00553F] rounded-full hover:bg-[#00382E] transition-colors"
                >
                  Load Demo Parcel ({DEMO_DISPLAY_TRACKING_ID})
                </button>
              </div>
            </div>
          )}

          {shipment && (
            <div className="space-y-6">
              {/* Main Summary Card: Progress Bar + Delivery Countdown + View on Map */}
              <div className="bg-white border border-sky-200/90 rounded-2xl p-6 sm:p-8 shadow-xs">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-6 border-b border-slate-100">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-medium text-sky-800">
                        {shipment.serviceTier}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                        <Radio className="w-3.5 h-3.5 shrink-0" />
                        {shipment.source === 'firestore'
                          ? 'Real-Time Cloud Sync Active'
                          : 'Demo Parcel Preview (Live Listener Armed)'}
                      </span>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-2.5">
                      <h2 className="font-mono text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 tabular-nums">
                        {shipment.displayTrackingId}
                      </h2>
                      <button
                        type="button"
                        onClick={handleCopyId}
                        aria-label="Copy tracking ID"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 bg-slate-50 border border-slate-200 rounded-lg hover:bg-sky-50 hover:border-sky-200 transition-colors cursor-pointer"
                      >
                        {copiedId ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-700" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={notificationEnabled}
                        aria-label="Email Notifications"
                        data-testid="email-notifications-toggle"
                        disabled={notificationSaving || notificationLoading}
                        onClick={() => void handleToggleEmailNotifications()}
                        className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors cursor-pointer whitespace-nowrap disabled:opacity-60 ${
                          notificationEnabled
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-900 hover:bg-emerald-100'
                            : 'bg-white border-sky-200 text-slate-700 hover:bg-sky-50 hover:border-sky-300'
                        }`}
                      >
                        {notificationSaving || notificationLoading ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00553F]" />
                        ) : notificationEnabled ? (
                          <BellRing className="w-3.5 h-3.5 text-[#00553F]" />
                        ) : (
                          <Bell className="w-3.5 h-3.5 text-sky-700" />
                        )}
                        <span>Email Notifications</span>
                        <span
                          className={`inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono uppercase rounded ${
                            notificationEnabled
                              ? 'bg-[#00553F] text-white'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {notificationEnabled ? 'On' : 'Off'}
                        </span>
                      </button>
                    </div>

                    {(authUser?.email || notificationFeedback) && (
                      <div
                        data-testid="email-notifications-status"
                        className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"
                      >
                        {notificationFeedback && (
                          <span
                            role={notificationFeedback.type === 'error' ? 'alert' : 'status'}
                            className={
                              notificationFeedback.type === 'error'
                                ? 'text-rose-700 font-medium'
                                : notificationFeedback.type === 'success'
                                  ? 'text-emerald-800 font-medium'
                                  : 'text-slate-600'
                            }
                          >
                            {notificationFeedback.message}
                          </span>
                        )}
                        {!notificationFeedback && authUser?.email && (
                          <span className="text-slate-600">
                            {notificationEnabled
                              ? `Push updates active for ${authUser.email}`
                              : `Signed in as ${authUser.email} · Push updates off`}
                          </span>
                        )}
                        {authUser && (
                          <button
                            type="button"
                            onClick={() => void handleNotificationSignOut()}
                            className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800 underline cursor-pointer"
                          >
                            <LogOut className="w-3 h-3" />
                            <span>Sign out</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 self-start lg:self-center">
                    {countdown && (
                      <div
                        data-testid="delivery-countdown"
                        className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-sky-50 border border-sky-200 text-xs font-semibold text-sky-900 font-mono tabular-nums"
                      >
                        <Timer className="w-4 h-4 text-sky-700 shrink-0" />
                        <span>{countdown.label}</span>
                      </div>
                    )}

                    <div
                      className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border text-sm font-semibold ${getStatusBadgeStyle(
                        shipment.status,
                      )}`}
                    >
                      <StatusIcon status={shipment.status} />
                      <span>{shipment.status}</span>
                    </div>
                  </div>
                </div>

                {/* Non-Sensitive Hub & ETA Grid with "View on Map" Pin Button */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 py-6 border-b border-slate-100">
                  <div>
                    <p className="text-xs font-medium text-slate-500">Origin City</p>
                    <p className="mt-1 text-base font-semibold text-slate-900">
                      {shipment.originCity}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-slate-500">Destination City</p>
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <p className="text-base font-semibold text-slate-900">
                        {shipment.destinationCity}
                      </p>
                      <button
                        type="button"
                        onClick={handleViewDestinationOnMap}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 transition-colors whitespace-nowrap"
                      >
                        <MapPin className="w-3 h-3" />
                        View on Map
                      </button>
                    </div>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-slate-500">Current Hub Checkpoint</p>
                    <p className="mt-1 text-base font-semibold text-slate-900">
                      {shipment.currentHub}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-slate-500">
                      Estimated Delivery Date
                    </p>
                    <p className="mt-1 text-base font-semibold text-slate-900 tabular-nums">
                      {formatDisplayDate(shipment.estimatedDeliveryDate)}
                    </p>
                  </div>
                </div>

                {/* Visual Shipment Status Progress Bar */}
                <div className="pt-6">
                  <div className="flex items-center justify-between text-xs font-medium text-slate-600 mb-2.5">
                    <span>Shipment Progress</span>
                    <span className="font-mono tabular-nums text-emerald-800 font-semibold">
                      {progressPercent}%
                    </span>
                  </div>

                  <div className="w-full h-3 bg-sky-100/80 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-sky-500 to-emerald-600 rounded-full transition-all duration-300"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>

                  <div className="mt-4 grid grid-cols-2 sm:grid-cols-5 gap-3">
                    {SHIPMENT_STATUSES.map((stage, index) => {
                      const reached = index <= currentStepIdx;
                      const current = index === currentStepIdx;
                      return (
                        <div
                          key={stage}
                          className={`flex items-center gap-2 text-xs ${
                            current
                              ? 'text-slate-900 font-semibold'
                              : reached
                                ? 'text-emerald-800 font-medium'
                                : 'text-slate-400'
                          }`}
                        >
                          <span
                            className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-mono tabular-nums shrink-0 border ${
                              current
                                ? 'bg-[#00553F] text-white border-[#00553F]'
                                : reached
                                  ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                  : 'bg-slate-50 text-slate-400 border-slate-200'
                            }`}
                          >
                            {index + 1}
                          </span>
                          <span className="truncate">{stage}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* List View vs. Live Interactive Map View + Privacy Shield */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <div className="lg:col-span-8 bg-white border border-slate-200 rounded-2xl p-6 sm:p-8">
                  <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-slate-100">
                    <div>
                      <h3 className="font-display text-lg font-bold text-slate-900">
                        {workspaceView === 'list'
                          ? 'Hub Milestone Timeline'
                          : 'Regional Hub Route Map'}
                      </h3>
                      <p className="text-xs font-mono tabular-nums text-slate-500 mt-0.5">
                        {shipment.milestones.length}{' '}
                        {shipment.milestones.length === 1 ? 'checkpoint' : 'checkpoints'}
                      </p>
                    </div>

                    {/* Segmented Toggle: List View vs. Map View */}
                    <div
                      role="tablist"
                      aria-label="Tracking workspace view"
                      className="inline-flex items-center gap-1 p-1 bg-sky-50 border border-sky-200/80 rounded-lg"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={workspaceView === 'list'}
                        onClick={() => setWorkspaceView('list')}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                          workspaceView === 'list'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <List className="w-3.5 h-3.5" />
                        List View
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={workspaceView === 'map'}
                        onClick={() => setWorkspaceView('map')}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                          workspaceView === 'map'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <MapIcon className="w-3.5 h-3.5" />
                        Map View
                      </button>
                    </div>
                  </div>

                  {workspaceView === 'list' ? (
                    <ol className="mt-6 space-y-6">
                      {shipment.milestones.map((entry, idx) => {
                        const isLatest = idx === 0;
                        return (
                          <li key={entry.id} className="relative pl-8">
                            {idx < shipment.milestones.length - 1 && (
                              <span
                                aria-hidden="true"
                                className="absolute left-[11px] top-6 bottom-[-24px] w-px bg-sky-200"
                              />
                            )}
                            <span
                              aria-hidden="true"
                              className={`absolute left-0 top-1 w-6 h-6 rounded-full flex items-center justify-center border ${
                                isLatest
                                  ? 'bg-emerald-600 border-emerald-600 text-white'
                                  : 'bg-white border-sky-300 text-sky-600'
                              }`}
                            >
                              <span className="w-2 h-2 rounded-full bg-current" />
                            </span>

                            <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1">
                              <p className="text-sm font-semibold text-slate-900">
                                {entry.status}{' '}
                                <span className="text-slate-400 font-normal">·</span>{' '}
                                <span className="text-sky-800 font-medium">
                                  {entry.hubCity}
                                </span>
                              </p>
                              <time
                                dateTime={entry.timestampIso}
                                className="text-xs font-mono tabular-nums text-slate-500 shrink-0"
                              >
                                {formatMilestoneTimestamp(entry.timestampIso)}
                              </time>
                            </div>
                            <p className="mt-1 text-sm text-slate-600 leading-relaxed">
                              {entry.note}
                            </p>
                          </li>
                        );
                      })}
                    </ol>
                  ) : (
                    <div className="mt-6">
                      <RouteHubMap
                        shipment={shipment}
                        highlightDestinationPin={highlightDestinationPin}
                      />
                    </div>
                  )}
                </div>

                {/* Privacy Protection Notice */}
                <aside className="lg:col-span-4 bg-sky-50/50 border border-sky-200 rounded-2xl p-6 space-y-4">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-lg bg-white border border-sky-200 flex items-center justify-center shrink-0">
                      <Lock className="w-4 h-4 text-emerald-700" />
                    </div>
                    <div>
                      <h3 className="font-display text-sm font-bold text-slate-900">
                        Public Privacy Shield
                      </h3>
                      <p className="text-xs text-slate-500">Zero-PII Milestone View</p>
                    </div>
                  </div>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    To protect recipient security, SwiftRoute public tracking displays
                    city and regional hub checkpoints only. Customer full names, street
                    addresses, phone numbers, and exact street-level GPS pins are
                    strictly hidden from public views.
                  </p>
                  <div className="pt-3 border-t border-sky-200/80 space-y-2 text-xs text-slate-600">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                      <span>Recipient PII isolated in dispatch-only storage</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Radio className="w-4 h-4 text-sky-700 shrink-0" />
                      <span>Updates push automatically without page refresh</span>
                    </div>
                  </div>
                </aside>
              </div>
            </div>
          )}
        </section>
      )}

      {/* How SwiftRoute Logistics Works */}
      <section
        id="how-it-works"
        className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-16"
      >
        <div className="max-w-2xl">
          <p className="text-xs font-semibold text-emerald-700">
            How SwiftRoute Logistics Works
          </p>
          <h2 className="mt-2 font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Transparent hub progression built for commercial parcels.
          </h2>
          <p className="mt-3 text-sm sm:text-base text-slate-600 leading-relaxed">
            Every shipment follows a verifiable five-stage milestone chain managed solely
            by SwiftRoute Logistics sortation facilities.
          </p>
        </div>

        <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="bg-white border border-sky-200/80 rounded-2xl p-6 space-y-2.5">
            <p className="font-mono text-xs font-semibold text-sky-700">01.</p>
            <h3 className="font-display text-base font-bold text-slate-900">
              Cryptographic 12-Character IDs
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Every manifest receives a cryptographically random 12-character alphanumeric
              tracking identifier so unauthorized parties cannot guess or enumerate active
              parcels sequentially.
            </p>
          </div>

          <div className="bg-white border border-emerald-200/80 rounded-2xl p-6 space-y-2.5">
            <p className="font-mono text-xs font-semibold text-emerald-700">02.</p>
            <h3 className="font-display text-base font-bold text-slate-900">
              Instant Hub Synchronization
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              When dispatch teams log an arrival scan, hub transfer, or delivery update,
              Cloud Firestore listeners update your active tracking page immediately.
            </p>
          </div>

          <div className="bg-white border border-sky-200/80 rounded-2xl p-6 space-y-2.5">
            <p className="font-mono text-xs font-semibold text-sky-700">03.</p>
            <h3 className="font-display text-base font-bold text-slate-900">
              Strict Recipient Isolation
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Customer names, street-level delivery addresses, and contact numbers remain
              accessible exclusively inside the authenticated SwiftRoute dispatch portal.
            </p>
          </div>
        </div>
      </section>
    </main>
    </GoogleMapsProvider>
  );
};
