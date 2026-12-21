import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { PHARMACIES, PHARMACY_MAP, isPharmacyId, type AuthRole, type AuthUser, type PharmacyId } from './src/types/pharmacies.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const DATA_DIR = path.resolve(__dirname, '.data');
const STORE_PATH = path.resolve(DATA_DIR, 'medstock_store.json');
const SESSION_TTL_MS = 1000 * 60 * 60 * 24; // 24 hours
const RATE_LIMIT_WINDOW_MS = 1000 * 60 * 5; // 5 minutes
const RATE_LIMIT_MAX_ATTEMPTS = 12;

interface StoredPasswordHash {
  salt: string;
  hash: string;
}

interface StoredAdminAccount {
  id: string;
  usernameLower: string;
  username: string;
  displayName: string;
  password: StoredPasswordHash;
  createdAtIso: string;
}

interface StoredPharmacistAccount {
  id: string;
  pharmacyId: PharmacyId;
  usernameLower: string;
  username: string;
  displayName: string;
  password: StoredPasswordHash;
  active: boolean;
  createdAtIso: string;
}

interface StoredDataFile {
  version: number;
  admin: StoredAdminAccount | null;
  pharmacists: StoredPharmacistAccount[];
  pharmacyData: Partial<Record<PharmacyId, unknown>>;
}

interface SessionRecord {
  user: AuthUser;
  expiresAtMs: number;
}

interface RateBucket {
  count: number;
  resetAtMs: number;
}

interface MathChallengeRecord {
  answer: number;
  expiresAtMs: number;
}

const CHALLENGE_TTL_MS = 1000 * 60 * 5; // 5 minutes
const sessions = new Map<string, SessionRecord>();
const loginBuckets = new Map<string, RateBucket>();
const mathChallenges = new Map<string, MathChallengeRecord>();

function issueMathChallenge(): { challengeId: string; question: string } {
  if (mathChallenges.size > 2000) {
    const oldestKey = mathChallenges.keys().next().value;
    if (oldestKey) mathChallenges.delete(oldestKey);
  }
  const a = crypto.randomInt(2, 10);
  const b = crypto.randomInt(1, 9);
  const challengeId = crypto.randomBytes(16).toString('base64url');
  mathChallenges.set(challengeId, {
    answer: a + b,
    expiresAtMs: Date.now() + CHALLENGE_TTL_MS,
  });
  return { challengeId, question: `What is ${a} + ${b} = ?` };
}

function consumeMathChallenge(challengeId: unknown, rawAnswer: unknown): boolean {
  if (typeof challengeId !== 'string' || !challengeId) return false;
  const record = mathChallenges.get(challengeId);
  mathChallenges.delete(challengeId); // Single-use: always consume immediately
  if (!record || Date.now() > record.expiresAtMs) return false;
  const answerStr = typeof rawAnswer === 'string' ? rawAnswer.trim() : String(rawAnswer ?? '').trim();
  if (!/^\d{1,3}$/.test(answerStr)) return false;
  return Number(answerStr) === record.answer;
}

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function createEmptyStore(): StoredDataFile {
  return {
    version: 1,
    admin: null,
    pharmacists: [],
    pharmacyData: {},
  };
}

function readStore(): StoredDataFile {
  try {
    ensureDataDir();
    if (!fs.existsSync(STORE_PATH)) {
      return createEmptyStore();
    }
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredDataFile>;
    return {
      version: 1,
      admin: parsed.admin ?? null,
      pharmacists: Array.isArray(parsed.pharmacists) ? parsed.pharmacists : [],
      pharmacyData: parsed.pharmacyData && typeof parsed.pharmacyData === 'object' ? parsed.pharmacyData : {},
    };
  } catch (err) {
    console.error('Failed to read store file:', err);
    return createEmptyStore();
  }
}

function writeStore(data: StoredDataFile): void {
  ensureDataDir();
  const tmpPath = `${STORE_PATH}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, STORE_PATH);
}

let store: StoredDataFile = readStore();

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

function isAdminConfigured(): boolean {
  return hasEnvAdmin() || Boolean(store.admin);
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

function issueSession(user: AuthUser): string {
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.set(token, {
    user,
    expiresAtMs: Date.now() + SESSION_TTL_MS,
  });
  return token;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

function getAuthenticatedUser(req: Request): { token: string; user: AuthUser } | null {
  const token = extractBearerToken(req);
  if (!token) return null;
  const record = sessions.get(token);
  if (!record) return null;
  if (Date.now() > record.expiresAtMs) {
    sessions.delete(token);
    return null;
  }
  return { token, user: record.user };
}

function revokeUserSessions(userId: string): void {
  for (const [tok, rec] of sessions.entries()) {
    if (rec.user.id === userId) {
      sessions.delete(tok);
    }
  }
}

function checkRateLimit(bucketKey: string): boolean {
  const now = Date.now();
  const existing = loginBuckets.get(bucketKey);
  if (!existing || now > existing.resetAtMs) {
    loginBuckets.set(bucketKey, { count: 1, resetAtMs: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (existing.count >= RATE_LIMIT_MAX_ATTEMPTS) {
    return false;
  }
  existing.count += 1;
  return true;
}

function clearRateLimit(bucketKey: string): void {
  loginBuckets.delete(bucketKey);
}

// Periodically purge expired sessions & rate limit buckets
setInterval(() => {
  const now = Date.now();
  for (const [tok, rec] of sessions.entries()) {
    if (now > rec.expiresAtMs) sessions.delete(tok);
  }
  for (const [key, bucket] of loginBuckets.entries()) {
    if (now > bucket.resetAtMs) loginBuckets.delete(key);
  }
  for (const [cid, rec] of mathChallenges.entries()) {
    if (now > rec.expiresAtMs) mathChallenges.delete(cid);
  }
}, 1000 * 60 * 10).unref();

interface AuthedRequest extends Request {
  authUser?: AuthUser;
  authToken?: string;
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const session = getAuthenticatedUser(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  req.authUser = session.user;
  req.authToken = session.token;
  next();
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (req.authUser?.role !== 'admin') {
      res.status(403).json({ error: 'Administrator access required.' });
      return;
    }
    next();
  });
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

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '10mb' }));

  // Public auth status — never exposes usernames, hashes, or admin details
  app.get('/api/auth/status', (_req, res) => {
    res.json({
      pharmacies: PHARMACIES,
      adminConfigured: isAdminConfigured(),
      authRequired: true,
    });
  });

  // Issues a real one-time server-verified math challenge
  app.get('/api/auth/challenge', (_req, res) => {
    res.json(issueMathChallenge());
  });

  // One-time first-run admin setup when no admin exists yet
  app.post('/api/auth/setup-admin', (req, res) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`setup:${ip}`)) {
      res.status(429).json({ error: 'Too many attempts. Please wait a few minutes.' });
      return;
    }

    if (isAdminConfigured()) {
      res.status(409).json({ error: 'Admin account is already configured.' });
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

    const adminRecord: StoredAdminAccount = {
      id: `adm_${crypto.randomBytes(8).toString('hex')}`,
      usernameLower: username.toLowerCase(),
      username,
      displayName,
      password: hashPassword(password),
      createdAtIso: new Date().toISOString(),
    };

    try {
      store.admin = adminRecord;
      writeStore(store);
    } catch (err) {
      store.admin = null;
      console.error('Failed to persist admin account:', err);
      res.status(500).json({
        error:
          'Unable to save admin account on server storage. Set ADMIN_USERNAME and ADMIN_PASSCODE in Secrets/.env to lock in your single admin.',
      });
      return;
    }

    const authUser: AuthUser = {
      id: adminRecord.id,
      username: adminRecord.username,
      displayName: adminRecord.displayName,
      role: 'admin',
      pharmacyId: null,
      pharmacyName: 'All Pharmacies (Admin)',
    };
    const token = issueSession(authUser);
    res.status(201).json({ token, user: authUser });
  });

  // Login (strictly isolated by pharmacyId for pharmacists; separate scope for admin)
  app.post('/api/auth/login', (req, res) => {
    const scope: string = req.body?.scope === 'admin' ? 'admin' : 'pharmacy';
    const username = normalizeUsername(req.body?.username);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const pharmacyIdRaw = req.body?.pharmacyId;
    const ip = req.ip || 'unknown';
    const bucketKey = `login:${ip}:${scope}:${scope === 'pharmacy' ? String(pharmacyIdRaw ?? '') : 'admin'}:${username.toLowerCase()}`;

    if (!checkRateLimit(bucketKey)) {
      res.status(429).json({ error: 'Too many failed sign-in attempts. Please wait 5 minutes.' });
      return;
    }

    if (!username || !password) {
      res.status(400).json({ error: 'Please enter both username and password.' });
      return;
    }

    if (!consumeMathChallenge(req.body?.challengeId, req.body?.challengeAnswer)) {
      res.status(400).json({
        error: 'Security check answer is incorrect or expired. Please try again.',
        challenge: issueMathChallenge(),
      });
      return;
    }

    if (scope === 'admin') {
      if (!isAdminConfigured()) {
        res.status(400).json({ error: 'Admin account has not been configured yet.' });
        return;
      }

      const usernameLower = username.toLowerCase();
      let matchedAdmin: AuthUser | null = null;

      if (hasEnvAdmin()) {
        const envUser = process.env.ADMIN_USERNAME!.trim().toLowerCase();
        const envPass = process.env.ADMIN_PASSCODE!;
        if (safeEqualStrings(usernameLower, envUser) && safeEqualStrings(password, envPass)) {
          matchedAdmin = {
            id: 'adm_env',
            username: process.env.ADMIN_USERNAME!.trim(),
            displayName: 'Pharmacy Administrator',
            role: 'admin',
            pharmacyId: null,
            pharmacyName: 'All Pharmacies (Admin)',
          };
        }
      } else if (store.admin) {
        if (
          safeEqualStrings(usernameLower, store.admin.usernameLower) &&
          verifyPassword(password, store.admin.password)
        ) {
          matchedAdmin = {
            id: store.admin.id,
            username: store.admin.username,
            displayName: store.admin.displayName,
            role: 'admin',
            pharmacyId: null,
            pharmacyName: 'All Pharmacies (Admin)',
          };
        }
      }

      if (!matchedAdmin) {
        res.status(401).json({ error: 'Invalid credentials.' });
        return;
      }

      clearRateLimit(bucketKey);
      const token = issueSession(matchedAdmin);
      res.json({ token, user: matchedAdmin });
      return;
    }

    // Strict pharmacy-scoped pharmacist authentication
    if (!isPharmacyId(pharmacyIdRaw)) {
      res.status(400).json({ error: 'Please select a valid pharmacy.' });
      return;
    }

    const usernameLower = username.toLowerCase();
    const account = store.pharmacists.find(
      (p) => p.pharmacyId === pharmacyIdRaw && p.usernameLower === usernameLower
    );

    if (!account || !account.active || !verifyPassword(password, account.password)) {
      res.status(401).json({ error: 'Invalid username or password for the selected pharmacy.' });
      return;
    }

    clearRateLimit(bucketKey);
    const authUser: AuthUser = {
      id: account.id,
      username: account.username,
      displayName: account.displayName,
      role: 'pharmacist' as AuthRole,
      pharmacyId: account.pharmacyId,
      pharmacyName: PHARMACY_MAP[account.pharmacyId].name,
    };
    const token = issueSession(authUser);
    res.json({ token, user: authUser });
  });

  app.post('/api/auth/logout', (req: AuthedRequest, res) => {
    const token = extractBearerToken(req);
    if (token) sessions.delete(token);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.authUser });
  });

  // Admin-only pharmacist account management
  app.get('/api/admin/users', requireAdmin, (_req, res) => {
    const users = store.pharmacists
      .map(toSafePharmacist)
      .sort(
        (a, b) =>
          a.pharmacyName.localeCompare(b.pharmacyName) ||
          a.username.localeCompare(b.username)
      );
    res.json({ users });
  });

  app.post('/api/admin/users', requireAdmin, (req, res) => {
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

    const usernameLower = username.toLowerCase();
    const duplicate = store.pharmacists.some(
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

    store.pharmacists.push(record);
    writeStore(store);
    res.status(201).json({ user: toSafePharmacist(record) });
  });

  app.patch('/api/admin/users/:id', requireAdmin, (req, res) => {
    const targetId = String(req.params.id || '');
    const idx = store.pharmacists.findIndex((p) => p.id === targetId);
    if (idx === -1) {
      res.status(404).json({ error: 'Pharmacist account not found.' });
      return;
    }

    const current = store.pharmacists[idx];
    let updated: StoredPharmacistAccount = { ...current };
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

    store.pharmacists[idx] = updated;
    writeStore(store);
    if (revokeSessions) {
      revokeUserSessions(updated.id);
    }
    res.json({ user: toSafePharmacist(updated) });
  });

  app.delete('/api/admin/users/:id', requireAdmin, (req, res) => {
    const targetId = String(req.params.id || '');
    const idx = store.pharmacists.findIndex((p) => p.id === targetId);
    if (idx === -1) {
      res.status(404).json({ error: 'Pharmacist account not found.' });
      return;
    }
    const [removed] = store.pharmacists.splice(idx, 1);
    writeStore(store);
    revokeUserSessions(removed.id);
    res.json({ ok: true });
  });

  // Strictly isolated per-pharmacy data endpoints
  app.get('/api/pharmacies/:pharmacyId/data', requireAuth, (req: AuthedRequest, res) => {
    const pharmacyIdRaw = req.params.pharmacyId;
    if (!isPharmacyId(pharmacyIdRaw)) {
      res.status(400).json({ error: 'Invalid pharmacy identifier.' });
      return;
    }
    if (req.authUser!.role !== 'admin' && req.authUser!.pharmacyId !== pharmacyIdRaw) {
      res.status(403).json({ error: 'Access denied to another pharmacy dataset.' });
      return;
    }
    const snapshot = store.pharmacyData[pharmacyIdRaw] ?? null;
    res.json({ pharmacyId: pharmacyIdRaw, data: snapshot });
  });

  app.put('/api/pharmacies/:pharmacyId/data', requireAuth, (req: AuthedRequest, res) => {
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
    store.pharmacyData[pharmacyIdRaw] = {
      ...req.body,
      updatedAtIso: new Date().toISOString(),
    };
    writeStore(store);
    res.json({ ok: true, pharmacyId: pharmacyIdRaw });
  });

  // Reject unknown API routes with JSON 404
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Ensure API errors always return JSON instead of HTML stack traces
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api')) {
      console.error('API error:', err);
      res.status(500).json({ error: 'Internal server error. Please try again.' });
      return;
    }
    next(err);
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MedStock Ledger server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
