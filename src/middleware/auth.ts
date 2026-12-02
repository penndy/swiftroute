import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { getSqlStore, type SwiftRouteSqlStore } from '../db/sqlite.ts';
import { adminAuth } from '../lib/firebase-admin.ts';

export const BOOTSTRAPPED_ADMIN_EMAIL = 'ziggypigy622@gmail.com';
const MAX_BEARER_TOKEN_LENGTH = 8192;

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  isSuperAdmin?: boolean;
  staffRole?: 'super_admin' | 'dispatcher';
}

export function isBootstrappedAdminToken(token: DecodedIdToken): boolean {
  return (
    token.email_verified === true &&
    typeof token.email === 'string' &&
    token.email.trim().toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
  );
}

export function authorizeDecodedStaffToken(
  decodedToken: DecodedIdToken,
  store: Pick<SwiftRouteSqlStore, 'getStaffUserByUid' | 'upsertStaffUser'>,
):
  | { ok: true; isSuperAdmin: boolean; staffRole: 'super_admin' | 'dispatcher' }
  | { ok: false; statusCode: number; error: string } {
  if (
    !decodedToken.uid ||
    typeof decodedToken.uid !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(decodedToken.uid)
  ) {
    return { ok: false, statusCode: 401, error: 'Unauthorized: Invalid account identifier.' };
  }

  const tokenEmail =
    typeof decodedToken.email === 'string' ? decodedToken.email.trim().toLowerCase() : '';
  if (!tokenEmail || decodedToken.email_verified !== true) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Forbidden: Verified email address is required for dispatch access.',
    };
  }

  const superAdmin = isBootstrappedAdminToken(decodedToken);
  if (superAdmin) {
    store.upsertStaffUser({
      uid: decodedToken.uid,
      email: tokenEmail,
      displayName:
        typeof decodedToken.name === 'string' && decodedToken.name.trim()
          ? decodedToken.name.trim().slice(0, 80)
          : 'Super Admin',
      role: 'super_admin',
      active: true,
    });
    return { ok: true, isSuperAdmin: true, staffRole: 'super_admin' };
  }

  const staffRecord = store.getStaffUserByUid(decodedToken.uid);
  if (!staffRecord) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Forbidden: Account is not listed in the authorized dispatch registry.',
    };
  }
  if (!staffRecord.active) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Forbidden: Staff dispatch account is inactive.',
    };
  }
  if (staffRecord.email.trim().toLowerCase() !== tokenEmail) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Forbidden: Staff email does not match authorized dispatch registry.',
    };
  }

  // Super admin privilege is granted strictly via verified bootstrapped identity, never client/DB escalation
  return { ok: true, isSuperAdmin: false, staffRole: 'dispatcher' };
}

export interface StaffAuthDeps {
  verifyIdToken?: (token: string) => Promise<DecodedIdToken>;
  getStore?: () => Pick<SwiftRouteSqlStore, 'getStaffUserByUid' | 'upsertStaffUser'>;
}

export function createStaffAuthMiddlewares(deps: StaffAuthDeps = {}) {
  const verifyToken =
    deps.verifyIdToken ?? ((token: string) => adminAuth.verifyIdToken(token));
  const resolveStore = deps.getStore ?? (() => getSqlStore());

  const requireStaffAuth = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Unauthorized: Missing authentication token.' });
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token || token.length > MAX_BEARER_TOKEN_LENGTH) {
      return res.status(401).json({ error: 'Unauthorized: Invalid authentication token.' });
    }

    try {
      const decodedToken = await verifyToken(token);
      const store = resolveStore();
      const authResult = authorizeDecodedStaffToken(decodedToken, store);
      if (!authResult.ok) {
        return res.status(authResult.statusCode).json({ error: authResult.error });
      }

      req.user = decodedToken;
      req.isSuperAdmin = authResult.isSuperAdmin;
      req.staffRole = authResult.staffRole;
      return next();
    } catch {
      console.warn('Firebase ID token verification failed.');
      return res.status(401).json({ error: 'Unauthorized: Invalid authentication token.' });
    }
  };

  const requireSuperAdmin = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ) => {
    await requireStaffAuth(req, res, () => {
      if (res.headersSent) return;
      if (!req.user || !req.isSuperAdmin || req.staffRole !== 'super_admin') {
        return res.status(403).json({
          error: 'Forbidden: Super administrator privileges are required.',
        });
      }
      return next();
    });
  };

  return { requireStaffAuth, requireSuperAdmin };
}

const defaultStaffMiddlewares = createStaffAuthMiddlewares();
export const requireStaffAuth = defaultStaffMiddlewares.requireStaffAuth;
export const requireSuperAdmin = defaultStaffMiddlewares.requireSuperAdmin;
