import { apiUrl } from '../lib/api';

export class BackendSyncError extends Error {
  readonly statusCode: number;
  readonly retryable: boolean;

  constructor(message: string, statusCode: number, retryable: boolean) {
    super(message);
    this.name = 'BackendSyncError';
    this.statusCode = statusCode;
    this.retryable = retryable;
  }
}

export interface SyncRequestOptions {
  url: string;
  method: 'POST' | 'PATCH' | 'PUT';
  body: unknown;
  dedupeKey: string;
  idempotencyKey?: string;
  maxAttempts?: number;
  baseDelayMs?: number;
}

export interface SyncResult<T = unknown> {
  ok: boolean;
  statusCode: number;
  data?: T;
  error?: string;
  retryable: boolean;
  attempts: number;
  idempotencyKey: string;
}

export interface QueuedSyncStatus {
  pendingKeys: string[];
  lastError: string | null;
}

export function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

export function computeBackoffDelayMs(attemptIndex: number, baseDelayMs = 450): number {
  const cappedExponent = Math.min(attemptIndex, 5);
  const base = baseDelayMs * 2 ** cappedExponent;
  const jitter = Math.floor(Math.random() * Math.min(250, Math.max(50, base * 0.25)));
  return Math.min(15_000, base + jitter);
}

export function createIdempotencyKey(prefix = 'sync'): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseErrorBody(rawText: string, status: number): string {
  if (rawText) {
    try {
      const parsed = JSON.parse(rawText) as { error?: unknown; message?: unknown };
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim();
      }
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        return parsed.message.trim();
      }
    } catch {
      // Fall back to status description below
    }
  }
  return `Backend synchronization failed (HTTP ${status}).`;
}

export interface BackendSyncClientConfig {
  getIdToken: (forceRefresh?: boolean) => Promise<string | null>;
  fetchImpl?: typeof fetch;
  onQueueStatusChange?: (status: QueuedSyncStatus) => void;
}

/**
 * Reliable, strictly in-memory backend synchronization client.
 * Never persists recipient PII or auth tokens to localStorage/sessionStorage.
 * Enforces single-flight deduplication per dedupeKey and stable Idempotency-Key headers.
 */
export class BackendSyncClient {
  private readonly getIdToken: (forceRefresh?: boolean) => Promise<string | null>;
  private readonly fetchImpl: typeof fetch;
  private readonly onQueueStatusChange?: (status: QueuedSyncStatus) => void;
  private readonly inFlight = new Map<string, Promise<SyncResult>>();
  private readonly backgroundJobs = new Map<
    string,
    {
      run: () => Promise<SyncResult>;
      timer: ReturnType<typeof setTimeout> | null;
      retryCount: number;
    }
  >();
  private lastError: string | null = null;
  private disposed = false;

  constructor(config: BackendSyncClientConfig) {
    this.getIdToken = config.getIdToken;
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.onQueueStatusChange = config.onQueueStatusChange;
  }

  getStatus(): QueuedSyncStatus {
    return {
      pendingKeys: Array.from(this.backgroundJobs.keys()),
      lastError: this.lastError,
    };
  }

  private emitStatus(): void {
    this.onQueueStatusChange?.(this.getStatus());
  }

  async execute<T = unknown>(options: SyncRequestOptions): Promise<SyncResult<T>> {
    const existing = this.inFlight.get(options.dedupeKey);
    if (existing) {
      return existing as Promise<SyncResult<T>>;
    }

    const promise = this.executeWithRetries<T>(options).finally(() => {
      this.inFlight.delete(options.dedupeKey);
    });
    this.inFlight.set(options.dedupeKey, promise as Promise<SyncResult>);
    return promise;
  }

  private async executeWithRetries<T>(options: SyncRequestOptions): Promise<SyncResult<T>> {
    const maxAttempts = Math.max(1, Math.min(5, options.maxAttempts ?? 3));
    const baseDelayMs = Math.max(10, options.baseDelayMs ?? 400);
    const idempotencyKey = options.idempotencyKey || createIdempotencyKey('sr');

    let tokenRefreshed = false;
    let lastStatus = 0;
    let lastErrorMessage = 'Unable to reach backend synchronization service.';
    let lastRetryable = true;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (this.disposed) {
        return {
          ok: false,
          statusCode: 0,
          error: 'Sync cancelled after session sign-out.',
          retryable: false,
          attempts: attempt - 1,
          idempotencyKey,
        };
      }

      let idToken: string | null = null;
      try {
        idToken = await this.getIdToken(false);
      } catch (err) {
        lastErrorMessage =
          err instanceof Error ? err.message : 'Unable to obtain authentication token.';
        lastRetryable = false;
        break;
      }

      if (!idToken) {
        return {
          ok: false,
          statusCode: 401,
          error: 'Missing staff authentication token.',
          retryable: false,
          attempts: attempt,
          idempotencyKey,
        };
      }

      try {
        const requestUrl = apiUrl(options.url);
        const res = await this.fetchImpl(requestUrl, {
          method: options.method,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
            'Idempotency-Key': idempotencyKey,
            'X-Sync-Attempt': String(attempt),
          },
          body: JSON.stringify(options.body),
        });

        lastStatus = res.status;

        if (res.status === 401 && !tokenRefreshed) {
          tokenRefreshed = true;
          const freshToken = await this.getIdToken(true);
          if (freshToken) {
            const retryAuthRes = await this.fetchImpl(requestUrl, {
              method: options.method,
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${freshToken}`,
                'Idempotency-Key': idempotencyKey,
                'X-Sync-Attempt': String(attempt),
              },
              body: JSON.stringify(options.body),
            });
            lastStatus = retryAuthRes.status;
            if (retryAuthRes.ok) {
              const data = (await retryAuthRes.json().catch(() => undefined)) as T;
              this.cancelBackgroundRetry(options.dedupeKey);
              this.lastError = null;
              this.emitStatus();
              return {
                ok: true,
                statusCode: retryAuthRes.status,
                data,
                retryable: false,
                attempts: attempt,
                idempotencyKey,
              };
            }
            const errText = await retryAuthRes.text().catch(() => '');
            lastErrorMessage = parseErrorBody(errText, retryAuthRes.status);
            lastRetryable = isRetryableHttpStatus(retryAuthRes.status);
            if (!lastRetryable || attempt === maxAttempts) {
              break;
            }
            await new Promise((resolve) =>
              setTimeout(resolve, computeBackoffDelayMs(attempt - 1, baseDelayMs)),
            );
            continue;
          }
        }

        if (res.ok) {
          const data = (await res.json().catch(() => undefined)) as T;
          this.cancelBackgroundRetry(options.dedupeKey);
          this.lastError = null;
          this.emitStatus();
          return {
            ok: true,
            statusCode: res.status,
            data,
            retryable: false,
            attempts: attempt,
            idempotencyKey,
          };
        }

        const errText = await res.text().catch(() => '');
        lastErrorMessage = parseErrorBody(errText, res.status);
        lastRetryable = isRetryableHttpStatus(res.status);
        if (!lastRetryable || attempt === maxAttempts) {
          break;
        }
      } catch (err) {
        lastStatus = 0;
        lastErrorMessage =
          err instanceof Error && err.message
            ? `Network error during backend sync: ${err.message}`
            : 'Network error during backend sync.';
        lastRetryable = true;
        if (attempt === maxAttempts) {
          break;
        }
      }

      await new Promise((resolve) =>
        setTimeout(resolve, computeBackoffDelayMs(attempt - 1, baseDelayMs)),
      );
    }

    this.lastError = lastErrorMessage;
    this.emitStatus();
    return {
      ok: false,
      statusCode: lastStatus,
      error: lastErrorMessage,
      retryable: lastRetryable,
      attempts: maxAttempts,
      idempotencyKey,
    };
  }

  /**
   * Schedules an in-memory single-flight reconciliation job when a live Firestore write
   * succeeded while backend sync encountered a transient outage.
   */
  scheduleReconciliation(key: string, run: () => Promise<SyncResult>, delayMs = 4000): void {
    if (this.disposed) return;

    const existing = this.backgroundJobs.get(key);
    if (existing?.timer) {
      clearTimeout(existing.timer);
    }
    const retryCount = existing ? existing.retryCount + 1 : 0;
    if (retryCount >= 6) {
      return;
    }

    const boundedDelay = Math.min(30_000, delayMs * 2 ** Math.min(retryCount, 3));
    const job = {
      run,
      retryCount,
      timer: setTimeout(() => {
        void this.runScheduledJob(key);
      }, boundedDelay),
    };
    this.backgroundJobs.set(key, job);
    this.emitStatus();
  }

  private async runScheduledJob(key: string): Promise<void> {
    if (this.disposed) return;
    const job = this.backgroundJobs.get(key);
    if (!job) return;
    job.timer = null;

    const result = await job.run();
    if (this.disposed) return;

    if (result.ok) {
      this.backgroundJobs.delete(key);
      this.lastError = null;
      this.emitStatus();
      return;
    }

    if (!result.retryable) {
      this.backgroundJobs.delete(key);
      this.lastError = result.error || 'Backend synchronization rejected by server.';
      this.emitStatus();
      return;
    }

    this.scheduleReconciliation(key, job.run, 5000);
  }

  async flushPending(): Promise<void> {
    if (this.disposed || this.backgroundJobs.size === 0) return;
    const keys = Array.from(this.backgroundJobs.keys());
    for (const key of keys) {
      const job = this.backgroundJobs.get(key);
      if (job?.timer) {
        clearTimeout(job.timer);
        job.timer = null;
      }
      await this.runScheduledJob(key);
    }
  }

  cancelBackgroundRetry(key: string): void {
    const existing = this.backgroundJobs.get(key);
    if (existing?.timer) {
      clearTimeout(existing.timer);
    }
    if (this.backgroundJobs.delete(key)) {
      this.emitStatus();
    }
  }

  clear(): void {
    this.disposed = true;
    for (const job of this.backgroundJobs.values()) {
      if (job.timer) clearTimeout(job.timer);
    }
    this.backgroundJobs.clear();
    this.inFlight.clear();
    this.lastError = null;
    this.emitStatus();
  }
}
