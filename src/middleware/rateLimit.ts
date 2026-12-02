import type { NextFunction, Request, Response } from 'express';

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  maxEntries?: number;
  message?: string;
  keyGenerator?: (req: Request) => string;
  emitHeaders?: boolean;
}

interface BucketEntry {
  count: number;
  resetAtMs: number;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) return null;
    octets.push(n);
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

export function normalizeIpAddress(rawIp: string | undefined | null): string {
  if (typeof rawIp !== 'string') return '';
  let trimmed = rawIp.trim();
  if (!trimmed) return '';

  // Strip bracketed IPv6 host notation (e.g. "[::1]:1234" or "[::1]")
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx > 1) {
      trimmed = trimmed.slice(1, closeIdx);
    }
  }

  // Strip IPv6 zone index (e.g. "fe80::1%eth0")
  const zoneIdx = trimmed.indexOf('%');
  if (zoneIdx > 0) {
    trimmed = trimmed.slice(0, zoneIdx);
  }

  // Strip port suffix from IPv4:port if present
  if (/^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(trimmed)) {
    trimmed = trimmed.slice(0, trimmed.lastIndexOf(':'));
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('::ffff:')) {
    const mappedV4 = lower.slice('::ffff:'.length);
    if (parseIpv4Octets(mappedV4)) {
      return mappedV4;
    }
  }

  return lower;
}

export function isTrustedProxyIp(rawIp: string | undefined | null): boolean {
  const ip = normalizeIpAddress(rawIp);
  if (!ip) return false;

  if (ip === '::1') return true;
  if (ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) {
    return true;
  }

  const ipv4 = parseIpv4Octets(ip);
  if (!ipv4) return false;

  const [a, b] = ipv4;
  if (a === 127) return true; // Loopback 127.0.0.0/8 (Cloud Run local proxy / loopback)
  if (a === 10) return true; // RFC1918 10.0.0.0/8
  if (a === 169 && b === 254) return true; // Link-local / Cloud Run / GCP metadata proxy hop
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 172.16.0.0/12
  if (a === 192 && b === 168) return true; // RFC1918 192.168.0.0/16

  return false;
}

function isPlausibleIpLiteral(candidate: string): boolean {
  if (!candidate || candidate.length > 45) return false;
  if (parseIpv4Octets(candidate)) return true;
  return /^[0-9a-f:]{2,45}$/i.test(candidate) && candidate.includes(':');
}

/**
 * Extracts the real client IP safely without blindly trusting arbitrary
 * X-Forwarded-For headers. Forwarded hops are inspected ONLY when the direct
 * TCP socket peer is a verified trusted proxy (loopback/link-local/private VPC),
 * walking right-to-left up to `maxTrustedHops`.
 */
export function resolveClientIp(
  req: Pick<Request, 'headers' | 'socket'> & { ip?: string },
  maxTrustedHops = 1,
): string {
  const peerIp = normalizeIpAddress(req.socket?.remoteAddress);
  if (!peerIp) {
    return normalizeIpAddress(req.ip) || 'unknown';
  }

  if (!isTrustedProxyIp(peerIp)) {
    return peerIp;
  }

  const rawXff = req.headers?.['x-forwarded-for'];
  const xffValue = Array.isArray(rawXff) ? rawXff.join(',') : rawXff;
  if (typeof xffValue !== 'string' || !xffValue.trim()) {
    return peerIp;
  }

  const hops = xffValue
    .split(',')
    .map((part) => normalizeIpAddress(part))
    .filter((ip) => isPlausibleIpLiteral(ip));

  if (hops.length === 0) {
    return peerIp;
  }

  let trustedHopsConsumed = 0;
  for (let i = hops.length - 1; i >= 0; i -= 1) {
    const hop = hops[i];
    if (isTrustedProxyIp(hop) && trustedHopsConsumed < maxTrustedHops) {
      trustedHopsConsumed += 1;
      continue;
    }
    return hop;
  }

  return hops[0] || peerIp;
}

export class SlidingRateLimiter {
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly maxEntries: number;
  private readonly buckets = new Map<string, BucketEntry>();

  constructor(options: Pick<RateLimitOptions, 'windowMs' | 'maxRequests' | 'maxEntries'>) {
    this.windowMs = Math.max(1000, options.windowMs);
    this.maxRequests = Math.max(1, options.maxRequests);
    this.maxEntries = Math.max(100, options.maxEntries ?? 5000);
  }

  consume(
    key: string,
    nowMs = Date.now(),
  ): { allowed: boolean; remaining: number; resetAtMs: number; retryAfterSeconds: number } {
    const existing = this.buckets.get(key);
    if (!existing || nowMs >= existing.resetAtMs) {
      if (this.buckets.size >= this.maxEntries) {
        this.pruneExpired(nowMs);
        if (this.buckets.size >= this.maxEntries) {
          const oldestKey = this.buckets.keys().next().value;
          if (typeof oldestKey === 'string') {
            this.buckets.delete(oldestKey);
          }
        }
      }
      const resetAtMs = nowMs + this.windowMs;
      this.buckets.set(key, { count: 1, resetAtMs });
      return {
        allowed: true,
        remaining: this.maxRequests - 1,
        resetAtMs,
        retryAfterSeconds: 0,
      };
    }

    if (existing.count >= this.maxRequests) {
      return {
        allowed: false,
        remaining: 0,
        resetAtMs: existing.resetAtMs,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1000)),
      };
    }

    existing.count += 1;
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - existing.count),
      resetAtMs: existing.resetAtMs,
      retryAfterSeconds: 0,
    };
  }

  private pruneExpired(nowMs: number): void {
    for (const [k, entry] of this.buckets.entries()) {
      if (nowMs >= entry.resetAtMs) {
        this.buckets.delete(k);
      }
    }
  }
}

export class DuplicatePromptGuard {
  private readonly cooldownMs: number;
  private readonly maxEntries: number;
  private readonly seen = new Map<string, number>();

  constructor(cooldownMs = 4000, maxEntries = 5000) {
    this.cooldownMs = Math.max(500, cooldownMs);
    this.maxEntries = Math.max(100, maxEntries);
  }

  checkAndMark(
    clientKey: string,
    promptFingerprint: string,
    nowMs = Date.now(),
  ): { allowed: boolean; retryAfterSeconds: number } {
    const compositeKey = `${clientKey}::${promptFingerprint}`;
    const expiresAtMs = this.seen.get(compositeKey);
    if (typeof expiresAtMs === 'number' && nowMs < expiresAtMs) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((expiresAtMs - nowMs) / 1000)),
      };
    }

    if (this.seen.size >= this.maxEntries) {
      for (const [key, exp] of this.seen.entries()) {
        if (nowMs >= exp) {
          this.seen.delete(key);
        }
      }
      if (this.seen.size >= this.maxEntries) {
        const oldestKey = this.seen.keys().next().value;
        if (typeof oldestKey === 'string') {
          this.seen.delete(oldestKey);
        }
      }
    }

    this.seen.set(compositeKey, nowMs + this.cooldownMs);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

export function createRateLimitMiddleware(options: RateLimitOptions) {
  const limiter = new SlidingRateLimiter(options);
  const errorMessage =
    options.message || 'Too many requests. Please wait a moment and try again.';
  const emitHeaders = options.emitHeaders !== false;

  return (req: Request, res: Response, next: NextFunction) => {
    const clientKey = options.keyGenerator
      ? options.keyGenerator(req)
      : resolveClientIp(req);
    const result = limiter.consume(clientKey);

    if (emitHeaders) {
      res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
      res.setHeader('X-RateLimit-Remaining', String(result.remaining));
      res.setHeader('X-RateLimit-Reset', String(Math.ceil(result.resetAtMs / 1000)));
    }

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      return res.status(429).json({ error: errorMessage });
    }

    return next();
  };
}
