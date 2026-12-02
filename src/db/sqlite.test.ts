import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AuthorizationError,
  IdempotencyConflictError,
  SwiftRouteSqlStore,
} from './sqlite.ts';
import { DEMO_TRACKING_ID } from '../utils/swiftroute.ts';

test('SwiftRouteSqlStore initializes schema, seeds demo parcel, and strips PII on public lookup', () => {
  const store = new SwiftRouteSqlStore(':memory:');
  try {
    const pub = store.getPublicShipmentById(DEMO_TRACKING_ID);
    assert.ok(pub);
    assert.equal(pub.trackingId, DEMO_TRACKING_ID);
    assert.equal(pub.displayTrackingId, 'SR-8X92K4M1P0');
    assert.equal('recipientName' in pub, false);
    assert.equal('streetAddress' in pub, false);
    assert.equal('recipientPhone' in pub, false);
    assert.equal('recipientEmail' in pub, false);
    assert.equal('internalDispatchNotes' in pub, false);
  } finally {
    store.close();
  }
});

test('SwiftRouteSqlStore creates shipment atomically, appends milestones, updates private PII, and logs audits', () => {
  const store = new SwiftRouteSqlStore(':memory:');
  try {
    const created = store.createShipmentWithDetails({
      trackingId: 'SR9K7M2P4Q8X',
      status: 'Order Created',
      originCity: 'Austin, TX',
      destinationCity: 'Boston, MA',
      currentHub: 'Austin Consolidation Hub, TX',
      estimatedDeliveryDate: '2026-12-05',
      serviceTier: 'SwiftRoute Express Air',
      initialNote: 'Manifest created in dispatch console.',
      recipientName: 'Taylor Bennett',
      recipientPhone: '+1 617 555 0182',
      recipientEmail: 'taylor@company.example',
      streetAddress: '200 Clarendon St, Suite 1400, Boston, MA 02116',
      internalDispatchNotes: 'Loading bay B, signature required.',
      actorUid: 'staff-uid-1',
      actorEmail: 'ops@swiftroutelogistics.example',
    });

    assert.equal(created.trackingId, 'SR9K7M2P4Q8X');
    assert.equal(created.milestones.length, 1);

    // Public lookup never includes PII
    const pub = store.getPublicShipmentById('SR-9K7M2P4Q8X');
    assert.ok(pub);
    assert.equal('recipientName' in pub, false);
    assert.equal('streetAddress' in pub, false);

    // Non-creator non-superadmin cannot read PII
    const deniedPriv = store.getPrivateDetailsForStaff('SR9K7M2P4Q8X', 'other-uid', false);
    assert.equal(deniedPriv, null);

    // Creator or superadmin can read PII
    const allowedPriv = store.getPrivateDetailsForStaff('SR9K7M2P4Q8X', 'staff-uid-1', false);
    assert.ok(allowedPriv);
    assert.equal(allowedPriv.recipientName, 'Taylor Bennett');
    assert.equal(allowedPriv.streetAddress, '200 Clarendon St, Suite 1400, Boston, MA 02116');

    // Append milestone
    const updated = store.appendMilestone({
      trackingId: 'SR9K7M2P4Q8X',
      status: 'In Transit at Hub',
      currentHub: 'Memphis Air Sort Hub, TN',
      estimatedDeliveryDate: '2026-12-05',
      note: 'Cleared automated air hub sortation.',
      actorUid: 'staff-uid-1',
      actorEmail: 'ops@swiftroutelogistics.example',
    });
    assert.ok(updated);
    assert.equal(updated.status, 'In Transit at Hub');
    assert.equal(updated.milestones.length, 2);

    // Parameterized lookup blocks SQL injection attempts safely
    assert.equal(store.getPublicShipmentById("' OR 1=1 --"), null);

    const audits = store.listAuditLogs(10);
    assert.equal(audits.length, 2);
    assert.equal(audits[0].action, 'APPEND_MILESTONE');
    assert.equal(audits[1].action, 'CREATE_SHIPMENT');

    // Health ping & actor-scoped / shipment-scoped audit queries
    assert.equal(store.ping(), true);
    assert.equal(store.listAuditLogsForActor('staff-uid-1', 10).length, 2);
    assert.equal(store.listAuditLogsForActor('other-uid', 10).length, 0);
    assert.equal(store.listAuditLogsForShipment('SR9K7M2P4Q8X', 'staff-uid-1', false, 10).length, 2);
    assert.equal(store.listAuditLogsForShipment('SR9K7M2P4Q8X', 'super-uid', true, 10).length, 2);
    assert.throws(
      () => store.listAuditLogsForShipment('SR9K7M2P4Q8X', 'other-uid', false, 10),
      AuthorizationError,
    );
    assert.deepEqual(store.listAuditLogsForShipment('INVALID', 'staff-uid-1', true, 10), []);

    // Rejects invalid private PII updates & invalid staff records
    assert.throws(() =>
      store.updatePrivateDetails({
        trackingId: 'SR9K7M2P4Q8X',
        recipientName: 'X',
        recipientPhone: '123',
        recipientEmail: 'invalid',
        streetAddress: 'ab',
        internalDispatchNotes: '',
        actorUid: 'staff-uid-1',
        actorEmail: 'ops@swiftroutelogistics.example',
      }),
    );
    assert.throws(() =>
      store.upsertStaffUser({
        uid: 'bad uid!',
        email: 'bad',
        displayName: '',
        role: 'dispatcher',
        active: true,
      }),
    );
  } finally {
    store.close();
  }
});

test('SwiftRouteSqlStore enforces idempotency across retries and reconciles Firestore snapshots safely', () => {
  const store = new SwiftRouteSqlStore(':memory:');
  try {
    const createPayload = {
      trackingId: 'SR4455AABBCC',
      status: 'Order Created' as const,
      originCity: 'Denver, CO',
      destinationCity: 'Chicago, IL',
      currentHub: 'Denver Hub, CO',
      estimatedDeliveryDate: '2026-12-10',
      serviceTier: 'SwiftRoute Priority Ground' as const,
      initialNote: 'Manifest generated.',
      milestoneId: 'ms-fixed-1',
      timestampIso: '2026-11-26T10:00:00.000Z',
      recipientName: 'Jordan Vance',
      recipientPhone: '+1 312 555 0100',
      recipientEmail: 'jordan@example.com',
      streetAddress: '100 N Wacker Dr, Chicago, IL 60606',
      internalDispatchNotes: 'Ring dock bell',
      actorUid: 'dispatcher-1',
      actorEmail: 'dispatcher1@example.com',
      idempotencyKey: 'create-idem-1',
    };

    const firstCreate = store.createShipmentWithDetails(createPayload);
    const secondCreate = store.createShipmentWithDetails(createPayload);
    assert.equal(firstCreate.trackingId, secondCreate.trackingId);
    assert.equal(secondCreate.milestones[0].id, 'ms-fixed-1');
    assert.equal(store.listAuditLogs(10).length, 1);

    // Reusing key with mismatched payload fails with IdempotencyConflictError
    assert.throws(
      () =>
        store.createShipmentWithDetails({
          ...createPayload,
          originCity: 'Miami, FL',
        }),
      IdempotencyConflictError,
    );

    // Retrying milestone append with same key or milestoneId never duplicates milestones or audit entries
    const milestonePayload = {
      trackingId: 'SR4455AABBCC',
      status: 'Picked Up' as const,
      currentHub: 'Omaha Sort Facility, NE',
      estimatedDeliveryDate: '2026-12-10',
      note: 'Departed west terminal.',
      milestoneId: 'ms-fixed-2',
      timestampIso: '2026-11-26T12:00:00.000Z',
      actorUid: 'dispatcher-1',
      actorEmail: 'dispatcher1@example.com',
      idempotencyKey: 'ms-idem-2',
    };
    const m1 = store.appendMilestone(milestonePayload);
    const m2 = store.appendMilestone(milestonePayload);
    assert.equal(m1?.milestones.length, 2);
    assert.equal(m2?.milestones.length, 2);
    assert.equal(store.listAuditLogs(10).length, 2);

    // Reconcile new shipment created in Firestore while backend was temporarily unreachable
    const reconciled = store.reconcileShipmentFromSnapshot({
      trackingId: 'SR7788DDEEFF',
      status: 'In Transit at Hub',
      originCity: 'Newark, NJ',
      destinationCity: 'Atlanta, GA',
      currentHub: 'Richmond Linehaul Hub, VA',
      estimatedDeliveryDate: '2026-12-11',
      serviceTier: 'SwiftRoute Commercial Freight',
      milestones: [
        {
          id: 'ms-rec-2',
          status: 'In Transit at Hub',
          hubCity: 'Richmond Linehaul Hub, VA',
          note: 'Arrived south hub.',
          timestampIso: '2026-11-26T14:00:00.000Z',
        },
        {
          id: 'ms-rec-1',
          status: 'Order Created',
          hubCity: 'Newark, NJ',
          note: 'Manifest created.',
          timestampIso: '2026-11-26T09:00:00.000Z',
        },
      ],
      privateDetails: {
        recipientName: 'Morgan Reid',
        recipientPhone: '+1 404 555 0177',
        recipientEmail: 'morgan@example.com',
        streetAddress: '400 Peachtree St, Atlanta, GA 30308',
        internalDispatchNotes: 'Forklift available',
      },
      actorUid: 'dispatcher-1',
      actorEmail: 'dispatcher1@example.com',
      isSuperAdmin: false,
      idempotencyKey: 'reconcile-idem-1',
    });
    assert.equal(reconciled.shipment.milestones.length, 2);
    assert.equal(reconciled.privateDetails?.recipientName, 'Morgan Reid');

    // Cross-dispatcher reconciliation overwrite is blocked with AuthorizationError
    assert.throws(
      () =>
        store.reconcileShipmentFromSnapshot({
          trackingId: 'SR7788DDEEFF',
          status: 'Delivered',
          originCity: 'Newark, NJ',
          destinationCity: 'Atlanta, GA',
          currentHub: 'Atlanta Dock, GA',
          estimatedDeliveryDate: '2026-12-11',
          serviceTier: 'SwiftRoute Commercial Freight',
          milestones: [
            {
              id: 'ms-rec-3',
              status: 'Delivered',
              hubCity: 'Atlanta Dock, GA',
              note: 'Signed.',
              timestampIso: '2026-11-26T16:00:00.000Z',
            },
          ],
          actorUid: 'other-dispatcher',
          actorEmail: 'other@example.com',
          isSuperAdmin: false,
        }),
      AuthorizationError,
    );
  } finally {
    store.close();
  }
});

test('SwiftRouteSqlStore reconciles idempotently without optional milestone fields, prunes stale keys, and flags staff email collisions', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swiftroute-sqlite-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const store = new SwiftRouteSqlStore(dbPath);
  try {
    const omittedFieldsSnapshot = {
      trackingId: 'SR9988CCDDEE',
      status: 'Order Created' as const,
      originCity: 'Portland, OR',
      destinationCity: 'Phoenix, AZ',
      currentHub: 'Portland Consolidation Hub, OR',
      estimatedDeliveryDate: '2026-12-18',
      serviceTier: 'SwiftRoute Priority Ground' as const,
      milestones: [
        {
          status: 'Order Created' as const,
          hubCity: 'Portland Consolidation Hub, OR',
          note: 'Manifest queued without client ID or timestamp.',
        },
      ],
      actorUid: 'dispatcher-1',
      actorEmail: 'dispatcher1@example.com',
      isSuperAdmin: false,
      idempotencyKey: 'reconcile-omitted-fields-1',
    };

    const first = store.reconcileShipmentFromSnapshot(omittedFieldsSnapshot);
    const replay = store.reconcileShipmentFromSnapshot(omittedFieldsSnapshot);
    assert.equal(replay.shipment.trackingId, first.shipment.trackingId);
    assert.equal(replay.shipment.milestones[0].id, first.shipment.milestones[0].id);
    assert.equal(store.listAuditLogs(10).length, 1);

    assert.throws(
      () =>
        store.reconcileShipmentFromSnapshot({
          ...omittedFieldsSnapshot,
          currentHub: 'Changed Hub',
        }),
      IdempotencyConflictError,
    );

    // Staff email uniqueness collision throws explicit duplicate message
    store.upsertStaffUser({
      uid: 'staff-uid-alpha',
      email: 'shared.ops@example.com',
      displayName: 'Alpha Staff',
      role: 'dispatcher',
      active: true,
    });
    assert.throws(
      () =>
        store.upsertStaffUser({
          uid: 'staff-uid-beta',
          email: 'shared.ops@example.com',
          displayName: 'Beta Staff',
          role: 'dispatcher',
          active: true,
        }),
      /already exists/i,
    );

    store.close();

    // Seed an expired (>7d old) idempotency record and confirm next write prunes it
    const rawDb = new DatabaseSync(dbPath);
    const expiredIso = new Date(Date.now() - 8 * 86_400_000).toISOString();
    rawDb
      .prepare(
        `INSERT INTO sync_idempotency_keys (
          idempotency_key, operation, tracking_id, actor_uid, payload_hash, status_code, response_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'stale-key-8d',
        'CREATE_SHIPMENT',
        'SR9988CCDDEE',
        'dispatcher-1',
        'deadbeef',
        201,
        '{}',
        expiredIso,
      );
    rawDb.close();

    const reopened = new SwiftRouteSqlStore(dbPath);
    try {
      reopened.appendMilestone({
        trackingId: 'SR9988CCDDEE',
        status: 'Picked Up',
        currentHub: 'Eugene Sort Hub, OR',
        estimatedDeliveryDate: '2026-12-18',
        note: 'Departed southbound.',
        actorUid: 'dispatcher-1',
        actorEmail: 'dispatcher1@example.com',
        idempotencyKey: 'fresh-prune-trigger',
      });
    } finally {
      reopened.close();
    }

    const inspectDb = new DatabaseSync(dbPath);
    const staleRow = inspectDb
      .prepare('SELECT idempotency_key FROM sync_idempotency_keys WHERE idempotency_key = ?')
      .get('stale-key-8d');
    const freshRow = inspectDb
      .prepare('SELECT idempotency_key FROM sync_idempotency_keys WHERE idempotency_key = ?')
      .get('fresh-prune-trigger');
    inspectDb.close();

    assert.equal(staleRow, undefined);
    assert.ok(freshRow);
  } finally {
    try {
      store.close();
    } catch {
      // already closed
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
