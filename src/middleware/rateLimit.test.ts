import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DuplicatePromptGuard,
  isTrustedProxyIp,
  resolveClientIp,
  SlidingRateLimiter,
} from './rateLimit.ts';

test('SlidingRateLimiter enforces request caps per window and resets after expiry', () => {
  const limiter = new SlidingRateLimiter({ windowMs: 10_000, maxRequests: 3 });

  const t0 = 1_000_000;
  assert.equal(limiter.consume('1.2.3.4', t0).allowed, true);
  assert.equal(limiter.consume('1.2.3.4', t0 + 100).allowed, true);
  assert.equal(limiter.consume('1.2.3.4', t0 + 200).allowed, true);

  const blocked = limiter.consume('1.2.3.4', t0 + 300);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterSeconds >= 1);

  // Separate IP remains unaffected
  assert.equal(limiter.consume('5.6.7.8', t0 + 300).allowed, true);

  // Resets after window elapses
  const reset = limiter.consume('1.2.3.4', t0 + 10_001);
  assert.equal(reset.allowed, true);
  assert.equal(reset.remaining, 2);
});

test('resolveClientIp refuses spoofed X-Forwarded-For headers from untrusted peers', () => {
  assert.equal(isTrustedProxyIp('127.0.0.1'), true);
  assert.equal(isTrustedProxyIp('169.254.1.1'), true);
  assert.equal(isTrustedProxyIp('203.0.113.50'), false);

  const directUntrustedReq = {
    headers: { 'x-forwarded-for': '8.8.8.8, 1.1.1.1' },
    socket: { remoteAddress: '203.0.113.50' } as never,
  };
  assert.equal(resolveClientIp(directUntrustedReq), '203.0.113.50');

  const cloudRunProxiedReq = {
    headers: { 'x-forwarded-for': '198.51.100.77, 10.0.0.5' },
    socket: { remoteAddress: '::ffff:127.0.0.1' } as never,
  };
  assert.equal(resolveClientIp(cloudRunProxiedReq, 1), '198.51.100.77');

  // Even when a trusted proxy adds one hop, attacker-prepended hops cannot override client IP
  const spoofedPrependBehindProxy = {
    headers: { 'x-forwarded-for': '1.2.3.4, 198.51.100.88' },
    socket: { remoteAddress: '169.254.8.1' } as never,
  };
  assert.equal(resolveClientIp(spoofedPrependBehindProxy, 1), '198.51.100.88');
});

test('DuplicatePromptGuard blocks rapid duplicate submissions until cooldown expires', () => {
  const guard = new DuplicatePromptGuard(4000, 100);
  const t0 = 5_000_000;

  assert.equal(guard.checkAndMark('198.51.100.88', 'hash-a', t0).allowed, true);
  const dup = guard.checkAndMark('198.51.100.88', 'hash-a', t0 + 1500);
  assert.equal(dup.allowed, false);
  assert.ok(dup.retryAfterSeconds >= 1);

  // Different prompt or different IP is allowed
  assert.equal(guard.checkAndMark('198.51.100.88', 'hash-b', t0 + 1500).allowed, true);
  assert.equal(guard.checkAndMark('203.0.113.10', 'hash-a', t0 + 1500).allowed, true);

  // Allowed again after cooldown
  assert.equal(guard.checkAndMark('198.51.100.88', 'hash-a', t0 + 4001).allowed, true);
});
