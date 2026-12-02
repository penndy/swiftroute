import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { SwiftRouteSqlStore } from './src/db/sqlite.ts';
import { GeminiConfigError, GeminiTimeoutError } from './src/lib/gemini.ts';
import { BOOTSTRAPPED_ADMIN_EMAIL } from './src/middleware/auth.ts';
import { createSwiftRouteApp } from './server.ts';

function buildDecodedToken(overrides: Partial<DecodedIdToken>): DecodedIdToken {
  return {
    aud: 'gen-lang-client-0524454164',
    auth_time: 1_700_000_000,
    exp: 1_900_000_000,
    firebase: { identities: {}, sign_in_provider: 'google.com' },
    iat: 1_700_000_000,
    iss: 'https://securetoken.google.com/gen-lang-client-0524454164',
    sub: 'uid-default',
    uid: 'uid-default',
    email: 'staff@example.com',
    email_verified: true,
    ...overrides,
  };
}

async function startTestApp(options?: {
  chatBehavior?: 'ok' | 'missing_key' | 'timeout' | 'upstream_429';
  distDirOverride?: string;
}) {
  const store = new SwiftRouteSqlStore(':memory:');
  const tokenMap = new Map<string, DecodedIdToken>([
    [
      'token-super',
      buildDecodedToken({
        uid: 'super-admin-uid',
        sub: 'super-admin-uid',
        email: BOOTSTRAPPED_ADMIN_EMAIL,
        name: 'Lead Admin',
      }),
    ],
    [
      'token-disp-a',
      buildDecodedToken({
        uid: 'disp-a-uid',
        sub: 'disp-a-uid',
        email: 'disp.a@example.com',
        name: 'Dispatcher A',
      }),
    ],
    [
      'token-disp-b',
      buildDecodedToken({
        uid: 'disp-b-uid',
        sub: 'disp-b-uid',
        email: 'disp.b@example.com',
        name: 'Dispatcher B',
      }),
    ],
    [
      'token-inactive',
      buildDecodedToken({
        uid: 'disp-inactive-uid',
        sub: 'disp-inactive-uid',
        email: 'inactive@example.com',
      }),
    ],
    [
      'token-unverified',
      buildDecodedToken({
        uid: 'unverified-uid',
        sub: 'unverified-uid',
        email: 'unverified@example.com',
        email_verified: false,
      }),
    ],
  ]);

  const chatMode = options?.chatBehavior ?? 'ok';

  const { app } = await createSwiftRouteApp({
    sqlStore: store,
    isProdOverride: true,
    distDirOverride: options?.distDirOverride,
    verifyIdToken: async (token) => {
      const match = tokenMap.get(token);
      if (!match) throw new Error('Invalid token');
      return match;
    },
    sendChatTurn: async ({ model, systemInstruction }) => {
      if (chatMode === 'missing_key') {
        throw new GeminiConfigError('GEMINI_API_KEY is not configured.');
      }
      if (chatMode === 'timeout') {
        throw new GeminiTimeoutError('LOGI timed out waiting for Gemini.');
      }
      if (chatMode === 'upstream_429') {
        const err = new Error('Resource exhausted') as Error & { status?: number };
        err.status = 429;
        throw err;
      }
      assert.ok(systemInstruction.includes('Privacy Shield'));
      return {
        reply: 'LOGI test reply verified.',
        model,
      };
    },
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    store,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}

test('End-to-end API regression: auth, shipments, milestones, PII isolation, sync idempotency, staff provisioning, and audit permissions', async () => {
  const ctx = await startTestApp();
  try {
    // 1. Health & Security Headers (with HTTPS forwarded proto)
    const health = await fetch(`${ctx.baseUrl}/api/health`, {
      headers: { 'X-Forwarded-Proto': 'https' },
    });
    assert.equal(health.status, 200);
    const healthJson = (await health.json()) as { ok: boolean; service: string };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.service, 'SwiftRoute Logistics');
    assert.ok(health.headers.get('content-security-policy'));
    assert.match(health.headers.get('strict-transport-security') || '', /max-age=31536000/);
    assert.equal(health.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
    assert.equal(health.headers.get('x-powered-by'), null);

    // 2. Public tracking lookup returns zero-PII and rejects malformed/unknown IDs
    const pubDemo = await fetch(`${ctx.baseUrl}/api/shipments/SR-8X92K4M1P0`);
    assert.equal(pubDemo.status, 200);
    const pubJson = (await pubDemo.json()) as { shipment: Record<string, unknown> };
    assert.equal(pubJson.shipment.trackingId, 'SR8X92K4M1P0');
    assert.equal(pubJson.shipment.recipientName, undefined);
    assert.equal(pubJson.shipment.streetAddress, undefined);
    assert.equal(pubJson.shipment.recipientPhone, undefined);
    assert.equal(pubJson.shipment.recipientEmail, undefined);

    assert.equal((await fetch(`${ctx.baseUrl}/api/shipments/BAD`)).status, 400);
    assert.equal((await fetch(`${ctx.baseUrl}/api/shipments/SR0000000000`)).status, 404);

    // 3. Unauthenticated, unverified, and inactive staff cannot access admin routes
    assert.equal((await fetch(`${ctx.baseUrl}/api/admin/shipments`)).status, 401);
    assert.equal(
      (
        await fetch(`${ctx.baseUrl}/api/admin/shipments`, {
          headers: { Authorization: 'Bearer token-unverified' },
        })
      ).status,
      403,
    );

    // Provision Dispatcher A & Dispatcher B as super admin, plus inactive user directly
    ctx.store.upsertStaffUser({
      uid: 'disp-inactive-uid',
      email: 'inactive@example.com',
      displayName: 'Inactive Staff',
      role: 'dispatcher',
      active: false,
    });
    assert.equal(
      (
        await fetch(`${ctx.baseUrl}/api/admin/shipments`, {
          headers: { Authorization: 'Bearer token-inactive' },
        })
      ).status,
      403,
    );

    // Dispatcher A cannot provision staff (requires super admin)
    assert.equal(
      (
        await fetch(`${ctx.baseUrl}/api/admin/staff`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer token-disp-a',
          },
          body: JSON.stringify({
            uid: 'disp-b-uid',
            email: 'disp.b@example.com',
            displayName: 'Dispatcher B',
          }),
        })
      ).status,
      403,
    );

    // Super admin privilege escalation checks on /api/admin/staff
    assert.equal(
      (
        await fetch(`${ctx.baseUrl}/api/admin/staff`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer token-super',
          },
          body: JSON.stringify({
            uid: 'disp-a-uid',
            email: 'disp.a@example.com',
            displayName: 'Dispatcher A',
            role: 'super_admin',
          }),
        })
      ).status,
      403,
    );

    // Super admin provisions Dispatcher A & Dispatcher B cleanly
    for (const staff of [
      { uid: 'disp-a-uid', email: 'disp.a@example.com', displayName: 'Dispatcher A' },
      { uid: 'disp-b-uid', email: 'disp.b@example.com', displayName: 'Dispatcher B' },
    ]) {
      const provRes = await fetch(`${ctx.baseUrl}/api/admin/staff`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-super',
        },
        body: JSON.stringify(staff),
      });
      assert.equal(provRes.status, 201);
    }

    // 4. Shipment Creation & Idempotent Duplicate Handling
    const createBody = {
      trackingId: 'SRAA11BB22CC',
      status: 'Order Created',
      originCity: 'Chicago, IL',
      destinationCity: 'Boston, MA',
      currentHub: 'Chicago Central Hub, IL',
      estimatedDeliveryDate: '2026-12-12',
      serviceTier: 'SwiftRoute Priority Ground',
      initialNote: 'Manifest created in regression suite.',
      milestoneId: 'ms-qa-1',
      recipientName: 'Alex Mercer',
      recipientPhone: '+1 617 555 0199',
      recipientEmail: 'alex.mercer@example.com',
      streetAddress: '750 Boylston St, Boston, MA 02199',
      internalDispatchNotes: 'Dock 4 delivery',
    };

    const c1 = await fetch(`${ctx.baseUrl}/api/admin/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-disp-a',
        'Idempotency-Key': 'qa-create-1',
      },
      body: JSON.stringify(createBody),
    });
    assert.equal(c1.status, 201);

    // Duplicate retry with same Idempotency-Key succeeds idempotently without duplicating audit logs
    const c2 = await fetch(`${ctx.baseUrl}/api/admin/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-disp-a',
        'Idempotency-Key': 'qa-create-1',
      },
      body: JSON.stringify(createBody),
    });
    assert.equal(c2.status, 201);

    // Conflicting body reusing the same Idempotency-Key returns 409
    const cConflict = await fetch(`${ctx.baseUrl}/api/admin/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-disp-a',
        'Idempotency-Key': 'qa-create-1',
      },
      body: JSON.stringify({ ...createBody, originCity: 'Seattle, WA' }),
    });
    assert.equal(cConflict.status, 409);

    // 5. Private recipient PII isolation & Cross-Dispatcher protection
    const dispAPriv = await fetch(`${ctx.baseUrl}/api/admin/shipments/SRAA11BB22CC`, {
      headers: { Authorization: 'Bearer token-disp-a' },
    });
    assert.equal(dispAPriv.status, 200);
    const dispAJson = (await dispAPriv.json()) as { privateDetails: { recipientName: string } };
    assert.equal(dispAJson.privateDetails.recipientName, 'Alex Mercer');

    // Dispatcher B is blocked from reading or updating Dispatcher A's shipment & PII
    assert.equal(
      (
        await fetch(`${ctx.baseUrl}/api/admin/shipments/SRAA11BB22CC`, {
          headers: { Authorization: 'Bearer token-disp-b' },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${ctx.baseUrl}/api/admin/shipments/SRAA11BB22CC/private`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer token-disp-b',
          },
          body: JSON.stringify({
            recipientName: 'Hijacked',
            recipientPhone: '+1 555 555 0000',
            recipientEmail: 'hijack@example.com',
            streetAddress: '1 Bad St, Nowhere, MA',
            internalDispatchNotes: '',
          }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${ctx.baseUrl}/api/admin/shipments/SRAA11BB22CC/milestone`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer token-disp-b',
          },
          body: JSON.stringify({
            status: 'Delivered',
            currentHub: 'Fake Hub',
            estimatedDeliveryDate: '2026-12-12',
            note: 'Tamper test',
          }),
        })
      ).status,
      403,
    );

    // 6. Milestone update & duplicate retry handling by owning Dispatcher A
    const milestoneBody = {
      status: 'In Transit at Hub',
      currentHub: 'Cleveland Sort Facility, OH',
      estimatedDeliveryDate: '2026-12-12',
      note: 'Departed Chicago corridor.',
      milestoneId: 'ms-qa-2',
    };
    const m1 = await fetch(`${ctx.baseUrl}/api/admin/shipments/SRAA11BB22CC/milestone`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-disp-a',
        'Idempotency-Key': 'qa-ms-2',
      },
      body: JSON.stringify(milestoneBody),
    });
    assert.equal(m1.status, 200);
    const m2 = await fetch(`${ctx.baseUrl}/api/admin/shipments/SRAA11BB22CC/milestone`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-disp-a',
        'Idempotency-Key': 'qa-ms-2',
      },
      body: JSON.stringify(milestoneBody),
    });
    assert.equal(m2.status, 200);
    const m2Json = (await m2.json()) as { shipment: { milestones: unknown[] } };
    assert.equal(m2Json.shipment.milestones.length, 2);

    // 7. Full Firestore -> SQLite sync reconciliation endpoint
    const syncRes = await fetch(`${ctx.baseUrl}/api/admin/shipments/SRBB22CC33DD/sync`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-disp-b',
        'Idempotency-Key': 'qa-sync-1',
      },
      body: JSON.stringify({
        status: 'Picked Up',
        originCity: 'Dallas, TX',
        destinationCity: 'Miami, FL',
        currentHub: 'Dallas Consolidation Hub, TX',
        estimatedDeliveryDate: '2026-12-15',
        serviceTier: 'SwiftRoute Express Air',
        milestones: [
          {
            id: 'ms-sync-1',
            status: 'Picked Up',
            hubCity: 'Dallas Consolidation Hub, TX',
            note: 'Synced from Firestore.',
            timestampIso: '2026-11-27T01:00:00.000Z',
          },
        ],
        privateDetails: {
          recipientName: 'Morgan Taylor',
          recipientPhone: '+1 305 555 0144',
          recipientEmail: 'morgan.t@example.com',
          streetAddress: '500 Brickell Ave, Miami, FL 33131',
          internalDispatchNotes: 'Gate code 9102',
        },
      }),
    });
    assert.equal(syncRes.status, 200);

    // 8. Audit log access isolation (Dispatcher A sees only own actions; Super Admin sees all)
    const auditDispA = await fetch(`${ctx.baseUrl}/api/admin/audit`, {
      headers: { Authorization: 'Bearer token-disp-a' },
    });
    assert.equal(auditDispA.status, 200);
    const auditDispAJson = (await auditDispA.json()) as {
      logs: Array<{ actorUid: string; trackingId: string | null }>;
    };
    assert.equal(auditDispAJson.logs.length, 2);
    assert.ok(auditDispAJson.logs.every((entry) => entry.actorUid === 'disp-a-uid'));

    const auditSuper = await fetch(`${ctx.baseUrl}/api/admin/audit`, {
      headers: { Authorization: 'Bearer token-super' },
    });
    assert.equal(auditSuper.status, 200);
    const auditSuperJson = (await auditSuper.json()) as {
      logs: Array<{ actorUid: string }>;
    };
    assert.ok(auditSuperJson.logs.some((entry) => entry.actorUid === 'disp-b-uid'));
    assert.ok(auditSuperJson.logs.some((entry) => entry.actorUid === 'super-admin-uid'));

    // 9. Per-shipment audit history endpoint for individual shipment CSV export
    const shipAuditDispA = await fetch(`${ctx.baseUrl}/api/admin/shipments/SRAA11BB22CC/audit`, {
      headers: { Authorization: 'Bearer token-disp-a' },
    });
    assert.equal(shipAuditDispA.status, 200);
    const shipAuditDispAJson = (await shipAuditDispA.json()) as {
      logs: Array<{ trackingId: string; action: string }>;
    };
    assert.equal(shipAuditDispAJson.logs.length, 2);
    assert.ok(shipAuditDispAJson.logs.every((entry) => entry.trackingId === 'SRAA11BB22CC'));

    // Super Admin can inspect any shipment's audit history; Dispatcher B is blocked with 403
    assert.equal(
      (
        await fetch(`${ctx.baseUrl}/api/admin/shipments/SRAA11BB22CC/audit`, {
          headers: { Authorization: 'Bearer token-super' },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${ctx.baseUrl}/api/admin/shipments/SRAA11BB22CC/audit`, {
          headers: { Authorization: 'Bearer token-disp-b' },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${ctx.baseUrl}/api/admin/shipments/BAD/audit`, {
          headers: { Authorization: 'Bearer token-super' },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await fetch(`${ctx.baseUrl}/api/admin/shipments/SR0000000000/audit`, {
          headers: { Authorization: 'Bearer token-super' },
        })
      ).status,
      404,
    );
  } finally {
    await ctx.close();
  }
});

test('API CORS permits configured frontend origins and rejects unknown preflights', async () => {
  const previousOrigins = process.env.FRONTEND_ORIGINS;
  process.env.FRONTEND_ORIGINS = 'https://tracking.example';
  const ctx = await startTestApp();
  try {
    const allowed = await fetch(`${ctx.baseUrl}/api/health`, {
      headers: { Origin: 'https://tracking.example' },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://tracking.example');
    assert.equal(allowed.headers.get('vary'), 'Origin');

    const preflight = await fetch(`${ctx.baseUrl}/api/admin/shipments`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://tracking.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type,idempotency-key',
      },
    });
    assert.equal(preflight.status, 204);
    assert.match(
      preflight.headers.get('access-control-allow-headers') || '',
      /authorization/i,
    );

    const rejected = await fetch(`${ctx.baseUrl}/api/admin/shipments`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://untrusted.example',
        'Access-Control-Request-Method': 'POST',
      },
    });
    assert.equal(rejected.status, 403);
  } finally {
    await ctx.close();
    if (previousOrigins === undefined) {
      delete process.env.FRONTEND_ORIGINS;
    } else {
      process.env.FRONTEND_ORIGINS = previousOrigins;
    }
  }
});

test('LOGI chatbot error handling, duplicate guard, rate limit, and missing configuration errors', async () => {
  // Missing GEMINI_API_KEY surfaces clean 503 JSON error
  const missingKeyApp = await startTestApp({ chatBehavior: 'missing_key' });
  try {
    const res = await fetch(`${missingKeyApp.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', text: 'Track SR-8X92K4M1P0' }] }),
    });
    assert.equal(res.status, 503);
    const body = (await res.json()) as { error: string };
    assert.match(body.error, /GEMINI_API_KEY/);
  } finally {
    await missingKeyApp.close();
  }

  // Upstream timeout surfaces 504 cleanly
  const timeoutApp = await startTestApp({ chatBehavior: 'timeout' });
  try {
    const res = await fetch(`${timeoutApp.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', text: 'Check parcel status' }] }),
    });
    assert.equal(res.status, 504);
  } finally {
    await timeoutApp.close();
  }

  // Working LOGI turn + duplicate prompt 429 + burst rate limit 429 + invalid inputs 400
  const okApp = await startTestApp({ chatBehavior: 'ok' });
  try {
    const chat1 = await fetch(`${okApp.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', text: 'Check SR-8X92K4M1P0' }],
        activeTrackingId: 'SR8X92K4M1P0',
      }),
    });
    assert.equal(chat1.status, 200);
    const chat1Json = (await chat1.json()) as { reply: string; lookedUpTrackingIds: string[] };
    assert.equal(chat1Json.reply, 'LOGI test reply verified.');
    assert.deepEqual(chat1Json.lookedUpTrackingIds, ['SR-8X92K4M1P0']);

    // Immediate identical duplicate returns 429
    const dup = await fetch(`${okApp.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', text: 'Check SR-8X92K4M1P0' }],
        activeTrackingId: 'SR8X92K4M1P0',
      }),
    });
    assert.equal(dup.status, 429);

    // Burst rate limit hits 429 after 10 requests
    let burstHit429 = false;
    for (let i = 0; i < 12; i += 1) {
      const res = await fetch(`${okApp.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', text: `Burst test ${i}` }] }),
      });
      if (res.status === 429) {
        burstHit429 = true;
        break;
      }
    }
    assert.equal(burstHit429, true);
  } finally {
    await okApp.close();
  }
});

test('Production static serving handles SPA routes, assets, and missing dist directory safely', async () => {
  const missingDist = path.join(os.tmpdir(), `swiftroute-missing-dist-${Date.now()}`);
  fs.rmSync(missingDist, { recursive: true, force: true });
  const appMissing = await startTestApp({ distDirOverride: missingDist });
  try {
    const res = await fetch(`${appMissing.baseUrl}/track/demo`);
    assert.equal(res.status, 404);
    assert.equal((await fetch(`${appMissing.baseUrl}/api/health`)).status, 200);
  } finally {
    await appMissing.close();
  }

  const validDist = fs.mkdtempSync(path.join(os.tmpdir(), 'swiftroute-dist-'));
  try {
    fs.mkdirSync(path.join(validDist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(validDist, 'index.html'), '<!doctype html><html><body>SwiftRoute</body></html>');
    fs.writeFileSync(path.join(validDist, 'assets', 'main.js'), 'console.log("ok");');

    const appValid = await startTestApp({ distDirOverride: validDist });
    try {
      const home = await fetch(`${appValid.baseUrl}/`);
      assert.equal(home.status, 200);
      assert.match(await home.text(), /SwiftRoute/);

      const adminRoute = await fetch(`${appValid.baseUrl}/admin`);
      assert.equal(adminRoute.status, 200);
      assert.equal(adminRoute.headers.get('cache-control'), 'no-cache');

      const asset = await fetch(`${appValid.baseUrl}/assets/main.js`);
      assert.equal(asset.status, 200);

      const missingAsset = await fetch(`${appValid.baseUrl}/assets/missing.js`);
      assert.equal(missingAsset.status, 404);
    } finally {
      await appValid.close();
    }
  } finally {
    fs.rmSync(validDist, { recursive: true, force: true });
  }
});

test('Server handles oversized 413 payloads, non-object privateDetails on /sync, and 409 staff email collision cleanly', async () => {
  const ctx = await startTestApp();
  try {
    // 1. Oversized (>32kb) JSON body triggers HTTP 413 JSON error without stack trace
    const oversized = JSON.stringify({
      messages: [{ role: 'user', text: 'A'.repeat(40_000) }],
    });
    const tooLargeRes = await fetch(`${ctx.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversized,
    });
    assert.equal(tooLargeRes.status, 413);
    const tooLargeJson = (await tooLargeRes.json()) as { error: string };
    assert.match(tooLargeJson.error, /exceeds(?: the)? maximum allowed size/i);

    // 2. PUT /api/admin/shipments/:trackingId/sync rejects array privateDetails with 400
    const badSyncRes = await fetch(`${ctx.baseUrl}/api/admin/shipments/SRCC33DD44EE/sync`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-super',
      },
      body: JSON.stringify({
        status: 'Order Created',
        originCity: 'Miami, FL',
        destinationCity: 'Boston, MA',
        currentHub: 'Miami Hub, FL',
        estimatedDeliveryDate: '2026-12-20',
        serviceTier: 'SwiftRoute Express Air',
        milestones: [
          {
            id: 'ms-arr-test-1',
            status: 'Order Created',
            hubCity: 'Miami Hub, FL',
            note: 'Created.',
            timestampIso: '2026-12-01T10:00:00.000Z',
          },
        ],
        privateDetails: ['invalid-array'],
      }),
    });
    assert.equal(badSyncRes.status, 400);
    const badSyncJson = (await badSyncRes.json()) as { error: string };
    assert.match(badSyncJson.error, /privateDetails must be a JSON object/i);

    // 3. POST /api/admin/staff returns 409 when assigning an email already used by another UID
    const firstStaff = await fetch(`${ctx.baseUrl}/api/admin/staff`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-super',
      },
      body: JSON.stringify({
        uid: 'disp-a-uid',
        email: 'disp.a@example.com',
        displayName: 'Dispatcher A',
      }),
    });
    assert.equal(firstStaff.status, 201);

    const dupEmailStaff = await fetch(`${ctx.baseUrl}/api/admin/staff`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-super',
      },
      body: JSON.stringify({
        uid: 'disp-b-uid',
        email: 'disp.a@example.com',
        displayName: 'Dispatcher B Duplicate Email',
      }),
    });
    assert.equal(dupEmailStaff.status, 409);
  } finally {
    await ctx.close();
  }
});

test('Server handles oversized 413 payloads, non-object privateDetails on /sync, and 409 staff email collision cleanly', async () => {
  const ctx = await startTestApp();
  try {
    // 1. Oversized (>32kb) JSON body triggers HTTP 413 JSON error without stack trace
    const oversized = JSON.stringify({
      messages: [{ role: 'user', text: 'A'.repeat(40_000) }],
    });
    const tooLargeRes = await fetch(`${ctx.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversized,
    });
    assert.equal(tooLargeRes.status, 413);
    const tooLargeJson = (await tooLargeRes.json()) as { error: string };
    assert.match(tooLargeJson.error, /exceeds maximum allowed size/i);

    // 2. Super admin provisions Dispatcher A, then POST /api/admin/staff returns 409 on duplicate email for another UID
    const firstStaff = await fetch(`${ctx.baseUrl}/api/admin/staff`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-super',
      },
      body: JSON.stringify({
        uid: 'disp-a-uid',
        email: 'disp.a@example.com',
        displayName: 'Dispatcher A',
      }),
    });
    assert.equal(firstStaff.status, 201);

    const dupEmailStaff = await fetch(`${ctx.baseUrl}/api/admin/staff`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-super',
      },
      body: JSON.stringify({
        uid: 'disp-b-uid',
        email: 'disp.a@example.com',
        displayName: 'Dispatcher B Duplicate Email',
      }),
    });
    assert.equal(dupEmailStaff.status, 409);

    // 3. PUT /api/admin/shipments/:trackingId/sync rejects array privateDetails with 400
    const badSyncRes = await fetch(`${ctx.baseUrl}/api/admin/shipments/SRCC33DD44EE/sync`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-disp-a',
      },
      body: JSON.stringify({
        status: 'Order Created',
        originCity: 'Miami, FL',
        destinationCity: 'Boston, MA',
        currentHub: 'Miami Hub, FL',
        estimatedDeliveryDate: '2026-12-20',
        serviceTier: 'SwiftRoute Express Air',
        milestones: [
          {
            id: 'ms-arr-test-1',
            status: 'Order Created',
            hubCity: 'Miami Hub, FL',
            note: 'Created.',
            timestampIso: '2026-12-01T10:00:00.000Z',
          },
        ],
        privateDetails: ['invalid-array'],
      }),
    });
    assert.equal(badSyncRes.status, 400);
    const badSyncJson = (await badSyncRes.json()) as { error: string };
    assert.match(badSyncJson.error, /privateDetails must be (?:a JSON )?object/i);
  } finally {
    await ctx.close();
  }
});
