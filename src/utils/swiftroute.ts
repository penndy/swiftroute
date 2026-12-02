export const SHIPMENT_STATUSES = [
  'Order Created',
  'Picked Up',
  'In Transit at Hub',
  'Out for Delivery',
  'Delivered',
] as const;

export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export const SERVICE_TIERS = [
  'SwiftRoute Priority Ground',
  'SwiftRoute Express Air',
  'SwiftRoute Commercial Freight',
] as const;

export type ServiceTier = (typeof SERVICE_TIERS)[number];

export interface MilestoneEntry {
  id: string;
  status: ShipmentStatus;
  hubCity: string;
  note: string;
  timestampIso: string;
}

export interface PublicShipment {
  trackingId: string;
  displayTrackingId: string;
  status: ShipmentStatus;
  originCity: string;
  destinationCity: string;
  currentHub: string;
  estimatedDeliveryDate: string;
  serviceTier: ServiceTier;
  milestones: MilestoneEntry[];
  createdByUid?: string;
  updatedAtIso?: string;
  source?: 'firestore' | 'demo';
}

export interface PrivateRecipientDetails {
  trackingId: string;
  recipientName: string;
  recipientPhone: string;
  recipientEmail: string;
  streetAddress: string;
  internalDispatchNotes: string;
}

export interface AdminUserRecord {
  uid: string;
  email: string;
  displayName: string;
  role: 'super_admin' | 'dispatcher';
  active: boolean;
}

// Synchronized verbatim with firebase-blueprint.json & firestore.rules
export const BLUEPRINT_CONSTRAINTS = {
  trackingIdPattern: /^[A-Z0-9]{12}$/,
  displayTrackingIdPattern: /^[A-Z0-9-]{12,14}$/,
  datePattern: /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/,
  trackingIdLength: 12,
  originCityMin: 2,
  originCityMax: 80,
  destinationCityMin: 2,
  destinationCityMax: 80,
  currentHubMin: 2,
  currentHubMax: 100,
  milestoneNoteMin: 1,
  milestoneNoteMax: 240,
  maxMilestones: 25,
  recipientNameMin: 2,
  recipientNameMax: 100,
  recipientPhoneMin: 5,
  recipientPhoneMax: 32,
  recipientEmailMin: 5,
  recipientEmailMax: 120,
  streetAddressMin: 5,
  streetAddressMax: 200,
  internalNotesMax: 500,
} as const;

export const DEMO_DISPLAY_TRACKING_ID = 'SR-8X92K4M1P0';
export const DEMO_TRACKING_ID = 'SR8X92K4M1P0';

const CRYPTO_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function normalizeTrackingId(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function formatTrackingId(canonicalId: string): string {
  const clean = normalizeTrackingId(canonicalId);
  if (clean.length === 12 && clean.startsWith('SR')) {
    return `${clean.slice(0, 2)}-${clean.slice(2)}`;
  }
  return clean;
}

export function isValidTrackingId(raw: string): boolean {
  const normalized = normalizeTrackingId(raw);
  return BLUEPRINT_CONSTRAINTS.trackingIdPattern.test(normalized);
}

export function generateCryptoTrackingId(): string {
  const randomBytes = new Uint32Array(10);
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(randomBytes);
  } else {
    throw new Error('Cryptographic random generator is unavailable in this environment.');
  }

  let suffix = '';
  for (let i = 0; i < 10; i += 1) {
    suffix += CRYPTO_ALPHABET[randomBytes[i] % CRYPTO_ALPHABET.length];
  }
  return `SR${suffix}`;
}

export function generateMilestoneId(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `ms-${globalThis.crypto.randomUUID()}`;
  }
  return `ms-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getStatusStepIndex(status: ShipmentStatus): number {
  const index = SHIPMENT_STATUSES.indexOf(status);
  return index >= 0 ? index : 0;
}

export function getStatusProgressPercent(status: ShipmentStatus): number {
  const step = getStatusStepIndex(status);
  return Math.round(((step + 1) / SHIPMENT_STATUSES.length) * 100);
}

export function formatIsoDateOffset(daysAhead: number, nowMs = Date.now()): string {
  const date = new Date(nowMs + daysAhead * 86_400_000);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatDisplayDate(isoDate: string): string {
  if (!BLUEPRINT_CONSTRAINTS.datePattern.test(isoDate)) return isoDate;
  const [y, m, d] = isoDate.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(utc);
}

export function formatMilestoneTimestamp(timestampIso: string): string {
  const ms = Date.parse(timestampIso);
  if (Number.isNaN(ms)) return timestampIso;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  }).format(new Date(ms));
}

export function buildDemoShipment(nowMs = Date.now()): PublicShipment {
  const t0 = new Date(nowMs - 30 * 3_600_000).toISOString();
  const t1 = new Date(nowMs - 21 * 3_600_000).toISOString();
  const t2 = new Date(nowMs - 6 * 3_600_000).toISOString();

  return {
    trackingId: DEMO_TRACKING_ID,
    displayTrackingId: DEMO_DISPLAY_TRACKING_ID,
    status: 'In Transit at Hub',
    originCity: 'Chicago, IL',
    destinationCity: 'Seattle, WA',
    currentHub: 'Denver Regional Sort Hub, CO',
    estimatedDeliveryDate: formatIsoDateOffset(2, nowMs),
    serviceTier: 'SwiftRoute Priority Ground',
    updatedAtIso: t2,
    source: 'demo',
    milestones: [
      {
        id: 'ms-demo-3',
        status: 'In Transit at Hub',
        hubCity: 'Denver Regional Sort Hub, CO',
        note: 'Parcel scanned into automated westbound linehaul trailer.',
        timestampIso: t2,
      },
      {
        id: 'ms-demo-2',
        status: 'Picked Up',
        hubCity: 'Chicago Metro Consolidation Hub, IL',
        note: 'Commercial parcel picked up and cleared outbound security inspection.',
        timestampIso: t1,
      },
      {
        id: 'ms-demo-1',
        status: 'Order Created',
        hubCity: 'Chicago, IL',
        note: 'Electronic shipping manifest generated with SwiftRoute Dispatch.',
        timestampIso: t0,
      },
    ],
  };
}

// Defensive sanitizer ensuring public UI never exposes sensitive recipient fields
// even if unexpected properties appear on a document.
export function sanitizePublicShipment(raw: Record<string, unknown>, id: string): PublicShipment {
  const canonical = normalizeTrackingId(
    typeof raw.trackingId === 'string' ? raw.trackingId : id,
  );
  const rawStatus = typeof raw.status === 'string' ? raw.status : 'Order Created';
  const status: ShipmentStatus = SHIPMENT_STATUSES.includes(rawStatus as ShipmentStatus)
    ? (rawStatus as ShipmentStatus)
    : 'Order Created';

  const rawTier = typeof raw.serviceTier === 'string' ? raw.serviceTier : SERVICE_TIERS[0];
  const serviceTier: ServiceTier = SERVICE_TIERS.includes(rawTier as ServiceTier)
    ? (rawTier as ServiceTier)
    : SERVICE_TIERS[0];

  const rawMilestones = Array.isArray(raw.milestones) ? raw.milestones : [];
  const milestones: MilestoneEntry[] = rawMilestones
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .slice(0, BLUEPRINT_CONSTRAINTS.maxMilestones)
    .map((item, idx) => {
      const mStatus =
        typeof item.status === 'string' && SHIPMENT_STATUSES.includes(item.status as ShipmentStatus)
          ? (item.status as ShipmentStatus)
          : status;
      return {
        id: typeof item.id === 'string' && item.id ? item.id : `ms-${idx + 1}`,
        status: mStatus,
        hubCity:
          typeof item.hubCity === 'string'
            ? item.hubCity.slice(0, BLUEPRINT_CONSTRAINTS.currentHubMax)
            : 'Regional Hub',
        note:
          typeof item.note === 'string'
            ? item.note.slice(0, BLUEPRINT_CONSTRAINTS.milestoneNoteMax)
            : 'Milestone logged',
        timestampIso:
          typeof item.timestampIso === 'string' ? item.timestampIso : new Date().toISOString(),
      };
    });

  let updatedAtIso: string | undefined;
  const rawUpdatedAt = raw.updatedAt as { toDate?: () => Date } | undefined;
  if (rawUpdatedAt && typeof rawUpdatedAt.toDate === 'function') {
    updatedAtIso = rawUpdatedAt.toDate().toISOString();
  } else if (typeof raw.updatedAtIso === 'string' && raw.updatedAtIso.trim()) {
    updatedAtIso = raw.updatedAtIso.trim();
  }

  return {
    trackingId: canonical,
    displayTrackingId:
      typeof raw.displayTrackingId === 'string'
        ? raw.displayTrackingId
        : formatTrackingId(canonical),
    status,
    originCity:
      typeof raw.originCity === 'string'
        ? raw.originCity.slice(0, BLUEPRINT_CONSTRAINTS.originCityMax)
        : 'Origin Hub',
    destinationCity:
      typeof raw.destinationCity === 'string'
        ? raw.destinationCity.slice(0, BLUEPRINT_CONSTRAINTS.destinationCityMax)
        : 'Destination Hub',
    currentHub:
      typeof raw.currentHub === 'string'
        ? raw.currentHub.slice(0, BLUEPRINT_CONSTRAINTS.currentHubMax)
        : 'Transit Hub',
    estimatedDeliveryDate:
      typeof raw.estimatedDeliveryDate === 'string'
        ? raw.estimatedDeliveryDate
        : formatIsoDateOffset(2),
    serviceTier,
    milestones,
    createdByUid: typeof raw.createdByUid === 'string' ? raw.createdByUid : undefined,
    updatedAtIso,
    source: 'firestore',
  };
}

export function validateCreateShipmentInput(input: {
  trackingId: string;
  originCity: string;
  destinationCity: string;
  currentHub: string;
  estimatedDeliveryDate: string;
  initialNote: string;
  recipientName: string;
  recipientPhone: string;
  recipientEmail: string;
  streetAddress: string;
  internalDispatchNotes: string;
}): string | null {
  const cleanId = normalizeTrackingId(input.trackingId);
  if (!BLUEPRINT_CONSTRAINTS.trackingIdPattern.test(cleanId)) {
    return 'Tracking ID must be exactly 12 uppercase alphanumeric characters.';
  }
  const origin = input.originCity.trim();
  if (origin.length < BLUEPRINT_CONSTRAINTS.originCityMin || origin.length > BLUEPRINT_CONSTRAINTS.originCityMax) {
    return `Origin city must be ${BLUEPRINT_CONSTRAINTS.originCityMin}–${BLUEPRINT_CONSTRAINTS.originCityMax} characters.`;
  }
  const dest = input.destinationCity.trim();
  if (dest.length < BLUEPRINT_CONSTRAINTS.destinationCityMin || dest.length > BLUEPRINT_CONSTRAINTS.destinationCityMax) {
    return `Destination city must be ${BLUEPRINT_CONSTRAINTS.destinationCityMin}–${BLUEPRINT_CONSTRAINTS.destinationCityMax} characters.`;
  }
  const hub = input.currentHub.trim();
  if (hub.length < BLUEPRINT_CONSTRAINTS.currentHubMin || hub.length > BLUEPRINT_CONSTRAINTS.currentHubMax) {
    return `Current transit hub must be ${BLUEPRINT_CONSTRAINTS.currentHubMin}–${BLUEPRINT_CONSTRAINTS.currentHubMax} characters.`;
  }
  if (!BLUEPRINT_CONSTRAINTS.datePattern.test(input.estimatedDeliveryDate.trim())) {
    return 'Estimated delivery date must use YYYY-MM-DD format.';
  }
  const note = input.initialNote.trim();
  if (note.length < BLUEPRINT_CONSTRAINTS.milestoneNoteMin || note.length > BLUEPRINT_CONSTRAINTS.milestoneNoteMax) {
    return `Milestone note must be ${BLUEPRINT_CONSTRAINTS.milestoneNoteMin}–${BLUEPRINT_CONSTRAINTS.milestoneNoteMax} characters.`;
  }
  const rName = input.recipientName.trim();
  if (rName.length < BLUEPRINT_CONSTRAINTS.recipientNameMin || rName.length > BLUEPRINT_CONSTRAINTS.recipientNameMax) {
    return `Recipient full name must be ${BLUEPRINT_CONSTRAINTS.recipientNameMin}–${BLUEPRINT_CONSTRAINTS.recipientNameMax} characters.`;
  }
  const rPhone = input.recipientPhone.trim();
  if (rPhone.length < BLUEPRINT_CONSTRAINTS.recipientPhoneMin || rPhone.length > BLUEPRINT_CONSTRAINTS.recipientPhoneMax) {
    return `Recipient phone must be ${BLUEPRINT_CONSTRAINTS.recipientPhoneMin}–${BLUEPRINT_CONSTRAINTS.recipientPhoneMax} characters.`;
  }
  const rEmail = input.recipientEmail.trim();
  if (rEmail.length < BLUEPRINT_CONSTRAINTS.recipientEmailMin || rEmail.length > BLUEPRINT_CONSTRAINTS.recipientEmailMax || !rEmail.includes('@')) {
    return 'Enter a valid recipient email address.';
  }
  const addr = input.streetAddress.trim();
  if (addr.length < BLUEPRINT_CONSTRAINTS.streetAddressMin || addr.length > BLUEPRINT_CONSTRAINTS.streetAddressMax) {
    return `Full street address must be ${BLUEPRINT_CONSTRAINTS.streetAddressMin}–${BLUEPRINT_CONSTRAINTS.streetAddressMax} characters.`;
  }
  if (input.internalDispatchNotes.trim().length > BLUEPRINT_CONSTRAINTS.internalNotesMax) {
    return `Internal dispatch notes cannot exceed ${BLUEPRINT_CONSTRAINTS.internalNotesMax} characters.`;
  }
  return null;
}

export function validatePrivateDetailsInput(input: {
  recipientName: string;
  recipientPhone: string;
  recipientEmail: string;
  streetAddress: string;
  internalDispatchNotes: string;
}): string | null {
  const rName = input.recipientName.trim();
  if (
    rName.length < BLUEPRINT_CONSTRAINTS.recipientNameMin ||
    rName.length > BLUEPRINT_CONSTRAINTS.recipientNameMax
  ) {
    return `Recipient full name must be ${BLUEPRINT_CONSTRAINTS.recipientNameMin}–${BLUEPRINT_CONSTRAINTS.recipientNameMax} characters.`;
  }
  const rPhone = input.recipientPhone.trim();
  if (
    rPhone.length < BLUEPRINT_CONSTRAINTS.recipientPhoneMin ||
    rPhone.length > BLUEPRINT_CONSTRAINTS.recipientPhoneMax
  ) {
    return `Recipient phone must be ${BLUEPRINT_CONSTRAINTS.recipientPhoneMin}–${BLUEPRINT_CONSTRAINTS.recipientPhoneMax} characters.`;
  }
  const rEmail = input.recipientEmail.trim();
  if (
    rEmail.length < BLUEPRINT_CONSTRAINTS.recipientEmailMin ||
    rEmail.length > BLUEPRINT_CONSTRAINTS.recipientEmailMax ||
    !rEmail.includes('@')
  ) {
    return 'Enter a valid recipient email address.';
  }
  const addr = input.streetAddress.trim();
  if (
    addr.length < BLUEPRINT_CONSTRAINTS.streetAddressMin ||
    addr.length > BLUEPRINT_CONSTRAINTS.streetAddressMax
  ) {
    return `Full street address must be ${BLUEPRINT_CONSTRAINTS.streetAddressMin}–${BLUEPRINT_CONSTRAINTS.streetAddressMax} characters.`;
  }
  if (input.internalDispatchNotes.trim().length > BLUEPRINT_CONSTRAINTS.internalNotesMax) {
    return `Internal dispatch notes cannot exceed ${BLUEPRINT_CONSTRAINTS.internalNotesMax} characters.`;
  }
  return null;
}

export function validateStaffMemberInput(input: {
  uid: string;
  email: string;
  displayName: string;
}): string | null {
  const uid = input.uid.trim();
  if (!uid || uid.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(uid)) {
    return 'Staff UID must be 1–128 alphanumeric, underscore, or hyphen characters.';
  }
  const email = input.email.trim();
  if (email.length < 5 || email.length > 120 || !email.includes('@')) {
    return 'Enter a valid staff email address (5–120 characters).';
  }
  const displayName = input.displayName.trim();
  if (displayName.length < 1 || displayName.length > 80) {
    return 'Staff display name must be 1–80 characters.';
  }
  return null;
}
