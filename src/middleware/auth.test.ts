import assert from 'node:assert/strict';
import test from 'node:test';
import type { DecodedIdToken } from 'firebase-admin/auth';
import {
  authorizeDecodedStaffToken,
  BOOTSTRAPPED_ADMIN_EMAIL,
  isBootstrappedAdminToken,
} from './auth.ts';
import type { AdminUserRecord } from '../utils/swiftroute.ts';

function makeToken(overrides: Partial<DecodedIdToken>): DecodedIdToken {
  return {
    aud: 'gen-lang-client-0524454164',
    auth_time: 1_700_000_000,
    exp: 1_900_000_000,
    firebase: { identities: {}, sign_in_provider: 'google.com' },
    iat: 1_700_000_000,
    iss: 'https://securetoken.google.com/gen-lang-client-0524454164',
    sub: 'dispatcher-uid-1',
    uid: 'dispatcher-uid-1',
    email: 'dispatcher@example.com',
    email_verified: true,
    ...overrides,
  };
}

function makeFakeStore(records: Record<string, AdminUserRecord>) {
  return {
    getStaffUserByUid(uid: string): AdminUserRecord | null {
      return records[uid] ?? null;
    },
    upsertStaffUser(input: {
      uid: string;
      email: string;
      displayName: string;
      role: 'super_admin' | 'dispatcher';
      active: boolean;
    }): AdminUserRecord {
      const next: AdminUserRecord = {
        uid: input.uid,
        email: input.email,
        displayName: input.displayName,
        role: input.role,
        active: input.active,
      };
      records[input.uid] = next;
      return next;
    },
  };
}

test('authorizeDecodedStaffToken rejects invalid UID, unverified email, and unknown users', () => {
  const store = makeFakeStore({});

  const badUid = authorizeDecodedStaffToken(makeToken({ uid: '../evil' }), store);
  assert.equal(badUid.ok, false);
  if (!badUid.ok) assert.equal(badUid.statusCode, 401);

  const unverified = authorizeDecodedStaffToken(makeToken({ email_verified: false }), store);
  assert.equal(unverified.ok, false);
  if (!unverified.ok) assert.equal(unverified.statusCode, 403);

  const unknown = authorizeDecodedStaffToken(makeToken({}), store);
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.statusCode, 403);
});

test('authorizeDecodedStaffToken blocks inactive staff and email mismatches, and prevents privilege escalation', () => {
  const store = makeFakeStore({
    'inactive-uid': {
      uid: 'inactive-uid',
      email: 'inactive@example.com',
      displayName: 'Former Dispatcher',
      role: 'dispatcher',
      active: false,
    },
    'escalated-db-uid': {
      uid: 'escalated-db-uid',
      email: 'staff@example.com',
      displayName: 'Dispatcher One',
      role: 'super_admin',
      active: true,
    },
  });

  const inactive = authorizeDecodedStaffToken(
    makeToken({ uid: 'inactive-uid', email: 'inactive@example.com' }),
    store,
  );
  assert.equal(inactive.ok, false);
  if (!inactive.ok) {
    assert.equal(inactive.statusCode, 403);
    assert.match(inactive.error, /inactive/i);
  }

  const mismatch = authorizeDecodedStaffToken(
    makeToken({ uid: 'escalated-db-uid', email: 'spoof@example.com' }),
    store,
  );
  assert.equal(mismatch.ok, false);
  if (!mismatch.ok) assert.equal(mismatch.statusCode, 403);

  // Even if DB row says super_admin, non-bootstrapped email must remain dispatcher
  const allowedDispatcher = authorizeDecodedStaffToken(
    makeToken({ uid: 'escalated-db-uid', email: 'staff@example.com' }),
    store,
  );
  assert.deepEqual(allowedDispatcher, {
    ok: true,
    isSuperAdmin: false,
    staffRole: 'dispatcher',
  });
});

test('authorizeDecodedStaffToken recognizes verified bootstrapped super admin only when email_verified is true', () => {
  const store = makeFakeStore({});

  const unverifiedSuper = makeToken({
    uid: 'super-uid',
    email: BOOTSTRAPPED_ADMIN_EMAIL,
    email_verified: false,
  });
  assert.equal(isBootstrappedAdminToken(unverifiedSuper), false);
  const rejected = authorizeDecodedStaffToken(unverifiedSuper, store);
  assert.equal(rejected.ok, false);

  const verifiedSuper = makeToken({
    uid: 'super-uid',
    email: BOOTSTRAPPED_ADMIN_EMAIL.toUpperCase(),
    email_verified: true,
    name: 'Lead Admin',
  });
  assert.equal(isBootstrappedAdminToken(verifiedSuper), true);
  const accepted = authorizeDecodedStaffToken(verifiedSuper, store);
  assert.deepEqual(accepted, {
    ok: true,
    isSuperAdmin: true,
    staffRole: 'super_admin',
  });
  assert.equal(store.getStaffUserByUid('super-uid')?.role, 'super_admin');
});
