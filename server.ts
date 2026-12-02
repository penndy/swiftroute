import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import helmet from 'helmet';
import {
  AuthorizationError,
  IdempotencyConflictError,
  ValidationError,
  getSqlStore,
  type SwiftRouteSqlStore,
} from './src/db/sqlite.ts';
import {
  GeminiConfigError,
  GeminiTimeoutError,
  sendLogiChatTurn,
  type SendLogiChatParams,
} from './src/lib/gemini.ts';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  createStaffAuthMiddlewares,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  createRateLimitMiddleware,
  DuplicatePromptGuard,
  isTrustedProxyIp,
  resolveClientIp,
} from './src/middleware/rateLimit.ts';
import {
  buildLogiSystemInstruction,
  extractTrackingIdsFromText,
  parseGeminiErrorMessage,
  selectLogiModel,
  validateChatRequestBody,
} from './src/utils/logiChat.ts';
import {
  DEMO_TRACKING_ID,
  isValidTrackingId,
  normalizeTrackingId,
  SERVICE_TIERS,
  SHIPMENT_STATUSES,
  validatePrivateDetailsInput,
  validateStaffMemberInput,
  type MilestoneEntry,
  type PublicShipment,
  type ServiceTier,
  type ShipmentStatus,
} from './src/utils/swiftroute.ts';

function getIdempotencyKey(req: Request): string | undefined {
  const header = req.header('idempotency-key');
  return typeof header === 'string' && header.trim() ? header.trim() : undefined;
}

function getSyncAttempt(req: Request): number {
  const raw = req.header('x-sync-attempt');
  const parsed = raw ? Number.parseInt(raw, 10) : 1;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
}

function logSyncDiagnostic(details: {
  operation: string;
  trackingId: string | null;
  actorUid: string;
  idempotencyKey?: string;
  attempt: number;
  statusCode: number;
  durationMs: number;
  error?: string;
}): void {
  const entry = JSON.stringify({
    event: 'dispatch_sync',
    operation: details.operation,
    trackingId: details.trackingId,
    actorUid: details.actorUid,
    idempotencyKey: details.idempotencyKey ?? null,
    attempt: details.attempt,
    statusCode: details.statusCode,
    durationMs: details.durationMs,
    ...(details.error ? { error: details.error } : {}),
  });
  if (details.statusCode >= 500) {
    console.error(entry);
  } else if (details.statusCode >= 400) {
    console.warn(entry);
  } else {
    console.info(entry);
  }
}

function mapStoreError(
  error: unknown,
  fallbackMessage: string,
): { statusCode: number; message: string } {
  if (error instanceof ValidationError) {
    return { statusCode: error.statusCode, message: error.message };
  }
  if (error instanceof AuthorizationError) {
    return { statusCode: error.statusCode, message: error.message };
  }
  if (error instanceof IdempotencyConflictError) {
    return { statusCode: error.statusCode, message: error.message };
  }
  if (error instanceof Error && error.message.includes('already exists')) {
    return { statusCode: 409, message: error.message };
  }
  return { statusCode: 500, message: fallbackMessage };
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isCompiledServer = path.extname(__filename) === '.js';

export interface CreateSwiftRouteAppOptions {
  sqlStore?: SwiftRouteSqlStore;
  verifyIdToken?: (token: string) => Promise<DecodedIdToken>;
  sendChatTurn?: typeof sendLogiChatTurn;
  isProdOverride?: boolean;
  distDirOverride?: string;
}

export async function createSwiftRouteApp(options: CreateSwiftRouteAppOptions = {}) {
  const app = express();
  const isProd =
    options.isProdOverride ??
    (isCompiledServer || process.env.NODE_ENV === 'production');
  if (isProd && options.isProdOverride === undefined) {
    process.env.NODE_ENV = 'production';
  }
  const sqlStore = options.sqlStore ?? getSqlStore();
  const executeChatTurn: (params: SendLogiChatParams) => ReturnType<typeof sendLogiChatTurn> =
    options.sendChatTurn ?? sendLogiChatTurn;
  const { requireStaffAuth, requireSuperAdmin } = createStaffAuthMiddlewares({
    verifyIdToken: options.verifyIdToken,
    getStore: () => sqlStore,
  });

  const cspReportOnly = process.env.CSP_REPORT_ONLY === 'true';

  const buildHelmetMiddleware = (upgradeInsecure: boolean) =>
    helmet({
      frameguard: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      crossOriginResourcePolicy: { policy: 'same-site' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      strictTransportSecurity: isProd
        ? { maxAge: 31_536_000, includeSubDomains: true }
        : false,
      contentSecurityPolicy: {
        useDefaults: false,
        reportOnly: cspReportOnly,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: [
            "'self'",
            "'unsafe-inline'",
            "'wasm-unsafe-eval'",
            'https://maps.googleapis.com',
            'https://maps.gstatic.com',
            'https://apis.google.com',
          ],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: [
            "'self'",
            'data:',
            'blob:',
            'https://maps.googleapis.com',
            'https://maps.gstatic.com',
            'https://*.gstatic.com',
            'https://*.googleapis.com',
            'https://*.ggpht.com',
            'https://*.googleusercontent.com',
          ],
          connectSrc: [
            "'self'",
            'https://*.googleapis.com',
            'https://*.gstatic.com',
            'https://*.firebaseio.com',
            'https://*.ggpht.com',
            'https://*.googleusercontent.com',
            'blob:',
            'data:',
            ...(isProd ? [] : ['ws:', 'wss:']),
          ],
          workerSrc: ["'self'", 'blob:'],
          frameSrc: [
            "'self'",
            'https://*.firebaseapp.com',
            'https://accounts.google.com',
            'https://*.google.com',
          ],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          reportUri: ['/api/csp-report'],
          ...(upgradeInsecure ? { upgradeInsecureRequests: [] } : {}),
        },
      },
    });

  const helmetHttpMiddleware = buildHelmetMiddleware(false);
  const helmetHttpsMiddleware = buildHelmetMiddleware(true);

  app.set('trust proxy', (ip: string, hopIndex: number) => {
    return hopIndex === 0 && isTrustedProxyIp(ip);
  });
  app.disable('x-powered-by');
  const allowedFrontendOrigins = new Set(
    (process.env.FRONTEND_ORIGINS || '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.header('Origin');
    if (!origin) return next();

    if (allowedFrontendOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.vary('Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, Idempotency-Key, X-Sync-Attempt',
      );
      res.setHeader('Access-Control-Max-Age', '600');
      if (req.method === 'OPTIONS') return res.status(204).end();
    } else if (req.method === 'OPTIONS') {
      return res.status(403).json({ error: 'Origin not allowed.' });
    }

    return next();
  });
  app.use((req: Request, res: Response, next: NextFunction) => {
    const isHttpsOrigin =
      isProd &&
      (req.secure ||
        String(req.header('x-forwarded-proto') || '')
          .split(',')[0]
          .trim()
          .toLowerCase() === 'https');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    return (isHttpsOrigin ? helmetHttpsMiddleware : helmetHttpMiddleware)(req, res, next);
  });
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const cspReportLimiter = createRateLimitMiddleware({
    windowMs: 60_000,
    maxRequests: 30,
    emitHeaders: false,
  });

  app.post(
    '/api/csp-report',
    cspReportLimiter,
    express.json({
      type: ['application/json', 'application/csp-report', 'application/reports+json'],
      limit: '8kb',
    }),
    (req: Request, res: Response) => {
      const body =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : {};
      const report = (
        body['csp-report'] && typeof body['csp-report'] === 'object' && !Array.isArray(body['csp-report'])
          ? body['csp-report']
          : body
      ) as Record<string, unknown>;
      console.warn(
        JSON.stringify({
          event: 'csp_violation_report',
          effectiveDirective:
            typeof report['effective-directive'] === 'string'
              ? report['effective-directive'].slice(0, 80)
              : typeof report['violated-directive'] === 'string'
                ? report['violated-directive'].slice(0, 80)
                : 'unknown',
          blockedUri:
            typeof report['blocked-uri'] === 'string'
              ? report['blocked-uri'].slice(0, 160)
              : 'unknown',
        }),
      );
      return res.status(204).end();
    },
  );

  app.use(express.json({ limit: '32kb', strict: true }));
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        return res.status(400).json({ error: 'Request body must be a JSON object.' });
      }
    }
    return next();
  });

  const publicTrackingLimiter = createRateLimitMiddleware({
    windowMs: 60_000,
    maxRequests: 30,
    message: 'Too many tracking requests. Please wait a moment and try again.',
  });
  const chatBurstLimiter = createRateLimitMiddleware({
    windowMs: 60_000,
    maxRequests: 10,
    message: 'LOGI is receiving too many messages from this connection. Please wait a moment.',
  });
  const chatSustainedLimiter = createRateLimitMiddleware({
    windowMs: 15 * 60_000,
    maxRequests: 40,
    emitHeaders: false,
    message: 'LOGI hourly message allowance reached for this session. Please try again shortly.',
  });
  const chatGlobalBudgetLimiter = createRateLimitMiddleware({
    windowMs: 60 * 60_000,
    maxRequests: 400,
    emitHeaders: false,
    keyGenerator: () => 'global-logi-gemini-budget',
    message: 'LOGI assistant is temporarily busy due to high demand. Please try again shortly.',
  });
  const chatDuplicateGuard = new DuplicatePromptGuard(4000, 5000);
  const adminLimiter = createRateLimitMiddleware({
    windowMs: 60_000,
    maxRequests: 90,
    message: 'Too many dispatch admin requests. Please slow down and try again.',
  });
  const adminUserWriteLimiter = createRateLimitMiddleware({
    windowMs: 60_000,
    maxRequests: 45,
    emitHeaders: false,
    keyGenerator: (req: Request) => {
      const authReq = req as AuthRequest;
      return authReq.user?.uid ? `uid:${authReq.user.uid}` : `ip:${resolveClientIp(req)}`;
    },
    message: 'Too many administrative write operations. Please wait a moment.',
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    const dbHealthy = sqlStore.ping();
    return res.status(dbHealthy ? 200 : 503).json({
      ok: dbHealthy,
      service: 'SwiftRoute Logistics',
      serverTimeIso: new Date().toISOString(),
    });
  });

  // Public single-parcel lookup (zero PII, no public list enumeration)
  app.get('/api/shipments/:trackingId', publicTrackingLimiter, (req: Request, res: Response) => {
    const rawId = typeof req.params.trackingId === 'string' ? req.params.trackingId : '';
    if (rawId.length > 32) {
      return res.status(400).json({
        error: 'Tracking ID exceeds maximum allowed length.',
      });
    }
    const canonical = normalizeTrackingId(rawId);
    if (!isValidTrackingId(canonical)) {
      return res.status(400).json({
        error: 'Tracking ID must be exactly 12 uppercase alphanumeric characters.',
      });
    }

    try {
      const shipment = sqlStore.getPublicShipmentById(canonical);
      if (!shipment) {
        return res.status(404).json({ error: 'Package cannot be found.' });
      }
      return res.json({ shipment });
    } catch {
      return res.status(500).json({ error: 'Unable to retrieve shipment details.' });
    }
  });

  // LOGI AI Chatbot multi-turn endpoint (server-side Gemini API + zero-PII parcel context)
  app.post(
    '/api/chat',
    chatBurstLimiter,
    chatSustainedLimiter,
    async (req: Request, res: Response) => {
      const validated = validateChatRequestBody(req.body);
      if (!validated.ok) {
        return res.status(400).json({ error: validated.error });
      }

      const clientIp = resolveClientIp(req);
      const promptFingerprint = crypto
        .createHash('sha256')
        .update(
          `${validated.fastMode ? '1' : '0'}:${validated.activeTrackingId || ''}:${validated.latestUserMessage.toLowerCase()}`,
        )
        .digest('hex');

      const duplicateCheck = chatDuplicateGuard.checkAndMark(clientIp, promptFingerprint);
      if (!duplicateCheck.allowed) {
        res.setHeader('Retry-After', String(duplicateCheck.retryAfterSeconds));
        return res.status(429).json({
          error: 'Please wait a few seconds before sending the exact same message again.',
        });
      }

      // Enforce global hourly Gemini circuit-breaker only after schema & duplicate checks pass
      let globalBudgetBlocked = false;
      chatGlobalBudgetLimiter(req, res, () => {
        globalBudgetBlocked = false;
      });
      if (res.headersSent) {
        globalBudgetBlocked = true;
      }
      if (globalBudgetBlocked) {
        return;
      }

      const model = selectLogiModel(validated.fastMode);

      const candidateIds = new Set<string>();
      if (validated.activeTrackingId) {
        candidateIds.add(validated.activeTrackingId);
      }

      for (const id of extractTrackingIdsFromText(validated.latestUserMessage)) {
        candidateIds.add(id);
      }
      for (const msg of validated.history.slice(-4)) {
        if (msg.role === 'user') {
          for (const id of extractTrackingIdsFromText(msg.text)) {
            candidateIds.add(id);
          }
        }
      }

      const foundShipments: PublicShipment[] = [];
      const notFoundIds: string[] = [];

      try {
        for (const id of Array.from(candidateIds).slice(0, 3)) {
          const shipment = sqlStore.getPublicShipmentById(id);
          if (shipment) {
            foundShipments.push(shipment);
          } else {
            notFoundIds.push(id);
          }
        }
      } catch {
        return res.status(500).json({ error: 'Unable to query public shipment telemetry for LOGI.' });
      }

      const systemInstruction = buildLogiSystemInstruction(foundShipments, notFoundIds);

      try {
        const result = await executeChatTurn({
          model,
          history: validated.history,
          latestUserMessage: validated.latestUserMessage,
          systemInstruction,
        });

        return res.json({
          reply: result.reply,
          model: result.model,
          lookedUpTrackingIds: foundShipments.map((s) => s.displayTrackingId),
        });
      } catch (error) {
        if (error instanceof GeminiConfigError || error instanceof GeminiTimeoutError) {
          return res.status(error.statusCode).json({ error: error.message });
        }
        const errObj = error as { status?: number; message?: string } | undefined;
        const upstreamStatus =
          typeof errObj?.status === 'number' && errObj.status >= 400 && errObj.status < 600
            ? errObj.status
            : 502;

        console.error('LOGI Gemini chat error:', errObj?.message || error);

        if (upstreamStatus === 401 || upstreamStatus === 403) {
          return res.status(upstreamStatus).json({
            error: 'Gemini API authentication failed. Verify GEMINI_API_KEY in Settings > Secrets.',
          });
        }
        if (upstreamStatus === 429) {
          return res.status(429).json({
            error: 'LOGI is receiving too many requests right now. Please wait a moment and try again.',
          });
        }

        return res.status(upstreamStatus).json({
          error: parseGeminiErrorMessage(
            typeof errObj?.message === 'string' ? errObj.message : '',
          ),
        });
      }
    },
  );

  // Authenticated Staff API Routes
  app.use('/api/admin', adminLimiter);
  app.get('/api/admin/shipments', requireStaffAuth, (req: AuthRequest, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    try {
      const shipments = sqlStore.listShipmentsForStaff(
        req.user.uid,
        Boolean(req.isSuperAdmin),
      );
      return res.json({ shipments });
    } catch {
      return res.status(500).json({ error: 'Failed to load dispatch shipments.' });
    }
  });

  app.get(
    '/api/admin/shipments/:trackingId',
    requireStaffAuth,
    (req: AuthRequest, res: Response) => {
      if (!req.user) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      const rawId = typeof req.params.trackingId === 'string' ? req.params.trackingId : '';
      const canonical = normalizeTrackingId(rawId);
      if (!isValidTrackingId(canonical)) {
        return res.status(400).json({ error: 'Invalid tracking ID.' });
      }

      try {
        const shipment = sqlStore.getPublicShipmentById(canonical);
        if (!shipment) {
          return res.status(404).json({ error: 'Shipment not found.' });
        }
        if (!req.isSuperAdmin && shipment.createdByUid !== req.user.uid) {
          return res.status(403).json({ error: 'Forbidden' });
        }
        const privateDetails = sqlStore.getPrivateDetailsForStaff(
          canonical,
          req.user.uid,
          Boolean(req.isSuperAdmin),
        );
        return res.json({ shipment, privateDetails });
      } catch {
        return res.status(500).json({ error: 'Failed to fetch shipment record.' });
      }
    },
  );

  app.post(
    '/api/admin/shipments',
    requireStaffAuth,
    adminUserWriteLimiter,
    (req: AuthRequest, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    const startedAt = Date.now();
    const idempotencyKey = getIdempotencyKey(req);
    const attempt = getSyncAttempt(req);
    const body = (req.body || {}) as Record<string, unknown>;
    const str = (key: string) => (typeof body[key] === 'string' ? body[key] : '');
    const canonicalTracking = normalizeTrackingId(str('trackingId')) || null;

    const rawStatus = str('status') || 'Order Created';
    const rawTier = str('serviceTier') || SERVICE_TIERS[0];
    if (!SHIPMENT_STATUSES.includes(rawStatus as ShipmentStatus)) {
      logSyncDiagnostic({
        operation: 'CREATE_SHIPMENT',
        trackingId: canonicalTracking,
        actorUid: req.user.uid,
        idempotencyKey,
        attempt,
        statusCode: 400,
        durationMs: Date.now() - startedAt,
        error: 'Invalid shipment status.',
      });
      return res.status(400).json({ error: 'Invalid shipment status.' });
    }
    if (!SERVICE_TIERS.includes(rawTier as ServiceTier)) {
      logSyncDiagnostic({
        operation: 'CREATE_SHIPMENT',
        trackingId: canonicalTracking,
        actorUid: req.user.uid,
        idempotencyKey,
        attempt,
        statusCode: 400,
        durationMs: Date.now() - startedAt,
        error: 'Invalid service tier.',
      });
      return res.status(400).json({ error: 'Invalid service tier.' });
    }

    try {
      const shipment = sqlStore.createShipmentWithDetails({
        trackingId: str('trackingId'),
        status: rawStatus as ShipmentStatus,
        originCity: str('originCity'),
        destinationCity: str('destinationCity'),
        currentHub: str('currentHub'),
        estimatedDeliveryDate: str('estimatedDeliveryDate'),
        serviceTier: rawTier as ServiceTier,
        initialNote: str('initialNote'),
        milestoneId: str('milestoneId') || undefined,
        timestampIso: str('timestampIso') || undefined,
        recipientName: str('recipientName'),
        recipientPhone: str('recipientPhone'),
        recipientEmail: str('recipientEmail'),
        streetAddress: str('streetAddress'),
        internalDispatchNotes: str('internalDispatchNotes'),
        actorUid: req.user.uid,
        actorEmail: req.user.email || 'staff@swiftroutelogistics.example',
        idempotencyKey,
      });
      logSyncDiagnostic({
        operation: 'CREATE_SHIPMENT',
        trackingId: shipment.trackingId,
        actorUid: req.user.uid,
        idempotencyKey,
        attempt,
        statusCode: 201,
        durationMs: Date.now() - startedAt,
      });
      return res.status(201).json({ shipment });
    } catch (error) {
      const mapped = mapStoreError(error, 'Unable to create shipment.');
      logSyncDiagnostic({
        operation: 'CREATE_SHIPMENT',
        trackingId: canonicalTracking,
        actorUid: req.user.uid,
        idempotencyKey,
        attempt,
        statusCode: mapped.statusCode,
        durationMs: Date.now() - startedAt,
        error: mapped.message,
      });
      return res.status(mapped.statusCode).json({ error: mapped.message });
    }
  });

  app.patch(
    '/api/admin/shipments/:trackingId/milestone',
    requireStaffAuth,
    adminUserWriteLimiter,
    (req: AuthRequest, res: Response) => {
      if (!req.user) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      const startedAt = Date.now();
      const idempotencyKey = getIdempotencyKey(req);
      const attempt = getSyncAttempt(req);
      const rawId = typeof req.params.trackingId === 'string' ? req.params.trackingId : '';
      const canonical = normalizeTrackingId(rawId);
      if (!isValidTrackingId(canonical)) {
        logSyncDiagnostic({
          operation: 'APPEND_MILESTONE',
          trackingId: canonical || null,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: 400,
          durationMs: Date.now() - startedAt,
          error: 'Invalid tracking ID.',
        });
        return res.status(400).json({ error: 'Invalid tracking ID.' });
      }

      const existing = sqlStore.getPublicShipmentById(canonical);
      if (!existing) {
        logSyncDiagnostic({
          operation: 'APPEND_MILESTONE',
          trackingId: canonical,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: 404,
          durationMs: Date.now() - startedAt,
          error: 'Shipment not found.',
        });
        return res.status(404).json({ error: 'Shipment not found.' });
      }
      const isAuthorizedDemoUpdate =
        canonical === DEMO_TRACKING_ID && existing.createdByUid === 'system-demo-seed';
      if (
        !req.isSuperAdmin &&
        !isAuthorizedDemoUpdate &&
        existing.createdByUid !== req.user.uid
      ) {
        logSyncDiagnostic({
          operation: 'APPEND_MILESTONE',
          trackingId: canonical,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: 403,
          durationMs: Date.now() - startedAt,
          error: 'Forbidden',
        });
        return res.status(403).json({ error: 'Forbidden' });
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const str = (key: string) => (typeof body[key] === 'string' ? body[key] : '');
      const rawStatus = str('status');
      if (!SHIPMENT_STATUSES.includes(rawStatus as ShipmentStatus)) {
        logSyncDiagnostic({
          operation: 'APPEND_MILESTONE',
          trackingId: canonical,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: 400,
          durationMs: Date.now() - startedAt,
          error: 'Invalid shipment status.',
        });
        return res.status(400).json({ error: 'Invalid shipment status.' });
      }

      try {
        const updated = sqlStore.appendMilestone({
          trackingId: canonical,
          status: rawStatus as ShipmentStatus,
          currentHub: str('currentHub'),
          estimatedDeliveryDate: str('estimatedDeliveryDate'),
          note: str('note'),
          milestoneId: str('milestoneId') || undefined,
          timestampIso: str('timestampIso') || undefined,
          actorUid: req.user.uid,
          actorEmail: req.user.email || 'staff@swiftroutelogistics.example',
          idempotencyKey,
        });
        if (!updated) {
          logSyncDiagnostic({
            operation: 'APPEND_MILESTONE',
            trackingId: canonical,
            actorUid: req.user.uid,
            idempotencyKey,
            attempt,
            statusCode: 404,
            durationMs: Date.now() - startedAt,
            error: 'Shipment not found.',
          });
          return res.status(404).json({ error: 'Shipment not found.' });
        }
        logSyncDiagnostic({
          operation: 'APPEND_MILESTONE',
          trackingId: canonical,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: 200,
          durationMs: Date.now() - startedAt,
        });
        return res.json({ shipment: updated });
      } catch (error) {
        const mapped = mapStoreError(error, 'Unable to update milestone.');
        logSyncDiagnostic({
          operation: 'APPEND_MILESTONE',
          trackingId: canonical,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: mapped.statusCode,
          durationMs: Date.now() - startedAt,
          error: mapped.message,
        });
        return res.status(mapped.statusCode).json({ error: mapped.message });
      }
    },
  );

  app.patch(
    '/api/admin/shipments/:trackingId/private',
    requireStaffAuth,
    adminUserWriteLimiter,
    (req: AuthRequest, res: Response) => {
      if (!req.user) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      const startedAt = Date.now();
      const idempotencyKey = getIdempotencyKey(req);
      const attempt = getSyncAttempt(req);
      const rawId = typeof req.params.trackingId === 'string' ? req.params.trackingId : '';
      const canonical = normalizeTrackingId(rawId);
      if (!isValidTrackingId(canonical)) {
        logSyncDiagnostic({
          operation: 'UPDATE_PRIVATE_DETAILS',
          trackingId: canonical || null,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: 400,
          durationMs: Date.now() - startedAt,
          error: 'Invalid tracking ID.',
        });
        return res.status(400).json({ error: 'Invalid tracking ID.' });
      }

      const existing = sqlStore.getPublicShipmentById(canonical);
      if (!existing) {
        logSyncDiagnostic({
          operation: 'UPDATE_PRIVATE_DETAILS',
          trackingId: canonical,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: 404,
          durationMs: Date.now() - startedAt,
          error: 'Shipment not found.',
        });
        return res.status(404).json({ error: 'Shipment not found.' });
      }
      const isAuthorizedDemoPrivateUpdate =
        canonical === DEMO_TRACKING_ID && existing.createdByUid === 'system-demo-seed';
      if (
        !req.isSuperAdmin &&
        !isAuthorizedDemoPrivateUpdate &&
        existing.createdByUid !== req.user.uid
      ) {
        logSyncDiagnostic({
          operation: 'UPDATE_PRIVATE_DETAILS',
          trackingId: canonical,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: 403,
          durationMs: Date.now() - startedAt,
          error: 'Forbidden',
        });
        return res.status(403).json({ error: 'Forbidden' });
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const str = (key: string) => (typeof body[key] === 'string' ? body[key] : '');
      const privatePayload = {
        recipientName: str('recipientName'),
        recipientPhone: str('recipientPhone'),
        recipientEmail: str('recipientEmail'),
        streetAddress: str('streetAddress'),
        internalDispatchNotes: str('internalDispatchNotes'),
      };
      const validationErr = validatePrivateDetailsInput(privatePayload);
      if (validationErr) {
        logSyncDiagnostic({
          operation: 'UPDATE_PRIVATE_DETAILS',
          trackingId: canonical,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: 400,
          durationMs: Date.now() - startedAt,
          error: 'Recipient validation failed.',
        });
        return res.status(400).json({ error: validationErr });
      }

      try {
        const privateDetails = sqlStore.updatePrivateDetails({
          trackingId: canonical,
          ...privatePayload,
          actorUid: req.user.uid,
          actorEmail: req.user.email || 'staff@swiftroutelogistics.example',
          idempotencyKey,
        });
        if (!privateDetails) {
          logSyncDiagnostic({
            operation: 'UPDATE_PRIVATE_DETAILS',
            trackingId: canonical,
            actorUid: req.user.uid,
            idempotencyKey,
            attempt,
            statusCode: 404,
            durationMs: Date.now() - startedAt,
            error: 'Shipment not found.',
          });
          return res.status(404).json({ error: 'Shipment not found.' });
        }
        logSyncDiagnostic({
          operation: 'UPDATE_PRIVATE_DETAILS',
          trackingId: canonical,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: 200,
          durationMs: Date.now() - startedAt,
        });
        return res.json({ privateDetails });
      } catch (error) {
        const mapped = mapStoreError(error, 'Unable to save private details.');
        logSyncDiagnostic({
          operation: 'UPDATE_PRIVATE_DETAILS',
          trackingId: canonical,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: mapped.statusCode,
          durationMs: Date.now() - startedAt,
          error: mapped.message,
        });
        return res.status(mapped.statusCode).json({ error: mapped.message });
      }
    },
  );

  // Full atomic Firestore -> SQLite snapshot reconciliation endpoint
  app.put(
    '/api/admin/shipments/:trackingId/sync',
    requireStaffAuth,
    adminUserWriteLimiter,
    (req: AuthRequest, res: Response) => {
      if (!req.user) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      const startedAt = Date.now();
      const idempotencyKey = getIdempotencyKey(req);
      const attempt = getSyncAttempt(req);
      const rawId = typeof req.params.trackingId === 'string' ? req.params.trackingId : '';
      const canonical = normalizeTrackingId(rawId);
      if (!isValidTrackingId(canonical)) {
        logSyncDiagnostic({
          operation: 'RECONCILE_SHIPMENT',
          trackingId: canonical || null,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: 400,
          durationMs: Date.now() - startedAt,
          error: 'Invalid tracking ID.',
        });
        return res.status(400).json({ error: 'Invalid tracking ID.' });
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const str = (key: string) => (typeof body[key] === 'string' ? body[key] : '');
      const rawStatus = str('status');
      const rawTier = str('serviceTier') || SERVICE_TIERS[0];
      if (!SHIPMENT_STATUSES.includes(rawStatus as ShipmentStatus)) {
        logSyncDiagnostic({
          operation: 'RECONCILE_SHIPMENT',
          trackingId: canonical,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: 400,
          durationMs: Date.now() - startedAt,
          error: 'Invalid shipment status.',
        });
        return res.status(400).json({ error: 'Invalid shipment status.' });
      }
      if (!SERVICE_TIERS.includes(rawTier as ServiceTier)) {
        logSyncDiagnostic({
          operation: 'RECONCILE_SHIPMENT',
          trackingId: canonical,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: 400,
          durationMs: Date.now() - startedAt,
          error: 'Invalid service tier.',
        });
        return res.status(400).json({ error: 'Invalid service tier.' });
      }

      const rawMilestones = Array.isArray(body.milestones) ? body.milestones : [];
      const milestones: MilestoneEntry[] = rawMilestones
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          id: typeof item.id === 'string' ? item.id : '',
          status: (typeof item.status === 'string' ? item.status : '') as ShipmentStatus,
          hubCity: typeof item.hubCity === 'string' ? item.hubCity : '',
          note: typeof item.note === 'string' ? item.note : '',
          timestampIso: typeof item.timestampIso === 'string' ? item.timestampIso : '',
        }));

      let privateDetails:
        | {
            recipientName: string;
            recipientPhone: string;
            recipientEmail: string;
            streetAddress: string;
            internalDispatchNotes: string;
          }
        | undefined;

      if (body.privateDetails !== undefined && body.privateDetails !== null) {
        if (typeof body.privateDetails !== 'object' || Array.isArray(body.privateDetails)) {
          return res.status(400).json({ error: 'privateDetails must be a JSON object.' });
        }
        const priv = body.privateDetails as Record<string, unknown>;
        const pStr = (key: string) => (typeof priv[key] === 'string' ? priv[key] : '');
        privateDetails = {
          recipientName: pStr('recipientName'),
          recipientPhone: pStr('recipientPhone'),
          recipientEmail: pStr('recipientEmail'),
          streetAddress: pStr('streetAddress'),
          internalDispatchNotes: pStr('internalDispatchNotes'),
        };
      }

      try {
        const reconciled = sqlStore.reconcileShipmentFromSnapshot({
          trackingId: canonical,
          status: rawStatus as ShipmentStatus,
          originCity: str('originCity'),
          destinationCity: str('destinationCity'),
          currentHub: str('currentHub'),
          estimatedDeliveryDate: str('estimatedDeliveryDate'),
          serviceTier: rawTier as ServiceTier,
          milestones,
          privateDetails,
          actorUid: req.user.uid,
          actorEmail: req.user.email || 'staff@swiftroutelogistics.example',
          isSuperAdmin: Boolean(req.isSuperAdmin),
          idempotencyKey,
        });
        logSyncDiagnostic({
          operation: 'RECONCILE_SHIPMENT',
          trackingId: canonical,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: 200,
          durationMs: Date.now() - startedAt,
        });
        return res.json(reconciled);
      } catch (error) {
        const mapped = mapStoreError(error, 'Failed to reconcile shipment snapshot.');
        logSyncDiagnostic({
          operation: 'RECONCILE_SHIPMENT',
          trackingId: canonical,
          actorUid: req.user.uid,
          idempotencyKey,
          attempt,
          statusCode: mapped.statusCode,
          durationMs: Date.now() - startedAt,
          error: mapped.message,
        });
        return res.status(mapped.statusCode).json({ error: mapped.message });
      }
    },
  );

  app.post(
    '/api/admin/staff',
    requireSuperAdmin,
    adminUserWriteLimiter,
    (req: AuthRequest, res: Response) => {
      const startedAt = Date.now();
      const idempotencyKey = getIdempotencyKey(req);
      const attempt = getSyncAttempt(req);
      const actorUid = req.user?.uid || 'super-admin';
      const body = (req.body || {}) as Record<string, unknown>;
      const uid = typeof body.uid === 'string' ? body.uid.trim() : '';
      const email = typeof body.email === 'string' ? body.email.trim() : '';
      const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';

      if (body.role !== undefined && body.role !== 'dispatcher') {
        logSyncDiagnostic({
          operation: 'UPSERT_STAFF',
          trackingId: null,
          actorUid,
          idempotencyKey,
          attempt,
          statusCode: 403,
          durationMs: Date.now() - startedAt,
          error: 'Privilege escalation attempt rejected.',
        });
        return res.status(403).json({
          error: 'Forbidden: Only dispatcher roles may be provisioned through this endpoint.',
        });
      }
      if (body.active === false) {
        return res.status(400).json({
          error: 'Provisioned staff accounts must start active.',
        });
      }
      if (
        uid === actorUid ||
        email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
      ) {
        return res.status(403).json({
          error: 'Forbidden: Cannot overwrite or reassign super administrator identity.',
        });
      }
      if (!uid || !email || !displayName) {
        logSyncDiagnostic({
          operation: 'UPSERT_STAFF',
          trackingId: null,
          actorUid,
          idempotencyKey,
          attempt,
          statusCode: 400,
          durationMs: Date.now() - startedAt,
          error: 'uid, email, and displayName are required.',
        });
        return res.status(400).json({ error: 'uid, email, and displayName are required.' });
      }
      const validationErr = validateStaffMemberInput({ uid, email, displayName });
      if (validationErr) {
        logSyncDiagnostic({
          operation: 'UPSERT_STAFF',
          trackingId: null,
          actorUid,
          idempotencyKey,
          attempt,
          statusCode: 400,
          durationMs: Date.now() - startedAt,
          error: validationErr,
        });
        return res.status(400).json({ error: validationErr });
      }

    try {
      const record = sqlStore.upsertStaffUser(
        {
          uid,
          email,
          displayName,
          role: 'dispatcher',
          active: true,
        },
        {
          idempotencyKey,
          actorUid,
          actorEmail: req.user?.email || 'super-admin@swiftroutelogistics.example',
        },
      );
      logSyncDiagnostic({
        operation: 'UPSERT_STAFF',
        trackingId: null,
        actorUid,
        idempotencyKey,
        attempt,
        statusCode: 201,
        durationMs: Date.now() - startedAt,
      });
      return res.status(201).json({ staff: record });
    } catch (error) {
      const mapped = mapStoreError(error, 'Failed to authorize dispatcher.');
      logSyncDiagnostic({
        operation: 'UPSERT_STAFF',
        trackingId: null,
        actorUid,
        idempotencyKey,
        attempt,
        statusCode: mapped.statusCode,
        durationMs: Date.now() - startedAt,
        error: mapped.message,
      });
      return res.status(mapped.statusCode).json({ error: mapped.message });
    }
  });

  app.get('/api/admin/audit', requireStaffAuth, (req: AuthRequest, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    try {
      const logs = req.isSuperAdmin
        ? sqlStore.listAuditLogs(30)
        : sqlStore.listAuditLogsForActor(req.user.uid, 30);
      return res.json({ logs });
    } catch {
      return res.status(500).json({ error: 'Unable to fetch audit log.' });
    }
  });

  app.get(
    '/api/admin/shipments/:trackingId/audit',
    requireStaffAuth,
    (req: AuthRequest, res: Response) => {
      if (!req.user) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      const rawId = typeof req.params.trackingId === 'string' ? req.params.trackingId : '';
      const canonical = normalizeTrackingId(rawId);
      if (!isValidTrackingId(canonical)) {
        return res.status(400).json({ error: 'Invalid tracking ID.' });
      }

      try {
        const shipment = sqlStore.getPublicShipmentById(canonical);
        if (!shipment) {
          return res.status(404).json({ error: 'Shipment not found.' });
        }
        if (!req.isSuperAdmin && shipment.createdByUid !== req.user.uid) {
          return res.status(403).json({ error: 'Forbidden' });
        }
        const logs = sqlStore.listAuditLogsForShipment(
          canonical,
          req.user.uid,
          Boolean(req.isSuperAdmin),
          200,
        );
        return res.json({ logs });
      } catch (error) {
        if (error instanceof AuthorizationError) {
          return res.status(403).json({ error: 'Forbidden' });
        }
        return res.status(500).json({ error: 'Unable to fetch shipment audit log.' });
      }
    },
  );

  app.use('/api', (_req: Request, res: Response) => {
    return res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      return next(err);
    }
    const errObj = err as { status?: unknown; statusCode?: unknown; type?: unknown } | undefined;
    const rawStatus =
      typeof errObj?.status === 'number'
        ? errObj.status
        : typeof errObj?.statusCode === 'number'
          ? errObj.statusCode
          : undefined;
    if (errObj?.type === 'entity.too.large' || rawStatus === 413) {
      return res.status(413).json({ error: 'Request payload exceeds maximum allowed size.' });
    }
    if (err instanceof SyntaxError && 'body' in err) {
      return res.status(400).json({ error: 'Malformed JSON request payload.' });
    }
    if (typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus < 500) {
      return res.status(rawStatus).json({ error: 'Invalid or malformed request payload.' });
    }
    console.error('Unhandled API middleware error:', err);
    return res.status(500).json({ error: 'Internal server error.' });
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distCandidates = options.distDirOverride
      ? [options.distDirOverride]
      : [
          path.resolve(__dirname, 'dist'),
          path.resolve(process.cwd(), 'dist'),
        ];
    const distDir =
      distCandidates.find((candidate) => fs.existsSync(candidate)) ?? distCandidates[0];
    const indexFile = path.join(distDir, 'index.html');
    if (!fs.existsSync(indexFile)) {
      console.warn(`Production build missing at ${indexFile}. Run "npm run build" before starting.`);
    }

    app.use(
      express.static(distDir, {
        maxAge: '365d',
        immutable: true,
        setHeaders(res, filePath) {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/assets/')) {
        return res.status(404).end();
      }
      if (fs.existsSync(indexFile)) {
        res.setHeader('Cache-Control', 'no-cache');
        return res.sendFile(indexFile);
      }
      return res.status(404).send('Production build missing. Run npm run build.');
    });
  }

  return { app, sqlStore };
}

export async function startServer() {
  const parsedPort = Number.parseInt(process.env.PORT ?? '', 10);
  const port =
    Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
      ? parsedPort
      : 3000;
  const { app, sqlStore } = await createSwiftRouteApp();

  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`SwiftRoute Logistics server listening on http://0.0.0.0:${port}`);
  });

  let isShuttingDown = false;
  const shutdown = (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`Received ${signal}. Closing SwiftRoute Logistics server gracefully...`);
    server.close(() => {
      sqlStore.close();
      process.exit(0);
    });
    setTimeout(() => {
      sqlStore.close();
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

const isDirectEntry =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === __filename;

if (isDirectEntry) {
  startServer().catch((err) => {
    console.error('Failed to start SwiftRoute Logistics server:', err);
    process.exit(1);
  });
}

