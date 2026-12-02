import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BackendSyncClient,
  isRetryableHttpStatus,
} from './backendSync.ts';

test('isRetryableHttpStatus classifies transient 5xx/429/408 errors vs permanent 4xx errors', () => {
  assert.equal(isRetryableHttpStatus(500), true);
  assert.equal(isRetryableHttpStatus(503), true);
  assert.equal(isRetryableHttpStatus(429), true);
  assert.equal(isRetryableHttpStatus(408), true);
  assert.equal(isRetryableHttpStatus(400), false);
  assert.equal(isRetryableHttpStatus(401), false);
  assert.equal(isRetryableHttpStatus(403), false);
  assert.equal(isRetryableHttpStatus(404), false);
  assert.equal(isRetryableHttpStatus(409), false);
});

test('BackendSyncClient fails loudly on non-retryable HTTP errors without silent success', async () => {
  let calls = 0;
  const client = new BackendSyncClient({
    getIdToken: async () => 'token-abc',
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: 'Invalid shipment status.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  const result = await client.execute({
    url: '/api/admin/shipments',
    method: 'POST',
    body: { trackingId: 'SR1234567890' },
    dedupeKey: 'create:SR1234567890',
    baseDelayMs: 10,
  });

  assert.equal(result.ok, false);
  assert.equal(result.statusCode, 400);
  assert.equal(result.retryable, false);
  assert.equal(result.error, 'Invalid shipment status.');
  assert.equal(calls, 1);
});

test('BackendSyncClient refreshes Firebase ID token once on 401 and reuses same Idempotency-Key', async () => {
  const seenTokens: string[] = [];
  const seenKeys: string[] = [];

  const client = new BackendSyncClient({
    getIdToken: async (forceRefresh) => (forceRefresh ? 'fresh-token' : 'stale-token'),
    fetchImpl: async (_url, init) => {
      const headers = new Headers(init?.headers);
      seenTokens.push(headers.get('Authorization') || '');
      seenKeys.push(headers.get('Idempotency-Key') || '');

      if (seenTokens.length === 1) {
        return new Response(JSON.stringify({ error: 'Expired token' }), { status: 401 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  const result = await client.execute({
    url: '/api/admin/shipments/SR8X92K4M1P0/sync',
    method: 'PUT',
    body: { trackingId: 'SR8X92K4M1P0' },
    dedupeKey: 'sync:SR8X92K4M1P0',
    idempotencyKey: 'sync-key-123',
    baseDelayMs: 10,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(seenTokens, ['Bearer stale-token', 'Bearer fresh-token']);
  assert.deepEqual(seenKeys, ['sync-key-123', 'sync-key-123']);
});

test('BackendSyncClient deduplicates concurrent retries and retries transient 503 with same Idempotency-Key', async () => {
  let networkCalls = 0;
  const keys = new Set<string>();

  const client = new BackendSyncClient({
    getIdToken: async () => 'token-valid',
    fetchImpl: async (_url, init) => {
      networkCalls += 1;
      const headers = new Headers(init?.headers);
      keys.add(headers.get('Idempotency-Key') || '');
      await new Promise((resolve) => setTimeout(resolve, 15));
      if (networkCalls === 1) {
        return new Response(JSON.stringify({ error: 'Temporary SQLite lock' }), { status: 503 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    },
  });

  const [r1, r2] = await Promise.all([
    client.execute({
      url: '/api/admin/shipments',
      method: 'POST',
      body: { trackingId: 'SRAAAA111122' },
      dedupeKey: 'create:SRAAAA111122',
      idempotencyKey: 'idem-create-1',
      baseDelayMs: 10,
    }),
    client.execute({
      url: '/api/admin/shipments',
      method: 'POST',
      body: { trackingId: 'SRAAAA111122' },
      dedupeKey: 'create:SRAAAA111122',
      idempotencyKey: 'idem-create-1',
      baseDelayMs: 10,
    }),
  ]);

  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(networkCalls, 2); // 1 initial (503) + 1 retry (201), deduplicated across both callers
  assert.deepEqual(Array.from(keys), ['idem-create-1']);
});
