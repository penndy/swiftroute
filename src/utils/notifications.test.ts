import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildNotificationSubscriptionId,
  formatAuthNotificationError,
  validateNotificationSubscriptionPayload,
} from './notifications.ts';

test('buildNotificationSubscriptionId generates deterministic <trackingId>_<uid> composite keys', () => {
  const id = buildNotificationSubscriptionId('sr-8x92k4m1p0', 'userUid_12345');
  assert.equal(id, 'SR8X92K4M1P0_userUid_12345');

  assert.throws(() => buildNotificationSubscriptionId('BAD', 'userUid_12345'));
  assert.throws(() => buildNotificationSubscriptionId('SR8X92K4M1P0', 'bad uid!'));
});

test('validateNotificationSubscriptionPayload enforces blueprint constraints', () => {
  const ok = validateNotificationSubscriptionPayload({
    subscriptionId: 'SR8X92K4M1P0_abc123UID',
    trackingId: 'SR8X92K4M1P0',
    displayTrackingId: 'SR-8X92K4M1P0',
    uid: 'abc123UID',
    email: 'customer@example.com',
    enabled: true,
  });
  assert.equal(ok, null);

  const badEmail = validateNotificationSubscriptionPayload({
    subscriptionId: 'SR8X92K4M1P0_abc123UID',
    trackingId: 'SR8X92K4M1P0',
    displayTrackingId: 'SR-8X92K4M1P0',
    uid: 'abc123UID',
    email: 'x',
    enabled: true,
  });
  assert.ok(badEmail);

  const mismatchedId = validateNotificationSubscriptionPayload({
    subscriptionId: 'SR8X92K4M1P0_otherUid',
    trackingId: 'SR8X92K4M1P0',
    displayTrackingId: 'SR-8X92K4M1P0',
    uid: 'abc123UID',
    email: 'customer@example.com',
    enabled: true,
  });
  assert.ok(mismatchedId);
});

test('formatAuthNotificationError returns user-friendly Firebase Auth error guidance', () => {
  assert.match(
    formatAuthNotificationError({ code: 'auth/popup-closed-by-user' }),
    /cancelled/i,
  );
  assert.match(
    formatAuthNotificationError({ code: 'auth/popup-blocked' }),
    /blocked/i,
  );
  assert.equal(
    formatAuthNotificationError(
      new Error(JSON.stringify({ error: 'Missing or insufficient permissions.' })),
    ),
    'Missing or insufficient permissions.',
  );
});
