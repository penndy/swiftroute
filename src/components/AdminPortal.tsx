import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Lock,
  LogOut,
  MapPin,
  PackagePlus,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
  Users,
} from 'lucide-react';
import { OperationType, auth, db, handleFirestoreError } from '../lib/firebase';
import { BackendSyncClient, createIdempotencyKey, type SyncResult } from '../utils/backendSync';
import {
  BLUEPRINT_CONSTRAINTS,
  DEMO_DISPLAY_TRACKING_ID,
  DEMO_TRACKING_ID,
  SERVICE_TIERS,
  SHIPMENT_STATUSES,
  buildDemoShipment,
  formatDisplayDate,
  formatIsoDateOffset,
  formatMilestoneTimestamp,
  formatTrackingId,
  generateCryptoTrackingId,
  generateMilestoneId,
  normalizeTrackingId,
  sanitizePublicShipment,
  validateCreateShipmentInput,
  validatePrivateDetailsInput,
  type AdminUserRecord,
  type PrivateRecipientDetails,
  type PublicShipment,
  type ServiceTier,
  type ShipmentStatus,
} from '../utils/swiftroute';

const BOOTSTRAPPED_ADMIN_EMAIL = 'ziggypigy622@gmail.com';

interface AdminPortalProps {
  onInspectPublicTracking: (trackingId: string) => void;
}

export const AdminPortal: React.FC<AdminPortalProps> = ({
  onInspectPublicTracking,
}) => {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isAuthorizedAdmin, setIsAuthorizedAdmin] = useState(false);
  const [isBootstrappedAdmin, setIsBootstrappedAdmin] = useState(false);
  const [checkingRole, setCheckingRole] = useState(false);
  const [verificationRefreshTick, setVerificationRefreshTick] = useState(0);
  const [fatalError, setFatalError] = useState<Error | null>(null);

  // Auth Form State
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authInfo, setAuthInfo] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  // Shipments & Selection State
  const [shipments, setShipments] = useState<PublicShipment[]>([]);
  const [shipmentsLoading, setShipmentsLoading] = useState(false);
  const [searchFilter, setSearchFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [privateDetails, setPrivateDetails] = useState<PrivateRecipientDetails | null>(null);
  const [privateLoading, setPrivateLoading] = useState(false);

  // Create Shipment Modal State
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newTrackingId, setNewTrackingId] = useState(() => generateCryptoTrackingId());
  const [newOriginCity, setNewOriginCity] = useState('');
  const [newDestCity, setNewDestCity] = useState('');
  const [newCurrentHub, setNewCurrentHub] = useState('');
  const [newStatus, setNewStatus] = useState<ShipmentStatus>('Order Created');
  const [newTier, setNewTier] = useState<ServiceTier>('SwiftRoute Priority Ground');
  const [newEtaDate, setNewEtaDate] = useState(() => formatIsoDateOffset(3));
  const [newInitialNote, setNewInitialNote] = useState(
    'Electronic shipping manifest created by SwiftRoute Dispatch.',
  );
  const [newRecipientName, setNewRecipientName] = useState('');
  const [newRecipientPhone, setNewRecipientPhone] = useState('');
  const [newRecipientEmail, setNewRecipientEmail] = useState('');
  const [newStreetAddress, setNewStreetAddress] = useState('');
  const [newInternalNotes, setNewInternalNotes] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSaving, setCreateSaving] = useState(false);

  // Milestone Update State
  const [editStatus, setEditStatus] = useState<ShipmentStatus>('In Transit at Hub');
  const [editHub, setEditHub] = useState('');
  const [editEtaDate, setEditEtaDate] = useState('');
  const [editMilestoneNote, setEditMilestoneNote] = useState('');
  const [updateFeedback, setUpdateFeedback] = useState<string | null>(null);
  const [updateFeedbackIsError, setUpdateFeedbackIsError] = useState(false);
  const [updateSaving, setUpdateSaving] = useState(false);

  // Internal Private Details Edit State
  const [editingPrivate, setEditingPrivate] = useState(false);
  const [pName, setPName] = useState('');
  const [pPhone, setPPhone] = useState('');
  const [pEmail, setPEmail] = useState('');
  const [pStreet, setPStreet] = useState('');
  const [pNotes, setPNotes] = useState('');
  const [privateSaving, setPrivateSaving] = useState(false);
  const [privateSyncError, setPrivateSyncError] = useState<string | null>(null);

  // Staff Team Management (Bootstrapped Super Admin only)
  const [showStaffPanel, setShowStaffPanel] = useState(false);
  const [staffList, setStaffList] = useState<AdminUserRecord[]>([]);
  const [staffUid, setStaffUid] = useState('');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffName, setStaffName] = useState('');
  const [staffSaving, setStaffSaving] = useState(false);
  const [staffMessage, setStaffMessage] = useState<string | null>(null);
  const [staffMessageIsError, setStaffMessageIsError] = useState(false);

  // Observable Backend Synchronization State (strictly in-memory; never stores PII in browser storage)
  const [pendingSyncKeys, setPendingSyncKeys] = useState<string[]>([]);
  const [syncBannerError, setSyncBannerError] = useState<string | null>(null);
  const [flushingSync, setFlushingSync] = useState(false);
  const shipmentsRef = useRef<PublicShipment[]>([]);
  const privateDetailsByTrackingRef = useRef<Record<string, PrivateRecipientDetails>>({});
  const syncClientRef = useRef<BackendSyncClient | null>(null);

  const getSyncClient = useCallback(() => {
    if (!syncClientRef.current) {
      syncClientRef.current = new BackendSyncClient({
        getIdToken: async (forceRefresh = false) => {
          if (!auth.currentUser) return null;
          return auth.currentUser.getIdToken(forceRefresh);
        },
        onQueueStatusChange: (status) => {
          setPendingSyncKeys(status.pendingKeys);
          setSyncBannerError(status.lastError);
        },
      });
    }
    return syncClientRef.current;
  }, []);

  if (fatalError) {
    throw fatalError;
  }

  // Subscribe to Firebase Auth & dispose in-memory sync queue on sign-out/unmount
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        syncClientRef.current?.clear();
        syncClientRef.current = null;
        privateDetailsByTrackingRef.current = {};
        setPendingSyncKeys([]);
        setSyncBannerError(null);
      }
    });
    return () => {
      unsub();
      syncClientRef.current?.clear();
      syncClientRef.current = null;
      privateDetailsByTrackingRef.current = {};
    };
  }, []);

  // Flush pending backend reconciliation jobs when browser connectivity returns
  useEffect(() => {
    if (!user || !isAuthorizedAdmin) return;
    const handleOnline = () => {
      void getSyncClient().flushPending();
    };
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('online', handleOnline);
    };
  }, [user, isAuthorizedAdmin, getSyncClient]);

  // Verify admin authorization once signed in
  useEffect(() => {
    if (!user) {
      setIsAuthorizedAdmin(false);
      setIsBootstrappedAdmin(false);
      setCheckingRole(false);
      return;
    }

    if (!user.emailVerified) {
      setIsAuthorizedAdmin(false);
      setIsBootstrappedAdmin(false);
      setCheckingRole(false);
      return;
    }

    const bootstrapped =
      (user.email || '').toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
    setIsBootstrappedAdmin(bootstrapped);

    if (bootstrapped) {
      setIsAuthorizedAdmin(true);
      setCheckingRole(false);
      return;
    }

    setCheckingRole(true);
    const adminDocRef = doc(db, 'admins', user.uid);
    getDoc(adminDocRef)
      .then((snap) => {
        if (snap.exists() && snap.data()?.active === true) {
          setIsAuthorizedAdmin(true);
        } else {
          setIsAuthorizedAdmin(false);
        }
        setCheckingRole(false);
      })
      .catch(() => {
        setIsAuthorizedAdmin(false);
        setCheckingRole(false);
      });
  }, [user, verificationRefreshTick]);

  // Subscribe to shipments collection while authorized
  useEffect(() => {
    if (!authReady || !user || !isAuthorizedAdmin) {
      setShipments([]);
      return;
    }

    setShipmentsLoading(true);
    const shipmentsQuery = isBootstrappedAdmin
      ? query(collection(db, 'shipments'), orderBy('updatedAt', 'desc'))
      : query(
          collection(db, 'shipments'),
          where('createdByUid', '==', user.uid),
          orderBy('updatedAt', 'desc'),
        );

    const unsub = onSnapshot(
      shipmentsQuery,
      (snap) => {
        setShipmentsLoading(false);
        const list = snap.docs.map((docSnap) =>
          sanitizePublicShipment(docSnap.data() as Record<string, unknown>, docSnap.id),
        );
        shipmentsRef.current = list;
        setShipments(list);
        setSelectedId((prev) =>
          prev && list.some((s) => s.trackingId === prev)
            ? prev
            : (list[0]?.trackingId ?? null),
        );
      },
      (error) => {
        setShipmentsLoading(false);
        try {
          handleFirestoreError(error, OperationType.LIST, 'shipments');
        } catch (wrapped) {
          setFatalError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
        }
      },
    );

    return () => unsub();
  }, [authReady, user, isAuthorizedAdmin, isBootstrappedAdmin]);

  // Subscribe to staff registry if bootstrapped super admin
  useEffect(() => {
    if (!authReady || !user || !isBootstrappedAdmin || !showStaffPanel) return;

    const unsub = onSnapshot(
      collection(db, 'admins'),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as AdminUserRecord);
        setStaffList(list);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, 'admins');
        } catch (wrapped) {
          setFatalError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
        }
      },
    );

    return () => unsub();
  }, [authReady, user, isBootstrappedAdmin, showStaffPanel]);

  const selectedShipment = useMemo(
    () => shipments.find((s) => s.trackingId === selectedId) || null,
    [shipments, selectedId],
  );

  const selectedTrackingId = selectedShipment?.trackingId ?? null;

  // Sync milestone editor fields & fetch admin-only private details when selection changes
  useEffect(() => {
    const currentSelected = selectedTrackingId
      ? shipmentsRef.current.find((s) => s.trackingId === selectedTrackingId) || null
      : null;

    if (!currentSelected || !selectedTrackingId || !user || !isAuthorizedAdmin) {
      setPrivateDetails(null);
      return;
    }

    setEditStatus(currentSelected.status);
    setEditHub(currentSelected.currentHub);
    setEditEtaDate(currentSelected.estimatedDeliveryDate);
    setEditMilestoneNote('');
    setUpdateFeedback(null);
    setUpdateFeedbackIsError(false);
    setPrivateSyncError(null);
    setEditingPrivate(false);

    setPrivateLoading(true);
    const privatePath = `shipments/${selectedTrackingId}/privateDetails/recipient`;
    const privateRef = doc(
      db,
      'shipments',
      selectedTrackingId,
      'privateDetails',
      'recipient',
    );

    const unsub = onSnapshot(
      privateRef,
      (snap) => {
        setPrivateLoading(false);
        if (snap.exists()) {
          const data = snap.data() as PrivateRecipientDetails;
          privateDetailsByTrackingRef.current[selectedTrackingId] = data;
          setPrivateDetails(data);
          setPName(data.recipientName || '');
          setPPhone(data.recipientPhone || '');
          setPEmail(data.recipientEmail || '');
          setPStreet(data.streetAddress || '');
          setPNotes(data.internalDispatchNotes || '');
        } else {
          delete privateDetailsByTrackingRef.current[selectedTrackingId];
          setPrivateDetails(null);
        }
      },
      (error) => {
        setPrivateLoading(false);
        try {
          handleFirestoreError(error, OperationType.GET, privatePath);
        } catch (wrapped) {
          setFatalError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
        }
      },
    );

    return () => unsub();
  }, [selectedTrackingId, user, isAuthorizedAdmin]);

  const filteredShipments = useMemo(() => {
    const q = searchFilter.trim().toLowerCase();
    return shipments.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (!q) return true;
      return (
        item.trackingId.toLowerCase().includes(q) ||
        item.displayTrackingId.toLowerCase().includes(q) ||
        item.originCity.toLowerCase().includes(q) ||
        item.destinationCity.toLowerCase().includes(q) ||
        item.currentHub.toLowerCase().includes(q)
      );
    });
  }, [shipments, searchFilter, statusFilter]);

  const demoExistsInFirestore = useMemo(
    () => shipments.some((s) => s.trackingId === DEMO_TRACKING_ID),
    [shipments],
  );

  // Auth Handlers
  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthInfo(null);
    if (!email.trim() || !password) {
      setAuthError('Enter both staff email and password.');
      return;
    }
    setAuthSubmitting(true);
    try {
      if (authMode === 'signin') {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      } else {
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        await sendEmailVerification(cred.user);
        setAuthInfo(
          'Staff account created. Check your inbox to verify your email address before continuing.',
        );
      }
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/operation-not-allowed') {
        setAuthError(
          'Email/Password sign-in is not yet enabled in Firebase Console. Enable Authentication -> Sign-in method -> Email/Password, or use Google Sign-In below.',
        );
      } else if (code === 'auth/invalid-credential' || code === 'auth/wrong-password') {
        setAuthError('Invalid email or password. Please verify your credentials.');
      } else if (code === 'auth/user-not-found') {
        setAuthError('No staff account found for this email. Switch to Create Staff Account.');
      } else if (code === 'auth/email-already-in-use') {
        setAuthError('An account with this email already exists. Switch to Sign In.');
      } else {
        setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
      }
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    setAuthInfo(null);
    setAuthSubmitting(true);
    try {
      await signInWithPopup(auth, new GoogleAuthProvider());
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleSendVerification = async () => {
    if (!auth.currentUser) return;
    setAuthError(null);
    try {
      await sendEmailVerification(auth.currentUser);
      setAuthInfo('Verification link sent. Open the link in your email, then click Refresh.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to send verification email.');
    }
  };

  const handleRefreshVerification = async () => {
    if (!auth.currentUser) return;
    await auth.currentUser.reload();
    setUser(auth.currentUser);
    setVerificationRefreshTick((tick) => tick + 1);
  };

  const reconcileShipmentSnapshot = useCallback(
    async (
      trackingId: string,
      fallbackShipment?: PublicShipment,
      fallbackPrivate?: PrivateRecipientDetails,
    ): Promise<SyncResult> => {
      const liveShipment =
        shipmentsRef.current.find((item) => item.trackingId === trackingId) || fallbackShipment;
      if (!liveShipment) {
        return {
          ok: false,
          statusCode: 404,
          error: 'Live shipment snapshot is no longer loaded in dispatch workspace.',
          retryable: false,
          attempts: 1,
          idempotencyKey: createIdempotencyKey('reconcile-missing'),
        };
      }

      const livePrivate = privateDetailsByTrackingRef.current[trackingId] || fallbackPrivate;
      return getSyncClient().execute({
        url: `/api/admin/shipments/${encodeURIComponent(trackingId)}/sync`,
        method: 'PUT',
        dedupeKey: `reconcile:${trackingId}`,
        idempotencyKey: createIdempotencyKey(`reconcile-${trackingId}`),
        body: {
          status: liveShipment.status,
          originCity: liveShipment.originCity,
          destinationCity: liveShipment.destinationCity,
          currentHub: liveShipment.currentHub,
          estimatedDeliveryDate: liveShipment.estimatedDeliveryDate,
          serviceTier: liveShipment.serviceTier,
          milestones: liveShipment.milestones,
          ...(livePrivate
            ? {
                privateDetails: {
                  recipientName: livePrivate.recipientName,
                  recipientPhone: livePrivate.recipientPhone,
                  recipientEmail: livePrivate.recipientEmail,
                  streetAddress: livePrivate.streetAddress,
                  internalDispatchNotes: livePrivate.internalDispatchNotes,
                },
              }
            : {}),
        },
      });
    },
    [getSyncClient],
  );

  const handleSeedDemoShipment = async () => {
    if (!user) return;
    const demo = buildDemoShipment();
    const demoPrivate: PrivateRecipientDetails = {
      trackingId: DEMO_TRACKING_ID,
      recipientName: 'Alex Mercer (Pacific MedSupply)',
      recipientPhone: '+1 (206) 555-0194',
      recipientEmail: 'receiving@pacificmedsupply.example',
      streetAddress: '1420 Westlake Ave N, Loading Dock 3, Seattle, WA 98109',
      internalDispatchNotes:
        'Call dock supervisor 15 minutes prior to arrival. Signature required upon delivery.',
    };
    const batch = writeBatch(db);
    const pubRef = doc(db, 'shipments', DEMO_TRACKING_ID);
    const privRef = doc(db, 'shipments', DEMO_TRACKING_ID, 'privateDetails', 'recipient');

    batch.set(pubRef, {
      trackingId: demo.trackingId,
      displayTrackingId: demo.displayTrackingId,
      status: demo.status,
      originCity: demo.originCity,
      destinationCity: demo.destinationCity,
      currentHub: demo.currentHub,
      estimatedDeliveryDate: demo.estimatedDeliveryDate,
      serviceTier: demo.serviceTier,
      milestones: demo.milestones,
      createdByUid: user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(privRef, {
      ...demoPrivate,
      updatedByUid: user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `shipments/${DEMO_TRACKING_ID}`);
      return;
    }

    privateDetailsByTrackingRef.current[DEMO_TRACKING_ID] = demoPrivate;
    setSelectedId(DEMO_TRACKING_ID);

    try {
      const syncRes = await reconcileShipmentSnapshot(DEMO_TRACKING_ID, demo, demoPrivate);
      if (!syncRes.ok) {
        const msg = `Demo parcel seeded in Cloud Firestore, but backend sync failed (${syncRes.error || `HTTP ${syncRes.statusCode}`}).`;
        setSyncBannerError(msg);
        if (syncRes.retryable) {
          getSyncClient().scheduleReconciliation(`reconcile:${DEMO_TRACKING_ID}`, () =>
            reconcileShipmentSnapshot(DEMO_TRACKING_ID, demo, demoPrivate),
          );
        }
      }
    } catch (syncError) {
      setSyncBannerError(
        `Demo parcel seeded in Cloud Firestore, but backend sync failed (${syncError instanceof Error ? syncError.message : 'Network error'}).`,
      );
    }
  };

  const handleCreateShipment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setCreateError(null);

    const cleanId = normalizeTrackingId(newTrackingId);
    const validationErr = validateCreateShipmentInput({
      trackingId: cleanId,
      originCity: newOriginCity,
      destinationCity: newDestCity,
      currentHub: newCurrentHub,
      estimatedDeliveryDate: newEtaDate,
      initialNote: newInitialNote,
      recipientName: newRecipientName,
      recipientPhone: newRecipientPhone,
      recipientEmail: newRecipientEmail,
      streetAddress: newStreetAddress,
      internalDispatchNotes: newInternalNotes,
    });

    if (validationErr) {
      setCreateError(validationErr);
      return;
    }

    setCreateSaving(true);
    const nowIso = new Date().toISOString();
    const initialMilestoneId = generateMilestoneId();
    const batch = writeBatch(db);
    const shipmentRef = doc(db, 'shipments', cleanId);
    const privateRef = doc(db, 'shipments', cleanId, 'privateDetails', 'recipient');

    const safeOrigin = newOriginCity.trim().slice(0, BLUEPRINT_CONSTRAINTS.originCityMax);
    const safeDest = newDestCity.trim().slice(0, BLUEPRINT_CONSTRAINTS.destinationCityMax);
    const safeHub = newCurrentHub.trim().slice(0, BLUEPRINT_CONSTRAINTS.currentHubMax);
    const safeNote = newInitialNote.trim().slice(0, BLUEPRINT_CONSTRAINTS.milestoneNoteMax);
    const safeRName = newRecipientName.trim().slice(0, BLUEPRINT_CONSTRAINTS.recipientNameMax);
    const safeRPhone = newRecipientPhone.trim().slice(0, BLUEPRINT_CONSTRAINTS.recipientPhoneMax);
    const safeREmail = newRecipientEmail.trim().slice(0, BLUEPRINT_CONSTRAINTS.recipientEmailMax);
    const safeStreet = newStreetAddress.trim().slice(0, BLUEPRINT_CONSTRAINTS.streetAddressMax);
    const safeNotes = newInternalNotes.trim().slice(0, BLUEPRINT_CONSTRAINTS.internalNotesMax);
    const cleanEta = newEtaDate.trim();
    const createdSnapshot: PublicShipment = {
      trackingId: cleanId,
      displayTrackingId: formatTrackingId(cleanId),
      status: newStatus,
      originCity: safeOrigin,
      destinationCity: safeDest,
      currentHub: safeHub,
      estimatedDeliveryDate: cleanEta,
      serviceTier: newTier,
      milestones: [
        {
          id: initialMilestoneId,
          status: newStatus,
          hubCity: safeHub,
          note: safeNote,
          timestampIso: nowIso,
        },
      ],
      createdByUid: user.uid,
      updatedAtIso: nowIso,
      source: 'firestore',
    };
    const createdPrivate: PrivateRecipientDetails = {
      trackingId: cleanId,
      recipientName: safeRName,
      recipientPhone: safeRPhone,
      recipientEmail: safeREmail,
      streetAddress: safeStreet,
      internalDispatchNotes: safeNotes,
    };

    batch.set(shipmentRef, {
      trackingId: cleanId,
      displayTrackingId: createdSnapshot.displayTrackingId,
      status: newStatus,
      originCity: safeOrigin,
      destinationCity: safeDest,
      currentHub: safeHub,
      estimatedDeliveryDate: cleanEta,
      serviceTier: newTier,
      milestones: createdSnapshot.milestones,
      createdByUid: user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(privateRef, {
      ...createdPrivate,
      updatedByUid: user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    try {
      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `shipments/${cleanId}`);
        return;
      }

      privateDetailsByTrackingRef.current[cleanId] = createdPrivate;

      // Close modal & clear form once Firestore commit succeeds so resubmit cannot duplicate Firestore create
      setSelectedId(cleanId);
      setShowCreateForm(false);
      setNewTrackingId(generateCryptoTrackingId());
      setNewOriginCity('');
      setNewDestCity('');
      setNewCurrentHub('');
      setNewRecipientName('');
      setNewRecipientPhone('');
      setNewRecipientEmail('');
      setNewStreetAddress('');
      setNewInternalNotes('');

      try {
        const syncClient = getSyncClient();
        const createSyncRes = await syncClient.execute({
          url: '/api/admin/shipments',
          method: 'POST',
          dedupeKey: `create:${cleanId}`,
          idempotencyKey: createIdempotencyKey(`create-${cleanId}`),
          body: {
            trackingId: cleanId,
            status: newStatus,
            originCity: safeOrigin,
            destinationCity: safeDest,
            currentHub: safeHub,
            estimatedDeliveryDate: cleanEta,
            serviceTier: newTier,
            initialNote: safeNote,
            milestoneId: initialMilestoneId,
            timestampIso: nowIso,
            recipientName: safeRName,
            recipientPhone: safeRPhone,
            recipientEmail: safeREmail,
            streetAddress: safeStreet,
            internalDispatchNotes: safeNotes,
          },
        });

        if (createSyncRes.ok) {
          syncClient.cancelBackgroundRetry(`reconcile:${cleanId}`);
          setUpdateFeedbackIsError(false);
          setUpdateFeedback('Shipment created in Cloud Firestore and synced to dispatch ledger.');
        } else {
          const errMsg = createSyncRes.error || `HTTP ${createSyncRes.statusCode}`;
          setUpdateFeedbackIsError(true);
          setUpdateFeedback(
            `Created in Cloud Firestore, but backend dispatch sync failed: ${errMsg}`,
          );
          setSyncBannerError(
            `Shipment ${formatTrackingId(cleanId)} saved in Cloud Firestore, but backend sync failed (${errMsg}).`,
          );
          if (createSyncRes.retryable) {
            syncClient.scheduleReconciliation(`reconcile:${cleanId}`, () =>
              reconcileShipmentSnapshot(cleanId, createdSnapshot, createdPrivate),
            );
          }
        }
      } catch (syncError) {
        const errMsg = syncError instanceof Error ? syncError.message : 'Network error';
        setUpdateFeedbackIsError(true);
        setUpdateFeedback(
          `Created in Cloud Firestore, but backend dispatch sync failed: ${errMsg}`,
        );
        setSyncBannerError(
          `Shipment ${formatTrackingId(cleanId)} saved in Cloud Firestore, but backend sync failed (${errMsg}).`,
        );
      }
    } finally {
      setCreateSaving(false);
    }
  };

  const handleUpdateMilestone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedShipment || !user) return;
    setUpdateFeedback(null);
    setUpdateFeedbackIsError(false);

    const hub = editHub.trim();
    const note = (
      editMilestoneNote.trim() || `Shipment marked as ${editStatus} at ${hub}.`
    ).slice(0, BLUEPRINT_CONSTRAINTS.milestoneNoteMax);
    const etaDate = editEtaDate.trim();
    if (
      hub.length < BLUEPRINT_CONSTRAINTS.currentHubMin ||
      hub.length > BLUEPRINT_CONSTRAINTS.currentHubMax
    ) {
      setUpdateFeedbackIsError(true);
      setUpdateFeedback('Enter a valid current hub/city checkpoint (2–100 characters).');
      return;
    }
    if (!BLUEPRINT_CONSTRAINTS.datePattern.test(etaDate)) {
      setUpdateFeedbackIsError(true);
      setUpdateFeedback('Estimated delivery date must use YYYY-MM-DD format.');
      return;
    }

    setUpdateSaving(true);
    const trackingId = selectedShipment.trackingId;
    const milestoneId = generateMilestoneId();
    const nowIso = new Date().toISOString();
    const nextMilestones = [
      {
        id: milestoneId,
        status: editStatus,
        hubCity: hub,
        note,
        timestampIso: nowIso,
      },
      ...selectedShipment.milestones,
    ].slice(0, BLUEPRINT_CONSTRAINTS.maxMilestones);

    const updatedSnapshot: PublicShipment = {
      ...selectedShipment,
      status: editStatus,
      currentHub: hub,
      estimatedDeliveryDate: etaDate,
      milestones: nextMilestones,
      updatedAtIso: nowIso,
    };

    const path = `shipments/${trackingId}`;
    try {
      try {
        await updateDoc(doc(db, 'shipments', trackingId), {
          status: editStatus,
          currentHub: hub,
          estimatedDeliveryDate: etaDate,
          milestones: nextMilestones,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, path);
        return;
      }
      setEditMilestoneNote('');

      try {
        const syncClient = getSyncClient();
        let syncRes = await syncClient.execute({
          url: `/api/admin/shipments/${encodeURIComponent(trackingId)}/milestone`,
          method: 'PATCH',
          dedupeKey: `milestone:${trackingId}`,
          idempotencyKey: createIdempotencyKey(`ms-${trackingId}`),
          body: {
            status: editStatus,
            currentHub: hub,
            estimatedDeliveryDate: etaDate,
            note,
            milestoneId,
            timestampIso: nowIso,
          },
        });

        if (!syncRes.ok && syncRes.statusCode === 404) {
          syncRes = await reconcileShipmentSnapshot(trackingId, updatedSnapshot, privateDetails || undefined);
        }

        if (syncRes.ok) {
          syncClient.cancelBackgroundRetry(`reconcile:${trackingId}`);
          setUpdateFeedbackIsError(false);
          setUpdateFeedback('Milestone pushed live to Cloud Firestore and synced to dispatch ledger.');
        } else {
          const errMsg = syncRes.error || `HTTP ${syncRes.statusCode}`;
          setUpdateFeedbackIsError(true);
          setUpdateFeedback(
            `Saved to Cloud Firestore, but backend dispatch sync failed: ${errMsg}`,
          );
          setSyncBannerError(
            `Milestone for ${selectedShipment.displayTrackingId} saved in Cloud Firestore, but backend sync failed (${errMsg}).`,
          );
          if (syncRes.retryable) {
            syncClient.scheduleReconciliation(`reconcile:${trackingId}`, () =>
              reconcileShipmentSnapshot(trackingId, updatedSnapshot, privateDetails || undefined),
            );
          }
        }
      } catch (syncError) {
        const errMsg = syncError instanceof Error ? syncError.message : 'Network error';
        setUpdateFeedbackIsError(true);
        setUpdateFeedback(
          `Saved to Cloud Firestore, but backend dispatch sync failed: ${errMsg}`,
        );
        setSyncBannerError(
          `Milestone for ${selectedShipment.displayTrackingId} saved in Cloud Firestore, but backend sync failed (${errMsg}).`,
        );
      }
    } finally {
      setUpdateSaving(false);
    }
  };

  const handleSavePrivateDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedShipment || !user) return;

    const trackingId = selectedShipment.trackingId;
    const path = `shipments/${trackingId}/privateDetails/recipient`;
    const payload = {
      recipientName: pName.trim().slice(0, BLUEPRINT_CONSTRAINTS.recipientNameMax),
      recipientPhone: pPhone.trim().slice(0, BLUEPRINT_CONSTRAINTS.recipientPhoneMax),
      recipientEmail: pEmail.trim().slice(0, BLUEPRINT_CONSTRAINTS.recipientEmailMax),
      streetAddress: pStreet.trim().slice(0, BLUEPRINT_CONSTRAINTS.streetAddressMax),
      internalDispatchNotes: pNotes
        .trim()
        .slice(0, BLUEPRINT_CONSTRAINTS.internalNotesMax),
    };
    const validationErr = validatePrivateDetailsInput(payload);
    if (validationErr) {
      setPrivateSyncError(validationErr);
      return;
    }

    setPrivateSaving(true);
    setPrivateSyncError(null);
    const nextPrivateRecord: PrivateRecipientDetails = {
      trackingId,
      ...payload,
    };

    try {
      try {
        await updateDoc(doc(db, 'shipments', trackingId, 'privateDetails', 'recipient'), {
          ...payload,
          updatedByUid: user.uid,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, path);
        return;
      }
      privateDetailsByTrackingRef.current[trackingId] = nextPrivateRecord;
      setEditingPrivate(false);

      try {
        const syncClient = getSyncClient();
        let privRes = await syncClient.execute({
          url: `/api/admin/shipments/${encodeURIComponent(trackingId)}/private`,
          method: 'PATCH',
          dedupeKey: `private:${trackingId}`,
          idempotencyKey: createIdempotencyKey(`priv-${trackingId}`),
          body: payload,
        });

        if (!privRes.ok && privRes.statusCode === 404) {
          privRes = await reconcileShipmentSnapshot(trackingId, selectedShipment, nextPrivateRecord);
        }

        if (privRes.ok) {
          syncClient.cancelBackgroundRetry(`reconcile:${trackingId}`);
          setPrivateSyncError(null);
        } else {
          const errMsg = privRes.error || `HTTP ${privRes.statusCode}`;
          setPrivateSyncError(
            `Saved in Cloud Firestore, but backend dispatch sync failed: ${errMsg}`,
          );
          setSyncBannerError(
            `Private recipient details for ${selectedShipment.displayTrackingId} saved in Cloud Firestore, but backend sync failed (${errMsg}).`,
          );
          if (privRes.retryable) {
            syncClient.scheduleReconciliation(`reconcile:${trackingId}`, () =>
              reconcileShipmentSnapshot(trackingId, selectedShipment, nextPrivateRecord),
            );
          }
        }
      } catch (syncError) {
        const errMsg = syncError instanceof Error ? syncError.message : 'Network error';
        setPrivateSyncError(
          `Saved in Cloud Firestore, but backend dispatch sync failed: ${errMsg}`,
        );
        setSyncBannerError(
          `Private recipient details for ${selectedShipment.displayTrackingId} saved in Cloud Firestore, but backend sync failed (${errMsg}).`,
        );
      }
    } finally {
      setPrivateSaving(false);
    }
  };

  const handleAuthorizeStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isBootstrappedAdmin) return;
    setStaffMessage(null);
    setStaffMessageIsError(false);
    const uid = staffUid.trim();
    const em = staffEmail.trim();
    const name = staffName.trim();
    if (!uid || !em || !name) {
      setStaffMessageIsError(true);
      setStaffMessage('Provide Firebase Auth UID, staff email, and display name.');
      return;
    }

    setStaffSaving(true);
    try {
      try {
        await setDoc(doc(db, 'admins', uid), {
          uid,
          email: em,
          displayName: name,
          role: 'dispatcher',
          active: true,
          createdAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `admins/${uid}`);
        return;
      }
      setStaffUid('');
      setStaffEmail('');
      setStaffName('');

      try {
        const syncClient = getSyncClient();
        const runStaffSync = () =>
          syncClient.execute({
            url: '/api/admin/staff',
            method: 'POST',
            dedupeKey: `staff:${uid}`,
            idempotencyKey: createIdempotencyKey(`staff-${uid}`),
            body: { uid, email: em, displayName: name },
          });
        const staffRes = await runStaffSync();
        if (staffRes.ok) {
          setStaffMessageIsError(false);
          setStaffMessage('Dispatcher authorized across Firestore and dispatch ledger.');
        } else {
          const errMsg = staffRes.error || `HTTP ${staffRes.statusCode}`;
          setStaffMessageIsError(true);
          setStaffMessage(
            `Saved in Cloud Firestore, but backend dispatch registry sync failed: ${errMsg}`,
          );
          if (staffRes.retryable) {
            syncClient.scheduleReconciliation(`staff:${uid}`, runStaffSync);
          }
        }
      } catch (syncError) {
        const errMsg = syncError instanceof Error ? syncError.message : 'Network error';
        setStaffMessageIsError(true);
        setStaffMessage(
          `Saved in Cloud Firestore, but backend dispatch registry sync failed: ${errMsg}`,
        );
      }
    } finally {
      setStaffSaving(false);
    }
  };

  if (!authReady || checkingRole) {
    return (
      <main className="flex-1 bg-slate-50 flex items-center justify-center p-8">
        <div className="bg-white border border-slate-200 rounded-xl p-8 max-w-md w-full text-center">
          <p className="text-sm font-medium text-slate-600">
            Verifying SwiftRoute dispatch session...
          </p>
        </div>
      </main>
    );
  }

  // Unauthenticated View: Firebase Auth Login
  if (!user) {
    return (
      <main className="flex-1 bg-slate-50 py-12 px-4 sm:px-6 lg:px-8">
        <div className="max-w-md mx-auto bg-white border border-slate-200 rounded-xl p-6 sm:p-8 shadow-xs">
          <div className="flex items-center gap-3 pb-5 border-b border-slate-200">
            <div className="w-10 h-10 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
              <KeyRound className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-display text-xl font-bold text-slate-900">
                Dispatch Portal Sign-In
              </h1>
              <p className="text-xs text-slate-500">
                Authenticated SwiftRoute Logistics Staff Only
              </p>
            </div>
          </div>

          <div className="mt-5 flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => {
                setAuthMode('signin');
                setAuthError(null);
              }}
              className={`flex-1 py-2 text-xs font-semibold rounded-md transition-colors ${
                authMode === 'signin'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Staff Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('signup');
                setAuthError(null);
              }}
              className={`flex-1 py-2 text-xs font-semibold rounded-md transition-colors ${
                authMode === 'signup'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Create Staff Account
            </button>
          </div>

          <form onSubmit={handleEmailAuth} className="mt-5 space-y-4">
            <div>
              <label
                htmlFor="admin-email"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Staff Email Address
              </label>
              <input
                id="admin-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="dispatcher@swiftroutelogistics.example"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="admin-password"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Password
              </label>
              <input
                id="admin-password"
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:border-emerald-600 focus:outline-none"
              />
            </div>

            {authError && (
              <div
                role="alert"
                className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{authError}</span>
              </div>
            )}

            {authInfo && (
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
                {authInfo}
              </div>
            )}

            <button
              type="submit"
              disabled={authSubmitting}
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#00553F] rounded-lg hover:bg-[#00382E] disabled:opacity-60 transition-colors"
            >
              {authSubmitting
                ? 'Authenticating...'
                : authMode === 'signin'
                  ? 'Sign In with Email & Password'
                  : 'Register Staff Account'}
            </button>
          </form>

          <div className="my-5 flex items-center gap-3 text-xs text-slate-400">
            <span className="flex-1 h-px bg-slate-200" />
            <span>or</span>
            <span className="flex-1 h-px bg-slate-200" />
          </div>

          <button
            type="button"
            disabled={authSubmitting}
            onClick={handleGoogleSignIn}
            className="w-full py-2.5 px-4 text-sm font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
          >
            Sign in with Google Workspace
          </button>

          <p className="mt-5 text-xs text-slate-500 leading-relaxed border-t border-slate-100 pt-4">
            Staff access uses Firebase Authentication. To enable Email/Password login in
            your Firebase project, open{' '}
            <span className="font-medium text-slate-700">
              Firebase Console → Authentication → Sign-in method → Email/Password
            </span>
            .
          </p>
        </div>
      </main>
    );
  }

  // Signed in but email not verified
  if (!user.emailVerified) {
    return (
      <main className="flex-1 bg-slate-50 py-12 px-4">
        <div className="max-w-lg mx-auto bg-white border border-slate-200 rounded-xl p-8 space-y-4">
          <h1 className="font-display text-xl font-bold text-slate-900">
            Email Verification Required
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            Your account (<span className="font-medium text-slate-900">{user.email}</span>)
            must verify its email address before reading or updating dispatch records in
            Cloud Firestore.
          </p>
          {authInfo && (
            <p className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg p-3">
              {authInfo}
            </p>
          )}
          {authError && (
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
              {authError}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="button"
              onClick={handleSendVerification}
              className="px-4 py-2 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
            >
              Send Verification Email
            </button>
            <button
              type="button"
              onClick={handleRefreshVerification}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200"
            >
              I Verified — Refresh
            </button>
            <button
              type="button"
              onClick={() => signOut(auth)}
              className="px-4 py-2 text-sm font-medium text-slate-600 hover:text-slate-900"
            >
              Sign Out
            </button>
          </div>
        </div>
      </main>
    );
  }

  // Signed in & verified, but not authorized in /admins/{uid}
  if (!isAuthorizedAdmin) {
    return (
      <main className="flex-1 bg-slate-50 py-12 px-4">
        <div className="max-w-lg mx-auto bg-white border border-slate-200 rounded-xl p-8 space-y-4">
          <div className="flex items-center gap-2.5 text-amber-800">
            <Lock className="w-5 h-5" />
            <h1 className="font-display text-xl font-bold text-slate-900">
              Dispatcher Authorization Required
            </h1>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed">
            Signed in as <span className="font-medium text-slate-900">{user.email}</span>,
            but this account is not listed in SwiftRoute’s authorized dispatch registry.
          </p>
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-xs space-y-1">
            <p className="text-slate-500">Your Staff Auth UID (share with administrator):</p>
            <p className="font-mono text-slate-900 select-all break-all">{user.uid}</p>
          </div>
          <button
            type="button"
            onClick={() => signOut(auth)}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="flex-1 bg-slate-50 py-8">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
        {/* Dispatch Portal Top Header Bar */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-emerald-700">
              <UserCheck className="w-4 h-4" />
              <span>
                {isBootstrappedAdmin ? 'Super Admin' : 'Authorized Dispatcher'} ·{' '}
                {user.email}
              </span>
            </div>
            <h1 className="mt-1 font-display text-2xl font-bold text-slate-900">
              SwiftRoute Dispatch Console
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {!demoExistsInFirestore && (
              <button
                type="button"
                onClick={handleSeedDemoShipment}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 transition-colors whitespace-nowrap shrink-0"
              >
                <CheckCircle2 className="w-4 h-4" />
                Seed Demo Parcel ({DEMO_DISPLAY_TRACKING_ID})
              </button>
            )}

            {isBootstrappedAdmin && (
              <button
                type="button"
                onClick={() => setShowStaffPanel((prev) => !prev)}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Users className="w-4 h-4" />
                {showStaffPanel ? 'Hide Staff Access' : 'Dispatch Team Access'}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setNewTrackingId(generateCryptoTrackingId());
                setShowCreateForm((prev) => !prev);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#00553F] rounded-lg hover:bg-[#00382E] transition-colors whitespace-nowrap shrink-0"
            >
              <PackagePlus className="w-4 h-4" />
              {showCreateForm ? 'Close New Shipment Form' : 'New Shipment'}
            </button>

            <button
              type="button"
              onClick={() => signOut(auth)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-600 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>

        {(syncBannerError || pendingSyncKeys.length > 0) && (
          <div
            role="alert"
            className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
              <span>
                {syncBannerError ||
                  `Background backend synchronization pending for ${pendingSyncKeys.length} record${pendingSyncKeys.length === 1 ? '' : 's'}.`}
              </span>
            </div>
            {pendingSyncKeys.length > 0 && (
              <button
                type="button"
                disabled={flushingSync}
                onClick={async () => {
                  setFlushingSync(true);
                  try {
                    await getSyncClient().flushPending();
                  } finally {
                    setFlushingSync(false);
                  }
                }}
                className="px-3 py-1.5 text-xs font-semibold text-amber-950 bg-white border border-amber-300 rounded-lg hover:bg-amber-100 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {flushingSync ? 'Retrying...' : 'Retry Sync Now'}
              </button>
            )}
          </div>
        )}

        {/* Bootstrapped Super Admin Staff Management */}
        {isBootstrappedAdmin && showStaffPanel && (
          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div>
              <h2 className="font-display text-base font-bold text-slate-900">
                Authorize Dispatch Staff
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Add verified staff UIDs to grant access to `/admin` shipment creation and
                internal delivery details.
              </p>
            </div>

            <form
              onSubmit={handleAuthorizeStaff}
              className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
            >
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Firebase Auth UID
                </label>
                <input
                  type="text"
                  value={staffUid}
                  onChange={(e) => setStaffUid(e.target.value)}
                  placeholder="Staff UID"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Staff Email
                </label>
                <input
                  type="email"
                  value={staffEmail}
                  onChange={(e) => setStaffEmail(e.target.value)}
                  placeholder="staff@swiftroutelogistics.example"
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Display Name
                </label>
                <input
                  type="text"
                  value={staffName}
                  onChange={(e) => setStaffName(e.target.value)}
                  placeholder="Ops Dispatcher"
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                />
              </div>
              <button
                type="submit"
                disabled={staffSaving}
                className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800"
              >
                {staffSaving ? 'Saving...' : 'Grant Dispatcher Role'}
              </button>
            </form>

            {staffMessage && (
              <p
                role={staffMessageIsError ? 'alert' : undefined}
                className={`text-xs ${staffMessageIsError ? 'text-red-700 font-medium' : 'text-emerald-700'}`}
              >
                {staffMessage}
              </p>
            )}

            {staffList.length > 0 && (
              <div className="border-t border-slate-200 pt-4">
                <p className="text-xs font-semibold text-slate-700 mb-2">
                  Authorized Staff ({staffList.length})
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {staffList.map((member) => (
                    <div
                      key={member.uid}
                      className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                    >
                      <p className="font-semibold text-slate-900">{member.displayName}</p>
                      <p className="text-slate-600">{member.email}</p>
                      <p className="font-mono text-slate-400 mt-1 truncate">{member.uid}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Create New Shipment Form */}
        {showCreateForm && (
          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
              <div>
                <h2 className="font-display text-lg font-bold text-slate-900">
                  Create Commercial Parcel Shipment
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Public milestones and private recipient delivery instructions are stored
                  in separate security-enforced Firestore documents.
                </p>
              </div>
              <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                <span className="text-xs text-slate-500">Crypto Tracking ID:</span>
                <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                  {formatTrackingId(newTrackingId)}
                </span>
                <button
                  type="button"
                  onClick={() => setNewTrackingId(generateCryptoTrackingId())}
                  aria-label="Regenerate tracking ID"
                  className="p-1 text-slate-600 hover:text-slate-900 rounded"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <form onSubmit={handleCreateShipment} className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
                {/* Left Column: Public Non-Sensitive Milestones */}
                <div className="space-y-4">
                  <h3 className="text-xs font-bold tracking-wide text-emerald-700">
                    Public Routing Milestones (Visible via Tracking ID)
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Origin City
                      </label>
                      <input
                        type="text"
                        required
                        maxLength={BLUEPRINT_CONSTRAINTS.originCityMax}
                        value={newOriginCity}
                        onChange={(e) => setNewOriginCity(e.target.value)}
                        placeholder="Austin, TX"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Destination City
                      </label>
                      <input
                        type="text"
                        required
                        maxLength={BLUEPRINT_CONSTRAINTS.destinationCityMax}
                        value={newDestCity}
                        onChange={(e) => setNewDestCity(e.target.value)}
                        placeholder="Boston, MA"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Initial Hub / Facility
                      </label>
                      <input
                        type="text"
                        required
                        maxLength={BLUEPRINT_CONSTRAINTS.currentHubMax}
                        value={newCurrentHub}
                        onChange={(e) => setNewCurrentHub(e.target.value)}
                        placeholder="Austin Consolidation Hub, TX"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Estimated Delivery Date
                      </label>
                      <input
                        type="date"
                        required
                        value={newEtaDate}
                        onChange={(e) => setNewEtaDate(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Initial Status
                      </label>
                      <select
                        value={newStatus}
                        onChange={(e) => setNewStatus(e.target.value as ShipmentStatus)}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                      >
                        {SHIPMENT_STATUSES.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Service Tier
                      </label>
                      <select
                        value={newTier}
                        onChange={(e) => setNewTier(e.target.value as ServiceTier)}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                      >
                        {SERVICE_TIERS.map((tier) => (
                          <option key={tier} value={tier}>
                            {tier}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Initial Milestone Note
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={BLUEPRINT_CONSTRAINTS.milestoneNoteMax}
                      value={newInitialNote}
                      onChange={(e) => setNewInitialNote(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>

                {/* Right Column: Admin-Only Private Delivery Details */}
                <div className="space-y-4">
                  <h3 className="text-xs font-bold tracking-wide text-slate-700 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-emerald-700" />
                    Private Recipient Details (Admin-Only Subcollection)
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Recipient Full Name
                      </label>
                      <input
                        type="text"
                        required
                        maxLength={BLUEPRINT_CONSTRAINTS.recipientNameMax}
                        value={newRecipientName}
                        onChange={(e) => setNewRecipientName(e.target.value)}
                        placeholder="Taylor Bennett"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Recipient Phone
                      </label>
                      <input
                        type="text"
                        required
                        maxLength={BLUEPRINT_CONSTRAINTS.recipientPhoneMax}
                        value={newRecipientPhone}
                        onChange={(e) => setNewRecipientPhone(e.target.value)}
                        placeholder="+1 617 555 0182"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Recipient Email
                    </label>
                    <input
                      type="email"
                      required
                      maxLength={BLUEPRINT_CONSTRAINTS.recipientEmailMax}
                      value={newRecipientEmail}
                      onChange={(e) => setNewRecipientEmail(e.target.value)}
                      placeholder="receiving@company.example"
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Full Delivery Street Address
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={BLUEPRINT_CONSTRAINTS.streetAddressMax}
                      value={newStreetAddress}
                      onChange={(e) => setNewStreetAddress(e.target.value)}
                      placeholder="200 Clarendon St, Suite 1400, Boston, MA 02116"
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Internal Dispatch Notes
                    </label>
                    <textarea
                      rows={2}
                      maxLength={BLUEPRINT_CONSTRAINTS.internalNotesMax}
                      value={newInternalNotes}
                      onChange={(e) => setNewInternalNotes(e.target.value)}
                      placeholder="Dock gate code, signature requirement, forklift availability..."
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>
              </div>

              {createError && (
                <p role="alert" className="text-xs font-medium text-red-700">
                  {createError}
                </p>
              )}

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createSaving}
                  className="px-5 py-2 text-sm font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60"
                >
                  {createSaving ? 'Creating Shipment...' : 'Create Shipment & Push to Firestore'}
                </button>
              </div>
            </form>
          </section>
        )}

        {/* Main Workspace: Shipments Queue + Selected Shipment Inspector */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Real-Time Dispatch Queue */}
          <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchFilter}
                  onChange={(e) => setSearchFilter(e.target.value)}
                  placeholder="Filter by ID, city, or hub..."
                  className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-emerald-600"
                />
              </div>
              <select
                aria-label="Filter by shipment status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
              >
                <option value="all">All Statuses</option>
                {SHIPMENT_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </div>

            {shipmentsLoading ? (
              <div className="p-8 text-center text-sm text-slate-500">
                Loading live Firestore shipments...
              </div>
            ) : filteredShipments.length === 0 ? (
              <div className="p-10 text-center space-y-3">
                <p className="text-sm font-semibold text-slate-900">
                  No shipments match this filter.
                </p>
                <p className="text-xs text-slate-500">
                  Create a new shipment or seed the demo parcel to test live public sync.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <th className="py-3 px-4">Tracking ID</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4">Route</th>
                      <th className="py-3 px-4">Current Hub</th>
                      <th className="py-3 px-4 text-right">ETA</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {filteredShipments.map((item) => {
                      const active = item.trackingId === selectedId;
                      return (
                        <tr
                          key={item.trackingId}
                          onClick={() => setSelectedId(item.trackingId)}
                          className={`cursor-pointer transition-colors ${
                            active ? 'bg-emerald-50/60' : 'hover:bg-slate-50'
                          }`}
                        >
                          <td className="py-3 px-4 font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                            {item.displayTrackingId}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap text-slate-700 font-medium">
                            {item.status}
                          </td>
                          <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                            {item.originCity} → {item.destinationCity}
                          </td>
                          <td className="py-3 px-4 text-slate-600 max-w-[180px] truncate">
                            {item.currentHub}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                            {item.estimatedDeliveryDate}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Right: Selected Shipment Milestone Editor & Admin-Only PII */}
          <section className="lg:col-span-5 space-y-6">
            {!selectedShipment ? (
              <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                Select a parcel from the queue to update milestones or inspect private
                delivery instructions.
              </div>
            ) : (
              <>
                {/* Milestone Update Form */}
                <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
                  <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-200">
                    <div>
                      <p className="text-xs text-slate-500">{selectedShipment.serviceTier}</p>
                      <h2 className="mt-0.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
                        {selectedShipment.displayTrackingId}
                      </h2>
                      <p className="mt-1 text-xs text-slate-600">
                        {selectedShipment.originCity} → {selectedShipment.destinationCity} ·
                        ETA {formatDisplayDate(selectedShipment.estimatedDeliveryDate)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onInspectPublicTracking(selectedShipment.displayTrackingId)
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 whitespace-nowrap shrink-0"
                    >
                      <span>Public View</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <form onSubmit={handleUpdateMilestone} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Update Status
                        </label>
                        <select
                          value={editStatus}
                          onChange={(e) => setEditStatus(e.target.value as ShipmentStatus)}
                          className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                        >
                          {SHIPMENT_STATUSES.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Estimated Delivery Date
                        </label>
                        <input
                          type="date"
                          value={editEtaDate}
                          onChange={(e) => setEditEtaDate(e.target.value)}
                          className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Current Hub / City Checkpoint
                      </label>
                      <div className="relative">
                        <MapPin className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          required
                          maxLength={BLUEPRINT_CONSTRAINTS.currentHubMax}
                          value={editHub}
                          onChange={(e) => setEditHub(e.target.value)}
                          className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Milestone Note (Publicly Visible)
                      </label>
                      <input
                        type="text"
                        maxLength={BLUEPRINT_CONSTRAINTS.milestoneNoteMax}
                        value={editMilestoneNote}
                        onChange={(e) => setEditMilestoneNote(e.target.value)}
                        placeholder={`Parcel scanned at ${editHub || 'hub'}...`}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                      />
                    </div>

                    {updateFeedback && (
                      <p
                        role={updateFeedbackIsError ? 'alert' : undefined}
                        className={`text-xs font-medium ${updateFeedbackIsError ? 'text-red-700' : 'text-emerald-700'}`}
                      >
                        {updateFeedback}
                      </p>
                    )}

                    <button
                      type="submit"
                      disabled={updateSaving}
                      className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60 transition-colors"
                    >
                      {updateSaving ? 'Syncing Update...' : 'Push Milestone Update Live'}
                    </button>
                  </form>

                  {/* Recent Milestone History */}
                  <div className="pt-4 border-t border-slate-200">
                    <p className="text-xs font-semibold text-slate-700 mb-2">
                      Milestone Log ({selectedShipment.milestones.length})
                    </p>
                    <ul className="space-y-2 max-h-40 overflow-y-auto pr-1 text-xs">
                      {selectedShipment.milestones.map((m) => (
                        <li
                          key={m.id}
                          className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg"
                        >
                          <div className="flex items-center justify-between gap-2 font-semibold text-slate-800">
                            <span>
                              {m.status} · {m.hubCity}
                            </span>
                            <span className="font-mono text-[11px] font-normal text-slate-500">
                              {formatMilestoneTimestamp(m.timestampIso)}
                            </span>
                          </div>
                          <p className="text-slate-600 mt-1">{m.note}</p>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                {/* Strictly Admin-Only Internal Delivery Details */}
                <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                  <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-emerald-700" />
                      <h3 className="font-display text-sm font-bold text-slate-900">
                        Internal Delivery Details (Admin Only)
                      </h3>
                    </div>
                    {privateDetails && !editingPrivate && (
                      <button
                        type="button"
                        onClick={() => setEditingPrivate(true)}
                        className="text-xs font-semibold text-emerald-700 hover:underline"
                      >
                        Edit Details
                      </button>
                    )}
                  </div>

                  {privateLoading ? (
                    <p className="text-xs text-slate-500">
                      Loading restricted recipient details...
                    </p>
                  ) : !privateDetails ? (
                    <p className="text-xs text-slate-500">
                      No private recipient details found for this shipment.
                    </p>
                  ) : editingPrivate ? (
                    <form onSubmit={handleSavePrivateDetails} className="space-y-3 text-sm">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Recipient Full Name
                        </label>
                        <input
                          type="text"
                          required
                          value={pName}
                          onChange={(e) => setPName(e.target.value)}
                          className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">
                            Phone
                          </label>
                          <input
                            type="text"
                            required
                            value={pPhone}
                            onChange={(e) => setPPhone(e.target.value)}
                            className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">
                            Email
                          </label>
                          <input
                            type="email"
                            required
                            value={pEmail}
                            onChange={(e) => setPEmail(e.target.value)}
                            className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Full Street Address
                        </label>
                        <input
                          type="text"
                          required
                          value={pStreet}
                          onChange={(e) => setPStreet(e.target.value)}
                          className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Internal Dispatch Notes
                        </label>
                        <textarea
                          rows={2}
                          value={pNotes}
                          onChange={(e) => setPNotes(e.target.value)}
                          className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div className="flex items-center justify-end gap-2 pt-2">
                        <button
                          type="button"
                          onClick={() => setEditingPrivate(false)}
                          className="px-3 py-1.5 text-xs font-medium text-slate-600 bg-slate-100 rounded-lg"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={privateSaving}
                          className="px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg"
                        >
                          {privateSaving ? 'Saving...' : 'Save Private Details'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <dl className="space-y-2.5 text-xs">
                      <div>
                        <dt className="text-slate-500">Recipient Full Name</dt>
                        <dd className="font-semibold text-slate-900 text-sm">
                          {privateDetails.recipientName}
                        </dd>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <dt className="text-slate-500">Phone</dt>
                          <dd className="font-mono text-slate-800">
                            {privateDetails.recipientPhone}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">Email</dt>
                          <dd className="text-slate-800 truncate">
                            {privateDetails.recipientEmail}
                          </dd>
                        </div>
                      </div>
                      <div>
                        <dt className="text-slate-500">Full Delivery Street Address</dt>
                        <dd className="font-medium text-slate-900">
                          {privateDetails.streetAddress}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Internal Dispatch Notes</dt>
                        <dd className="text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-2.5 mt-1">
                          {privateDetails.internalDispatchNotes || 'No special handling notes.'}
                        </dd>
                      </div>
                    </dl>
                  )}

                  {privateSyncError && (
                    <p role="alert" className="text-xs font-medium text-red-700">
                      {privateSyncError}
                    </p>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      </div>
    </main>
  );
};
