import {
  BLUEPRINT_CONSTRAINTS,
  formatTrackingId,
  isValidTrackingId,
  normalizeTrackingId,
} from './swiftroute.ts';

// Synchronized verbatim with firebase-blueprint.json & firestore.rules
export const NOTIFICATION_BLUEPRINT = {
  subscriptionIdPattern: /^[A-Z0-9]{12}_[a-zA-Z0-9_-]+$/,
  subscriptionIdMin: 14,
  subscriptionIdMax: 128,
  uidPattern: /^[a-zA-Z0-9_-]+$/,
  uidMin: 1,
  uidMax: 128,
  emailMin: 5,
  emailMax: 120,
} as const;

export interface NotificationSubscriptionInput {
  subscriptionId: string;
  trackingId: string;
  displayTrackingId: string;
  uid: string;
  email: string;
  enabled: boolean;
}

export function buildNotificationSubscriptionId(
  rawTrackingId: string,
  uid: string,
): string {
  const canonicalTrackingId = normalizeTrackingId(rawTrackingId);
  if (!isValidTrackingId(canonicalTrackingId)) {
    throw new Error('Tracking ID must be exactly 12 uppercase alphanumeric characters.');
  }

  const trimmedUid = uid.trim();
  if (
    !NOTIFICATION_BLUEPRINT.uidPattern.test(trimmedUid) ||
    trimmedUid.length < NOTIFICATION_BLUEPRINT.uidMin ||
    trimmedUid.length > NOTIFICATION_BLUEPRINT.uidMax
  ) {
    throw new Error('Invalid Firebase Auth UID.');
  }

  const composite = `${canonicalTrackingId}_${trimmedUid}`;
  if (
    composite.length < NOTIFICATION_BLUEPRINT.subscriptionIdMin ||
    composite.length > NOTIFICATION_BLUEPRINT.subscriptionIdMax ||
    !NOTIFICATION_BLUEPRINT.subscriptionIdPattern.test(composite)
  ) {
    throw new Error('Composite subscription ID exceeds blueprint constraints.');
  }

  return composite;
}

export function validateNotificationSubscriptionPayload(
  input: NotificationSubscriptionInput,
): string | null {
  const expectedId = `${normalizeTrackingId(input.trackingId)}_${input.uid.trim()}`;
  if (
    input.subscriptionId !== expectedId ||
    !NOTIFICATION_BLUEPRINT.subscriptionIdPattern.test(input.subscriptionId) ||
    input.subscriptionId.length < NOTIFICATION_BLUEPRINT.subscriptionIdMin ||
    input.subscriptionId.length > NOTIFICATION_BLUEPRINT.subscriptionIdMax
  ) {
    return 'Subscription ID format does not match the tracking ID and signed-in user.';
  }

  if (!isValidTrackingId(input.trackingId)) {
    return 'Tracking ID must be exactly 12 uppercase alphanumeric characters.';
  }

  const expectedDisplay = formatTrackingId(input.trackingId);
  if (
    !BLUEPRINT_CONSTRAINTS.displayTrackingIdPattern.test(input.displayTrackingId) ||
    input.displayTrackingId.length < 12 ||
    input.displayTrackingId.length > 14 ||
    (input.displayTrackingId !== expectedDisplay &&
      input.displayTrackingId !== normalizeTrackingId(input.trackingId))
  ) {
    return 'Display tracking ID does not match the canonical tracking ID.';
  }

  const trimmedEmail = input.email.trim();
  if (
    trimmedEmail.length < NOTIFICATION_BLUEPRINT.emailMin ||
    trimmedEmail.length > NOTIFICATION_BLUEPRINT.emailMax ||
    !trimmedEmail.includes('@')
  ) {
    return 'A verified account email address is required for notifications.';
  }

  if (typeof input.enabled !== 'boolean') {
    return 'Notification preference must be a boolean.';
  }

  return null;
}

export function formatAuthNotificationError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';

  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Google sign-in was cancelled before enabling Email Notifications.';
    case 'auth/popup-blocked':
      return 'Sign-in popup was blocked by your browser. Allow popups for this site and try again.';
    case 'auth/unauthorized-domain':
      return 'This domain is not yet authorized in Firebase Authentication settings.';
    case 'auth/network-request-failed':
      return 'Network error while signing in with Google. Check your connection and try again.';
    default: {
      if (error instanceof Error && error.message.trim()) {
        const raw = error.message.trim();
        if (raw.startsWith('{')) {
          try {
            const parsed = JSON.parse(raw) as { error?: string };
            if (typeof parsed?.error === 'string' && parsed.error.trim()) {
              return parsed.error.trim();
            }
          } catch {
            // Fall through to raw message
          }
        }
        return raw;
      }
      return 'Unable to update Email Notifications right now.';
    }
  }
}
