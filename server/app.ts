import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import {
  PHARMACIES,
  PHARMACY_MAP,
  isPharmacyId,
  type AuthRole,
  type AuthUser,
} from '../src/types/pharmacies.js';
import type {
  AuthData,
  StoredAdminAccount,
  StoredPasswordHash,
  StoredPharmacistAccount,
  Store,
} from './store.js';

const SESSION_TTL_MS = 1000 * 60 * 60 * 24; // 24 hours
const RATE_LIMIT_WINDOW_MS = 1000 * 60 * 5; // 5 minutes
const RATE_LIMIT_MAX_ATTEMPTS = 12;

const ADMIN_PHARMACY_NAME = 'All Pharmacies (Admin)';

function hashPassword(plain: string): StoredPasswordHash {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(plain, salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(plain: string, stored: StoredPasswordHash): boolean {
  try {
    const derived = crypto.scryptSync(plain, stored.salt, 64);
    const expected = Buffer.from(stored.hash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function safeEqualStrings(a: string, b: string): boolean {
  const aHash = crypto.createHash('sha256').update(a).digest();
  const bHash = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(aHash, bHash);
}

function hasEnvAdmin(): boolean {
  return Boolean(
    process.env.ADMIN_USERNAME &&
      process.env.ADMIN_USERNAME.trim().length > 0 &&
      process.env.ADMIN_PASSCODE &&
      process.env.ADMIN_PASSCODE.length >= 6
  );
}

function isAdminConfigured(auth: AuthData): boolean {
  return hasEnvAdmin() || Boolean(auth.admin);
}

function normalizeUsername(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

function isValidUsername(name: string): boolean {
  return name.length >= 3 && name.length <= 48 && /^[a-zA-Z0-9._-]+$/.test(name);
}

function isValidPassword(pw: unknown): pw is string {
  return typeof pw === 'string' && pw.length >= 6 && pw.length <= 128;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

function toSafePharmacist(p: StoredPharmacistAccount) {
  return {
    id: p.id,
    pharmacyId: p.pharmacyId,
    pharmacyName: PHARMACY_MAP[p.pharmacyId].name,
    username: p.username,
    displayName: p.displayName,
    active: p.active,
    createdAtIso: p.createdAtIso,
  };
}

function adminToAuthUser(admin: StoredAdminAccount): AuthUser {
  return {
    id: admin.id,
    username: admin.username,
    displayName: admin.displayName,
    role: 'admin',
    pharmacyId: null,
    pharmacyName: ADMIN_PHARMACY_NAME,
  };
}

function envAdminUser(): AuthUser {
  return {
    id: 'adm_env',
    username: process.env.ADMIN_USERNAME!.trim(),
    displayName: 'Pharmacy Administrator',
    role: 'admin',
    pharmacyId: null,
    pharmacyName: ADMIN_PHARMACY_NAME,
  };
}

function isValidPharmacyPayload(body: unknown): body is Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const obj = body as Record<string, unknown>;
  if (!Array.isArray(obj.catalog) || obj.catalog.length > 2000) return false;
  if (!obj.sheets || typeof obj.sheets !== 'object' || Array.isArray(obj.sheets)) return false;
  if (!obj.profile || typeof obj.profile !== 'object' || Array.isArray(obj.profile)) return false;
  if (obj.receipts !== undefined && (!Array.isArray(obj.receipts) || obj.receipts.length > 5000)) {
    return false;
  }
  return true;
}

interface AuthedRequest extends Request {
  authUser?: AuthUser;
  authToken?: string;
}

/** Express 4 does not forward rejected promises to the error handler; this does. */
function asyncRoute(
  fn: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<void>
): RequestHandler {
  return (req, res, next) => {
    fn(req as AuthedRequest, res, next).catch(next);
  };
}

export const DATABASE_MISSING_MESSAGE =
  'The online database is not connected yet. In Vercel, connect a Supabase (Postgres) or Upstash Redis database to this project under Storage, then redeploy.';

/**
 * Builds the API. `store` is null when no database is configured on a host without a
 * persistent disk (Vercel): every API call then answers 503 instead of silently falling
 * back to per-browser storage.
 */
export function createApiApp(store: Store | null): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  if (!store) {
    app.use('/api', (_req, res) => {
      res.status(503).json({ error: DATABASE_MISSING_MESSAGE });
    });
    return app;
  }

  app.use(express.json({ limit: '4mb' }));

  const issueSession = async (user: AuthUser): Promise<string> => {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    await store.setSession(token, { user, issuedAtMs: now, expiresAtMs: now + SESSION_TTL_MS });
    return token;
  };

  /** Rate-limits a bucket; returns false (and answers 429) when the limit is hit. */
  const allowAttempt = async (bucketKey: string, res: Response, message: string) => {
    const count = await store.hitRateLimit(bucketKey, RATE_LIMIT_WINDOW_MS);
    if (count > RATE_LIMIT_MAX_ATTEMPTS) {
      res.status(429).json({ error: message });
      return false;
    }
    return true;
  };

  /**
   * Validates the bearer token and re-checks the account behind it, so a deleted,
   * deactivated or password-reset account loses access immediately.
   */
  const requireAuth = asyncRoute(async (req, res, next) => {
    const token = extractBearerToken(req);
    const session = token ? await store.getSession(token) : null;
    if (!token || !session || Date.now() > session.expiresAtMs) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }

    const auth = await store.readAuth();
    const { user } = session;
    let stillValid = false;
    if (user.role === 'admin') {
      stillValid =
        (user.id === 'adm_env' && hasEnvAdmin()) ||
        (!hasEnvAdmin() && Boolean(auth.admin) && auth.admin!.id === user.id);
    } else {
      const acct = auth.pharmacists.find((p) => p.id === user.id);
      stillValid =
        Boolean(acct) &&
        acct!.active &&
        session.issuedAtMs >= (acct!.sessionsValidAfterMs ?? 0);
    }
    if (!stillValid) {
      await store.deleteSession(token);
      res.status(401).json({ error: 'Your session has ended. Please sign in again.' });
      return;
    }

    req.authUser = user;
    req.authToken = token;
    next();
  });

  const requireAdmin: RequestHandler = (req, res, next) => {
    requireAuth(req, res, (err?: unknown) => {
      if (err) {
        next(err);
        return;
      }
      if ((req as AuthedRequest).authUser?.role !== 'admin') {
        res.status(403).json({ error: 'Administrator access required.' });
        return;
      }
      next();
    });
  };

  // Public auth status — never exposes usernames, hashes, or admin details
  app.get(
    '/api/auth/status',
    asyncRoute(async (_req, res) => {
      const auth = await store.readAuth();
      res.json({
        pharmacies: PHARMACIES,
        adminConfigured: isAdminConfigured(auth),
        authRequired: true,
      });
    })
  );

  // One-time first-run admin setup when no admin exists yet
  app.post(
    '/api/auth/setup-admin',
    asyncRoute(async (req, res) => {
      const ip = req.ip || 'unknown';
      if (!(await allowAttempt(`setup:${ip}`, res, 'Too many attempts. Please wait a few minutes.'))) {
        return;
      }

      const username = normalizeUsername(req.body?.username);
      const displayName =
        typeof req.body?.displayName === 'string' && req.body.displayName.trim()
          ? req.body.displayName.trim().slice(0, 80)
          : 'Pharmacy Administrator';
      const password = req.body?.password;

      if (!isValidUsername(username)) {
        res.status(400).json({
          error: 'Username must be 3–48 characters (letters, numbers, dot, underscore, or hyphen).',
        });
        return;
      }
      if (!isValidPassword(password)) {
        res.status(400).json({ error: 'Password must be at least 6 characters.' });
        return;
      }

      const auth = await store.readAuth();
      if (isAdminConfigured(auth) || !(await store.claimAdminSetup())) {
        res.status(409).json({ error: 'Admin account is already configured.' });
        return;
      }

      const adminRecord: StoredAdminAccount = {
        id: `adm_${crypto.randomBytes(8).toString('hex')}`,
        usernameLower: username.toLowerCase(),
        username,
        displayName,
        password: hashPassword(password),
        createdAtIso: new Date().toISOString(),
      };

      try {
        await store.writeAuth({ ...(await store.readAuth()), admin: adminRecord });
      } catch (err) {
        await store.releaseAdminSetup().catch(() => undefined);
        console.error('Failed to persist admin account:', err);
        res.status(500).json({ error: 'Unable to save the admin account. Please try again.' });
        return;
      }

      const authUser = adminToAuthUser(adminRecord);
      const token = await issueSession(authUser);
      res.status(201).json({ token, user: authUser });
    })
  );

  // Login (strictly isolated by pharmacyId for pharmacists; separate scope for admin)
  app.post(
    '/api/auth/login',
    asyncRoute(async (req, res) => {
      const scope: string = req.body?.scope === 'admin' ? 'admin' : 'pharmacy';
      const username = normalizeUsername(req.body?.username);
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const pharmacyIdRaw = req.body?.pharmacyId;
      const ip = req.ip || 'unknown';
      const bucketKey = `login:${ip}:${scope}:${scope === 'pharmacy' ? String(pharmacyIdRaw ?? '') : 'admin'}:${username.toLowerCase()}`;

      if (
        !(await allowAttempt(
          bucketKey,
          res,
          'Too many failed sign-in attempts. Please wait 5 minutes.'
        ))
      ) {
        return;
      }

      if (!username || !password) {
        res.status(400).json({ error: 'Please enter both username and password.' });
        return;
      }

      const auth = await store.readAuth();
      const usernameLower = username.toLowerCase();

      const matchAdminAccount = (): AuthUser | null => {
        if (hasEnvAdmin()) {
          const envUser = process.env.ADMIN_USERNAME!.trim().toLowerCase();
          const envPass = process.env.ADMIN_PASSCODE!;
          return safeEqualStrings(usernameLower, envUser) && safeEqualStrings(password, envPass)
            ? envAdminUser()
            : null;
        }
        if (
          auth.admin &&
          safeEqualStrings(usernameLower, auth.admin.usernameLower) &&
          verifyPassword(password, auth.admin.password)
        ) {
          return adminToAuthUser(auth.admin);
        }
        return null;
      };

      const succeed = async (user: AuthUser) => {
        await store.clearRateLimit(bucketKey);
        const token = await issueSession(user);
        res.json({ token, user });
      };

      if (scope === 'admin') {
        if (!isAdminConfigured(auth)) {
          res.status(400).json({ error: 'Admin account has not been configured yet.' });
          return;
        }
        const matchedAdmin = matchAdminAccount();
        if (!matchedAdmin) {
          res.status(401).json({ error: 'Invalid credentials.' });
          return;
        }
        await succeed(matchedAdmin);
        return;
      }

      // Strict pharmacy-scoped pharmacist authentication
      if (!isPharmacyId(pharmacyIdRaw)) {
        res.status(400).json({ error: 'Please select a valid pharmacy.' });
        return;
      }

      const account = auth.pharmacists.find(
        (p) => p.pharmacyId === pharmacyIdRaw && p.usernameLower === usernameLower
      );

      if (account && account.active && verifyPassword(password, account.password)) {
        await succeed({
          id: account.id,
          username: account.username,
          displayName: account.displayName,
          role: 'pharmacist' as AuthRole,
          pharmacyId: account.pharmacyId,
          pharmacyName: PHARMACY_MAP[account.pharmacyId].name,
        });
        return;
      }

      // Allow the single configured Admin to sign in from the main Login Please form too
      const matchedAdmin = matchAdminAccount();
      if (matchedAdmin) {
        await succeed(matchedAdmin);
        return;
      }

      res.status(401).json({ error: 'Invalid username or password for the selected pharmacy.' });
    })
  );

  app.post(
    '/api/auth/logout',
    asyncRoute(async (req, res) => {
      const token = extractBearerToken(req);
      if (token) await store.deleteSession(token);
      res.json({ ok: true });
    })
  );

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.authUser });
  });

  // Admin-only pharmacist account management
  app.get(
    '/api/admin/users',
    requireAdmin,
    asyncRoute(async (_req, res) => {
      const auth = await store.readAuth();
      const users = auth.pharmacists
        .map(toSafePharmacist)
        .sort(
          (a, b) =>
            a.pharmacyName.localeCompare(b.pharmacyName) || a.username.localeCompare(b.username)
        );
      res.json({ users });
    })
  );

  app.post(
    '/api/admin/users',
    requireAdmin,
    asyncRoute(async (req, res) => {
      const pharmacyIdRaw = req.body?.pharmacyId;
      const username = normalizeUsername(req.body?.username);
      const displayName =
        typeof req.body?.displayName === 'string' && req.body.displayName.trim()
          ? req.body.displayName.trim().slice(0, 80)
          : username;
      const password = req.body?.password;

      if (!isPharmacyId(pharmacyIdRaw)) {
        res.status(400).json({ error: 'Please select a valid pharmacy.' });
        return;
      }
      if (!isValidUsername(username)) {
        res.status(400).json({
          error: 'Username must be 3–48 characters (letters, numbers, dot, underscore, or hyphen).',
        });
        return;
      }
      if (!isValidPassword(password)) {
        res.status(400).json({ error: 'Password must be at least 6 characters.' });
        return;
      }

      const auth = await store.readAuth();
      const usernameLower = username.toLowerCase();
      const duplicate = auth.pharmacists.some(
        (p) => p.pharmacyId === pharmacyIdRaw && p.usernameLower === usernameLower
      );
      if (duplicate) {
        res.status(409).json({
          error: `Username "${username}" already exists in ${PHARMACY_MAP[pharmacyIdRaw].name}.`,
        });
        return;
      }

      const record: StoredPharmacistAccount = {
        id: `phr_${crypto.randomBytes(8).toString('hex')}`,
        pharmacyId: pharmacyIdRaw,
        usernameLower,
        username,
        displayName,
        password: hashPassword(password),
        active: true,
        createdAtIso: new Date().toISOString(),
      };

      auth.pharmacists.push(record);
      await store.writeAuth(auth);
      res.status(201).json({ user: toSafePharmacist(record) });
    })
  );

  app.patch(
    '/api/admin/users/:id',
    requireAdmin,
    asyncRoute(async (req, res) => {
      const targetId = String(req.params.id || '');
      const auth = await store.readAuth();
      const idx = auth.pharmacists.findIndex((p) => p.id === targetId);
      if (idx === -1) {
        res.status(404).json({ error: 'Pharmacist account not found.' });
        return;
      }

      const updated: StoredPharmacistAccount = { ...auth.pharmacists[idx] };
      let revokeSessions = false;

      if (typeof req.body?.displayName === 'string' && req.body.displayName.trim()) {
        updated.displayName = req.body.displayName.trim().slice(0, 80);
      }

      if (typeof req.body?.active === 'boolean') {
        updated.active = req.body.active;
        if (!updated.active) revokeSessions = true;
      }

      if (req.body?.password !== undefined && req.body?.password !== '') {
        if (!isValidPassword(req.body.password)) {
          res.status(400).json({ error: 'New password must be at least 6 characters.' });
          return;
        }
        updated.password = hashPassword(req.body.password);
        revokeSessions = true;
      }

      if (revokeSessions) {
        updated.sessionsValidAfterMs = Date.now();
      }

      auth.pharmacists[idx] = updated;
      await store.writeAuth(auth);
      res.json({ user: toSafePharmacist(updated) });
    })
  );

  app.delete(
    '/api/admin/users/:id',
    requireAdmin,
    asyncRoute(async (req, res) => {
      const targetId = String(req.params.id || '');
      const auth = await store.readAuth();
      const idx = auth.pharmacists.findIndex((p) => p.id === targetId);
      if (idx === -1) {
        res.status(404).json({ error: 'Pharmacist account not found.' });
        return;
      }
      auth.pharmacists.splice(idx, 1);
      await store.writeAuth(auth);
      res.json({ ok: true });
    })
  );

  // Strictly isolated per-pharmacy data endpoints
  app.get(
    '/api/pharmacies/:pharmacyId/data',
    requireAuth,
    asyncRoute(async (req, res) => {
      const pharmacyIdRaw = req.params.pharmacyId;
      if (!isPharmacyId(pharmacyIdRaw)) {
        res.status(400).json({ error: 'Invalid pharmacy identifier.' });
        return;
      }
      if (req.authUser!.role !== 'admin' && req.authUser!.pharmacyId !== pharmacyIdRaw) {
        res.status(403).json({ error: 'Access denied to another pharmacy dataset.' });
        return;
      }
      const snapshot = await store.readPharmacy(pharmacyIdRaw);
      res.json({ pharmacyId: pharmacyIdRaw, data: snapshot });
    })
  );

  app.put(
    '/api/pharmacies/:pharmacyId/data',
    requireAuth,
    asyncRoute(async (req, res) => {
      const pharmacyIdRaw = req.params.pharmacyId;
      if (!isPharmacyId(pharmacyIdRaw)) {
        res.status(400).json({ error: 'Invalid pharmacy identifier.' });
        return;
      }
      if (req.authUser!.role !== 'admin' && req.authUser!.pharmacyId !== pharmacyIdRaw) {
        res.status(403).json({ error: 'Access denied to another pharmacy dataset.' });
        return;
      }
      if (!isValidPharmacyPayload(req.body)) {
        res.status(400).json({ error: 'Invalid pharmacy data payload.' });
        return;
      }
      await store.writePharmacy(pharmacyIdRaw, {
        ...req.body,
        updatedAtIso: new Date().toISOString(),
      });
      res.json({ ok: true, pharmacyId: pharmacyIdRaw });
    })
  );

  // Reject unknown API routes with JSON 404
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Ensure API errors always return JSON instead of HTML stack traces
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api')) {
      console.error('API error:', err);
      if ((err as { type?: string })?.type === 'entity.too.large') {
        res.status(413).json({ error: 'This data is too large to save in one request.' });
        return;
      }
      res.status(500).json({ error: 'Internal server error. Please try again.' });
      return;
    }
    next(err);
  });

  return app;
}
