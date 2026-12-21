import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import type { AuthUser, PharmacyId } from '../src/types/pharmacies.js';

/**
 * Persistence for accounts, sessions, rate limits and pharmacy data.
 *
 * - RedisStore (Upstash REST API) is used whenever its env vars are set. This is the
 *   shared online database every browser and device talks to, and the only store that
 *   works on Vercel, whose serverless functions have no persistent disk or memory.
 * - FileStore keeps the original single-JSON-file storage for local development.
 */

export interface StoredPasswordHash {
  salt: string;
  hash: string;
}

export interface StoredAdminAccount {
  id: string;
  usernameLower: string;
  username: string;
  displayName: string;
  password: StoredPasswordHash;
  createdAtIso: string;
}

export interface StoredPharmacistAccount {
  id: string;
  pharmacyId: PharmacyId;
  usernameLower: string;
  username: string;
  displayName: string;
  password: StoredPasswordHash;
  active: boolean;
  createdAtIso: string;
  /** Sessions issued before this time are rejected (set on password change / deactivation). */
  sessionsValidAfterMs?: number;
}

export interface AuthData {
  admin: StoredAdminAccount | null;
  pharmacists: StoredPharmacistAccount[];
}

export interface SessionRecord {
  user: AuthUser;
  issuedAtMs: number;
  expiresAtMs: number;
}

export interface Store {
  readonly kind: 'redis' | 'postgres' | 'file';
  readAuth(): Promise<AuthData>;
  writeAuth(data: AuthData): Promise<void>;
  /** Atomically claims the one-time admin setup. Returns false if it was already claimed. */
  claimAdminSetup(): Promise<boolean>;
  releaseAdminSetup(): Promise<void>;
  readPharmacy(id: PharmacyId): Promise<unknown | null>;
  writePharmacy(id: PharmacyId, data: unknown): Promise<void>;
  getSession(token: string): Promise<SessionRecord | null>;
  setSession(token: string, record: SessionRecord): Promise<void>;
  deleteSession(token: string): Promise<void>;
  /** Increments the attempt counter for a bucket and returns the new count. */
  hitRateLimit(key: string, windowMs: number): Promise<number>;
  clearRateLimit(key: string): Promise<void>;
}

function emptyAuth(): AuthData {
  return { admin: null, pharmacists: [] };
}

function normalizeAuth(parsed: Partial<AuthData> | null | undefined): AuthData {
  return {
    admin: parsed?.admin ?? null,
    pharmacists: Array.isArray(parsed?.pharmacists) ? parsed!.pharmacists : [],
  };
}

function tokenKey(token: string): string {
  // Store only a hash of the bearer token so a database leak does not expose live sessions.
  return crypto.createHash('sha256').update(token).digest('hex');
}

// ---------------------------------------------------------------------------
// Key-value backed store (shared by the Redis and Postgres backends)
// ---------------------------------------------------------------------------

const KEY_PREFIX = 'medstock:';

/** The few key-value primitives the shared stores need. TTLs are in milliseconds. */
interface KvBackend {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs?: number): Promise<void>;
  /** Sets only when the key is absent (or expired). Returns true when it was set. */
  setIfAbsent(key: string, value: string): Promise<boolean>;
  del(key: string): Promise<void>;
  /** Increments a counter that resets `windowMs` after its first hit; returns the new count. */
  incrWindow(key: string, windowMs: number): Promise<number>;
}

abstract class KvStore implements Store {
  abstract readonly kind: 'redis' | 'postgres';
  protected abstract readonly kv: KvBackend;

  private async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.kv.get(KEY_PREFIX + key);
    if (raw == null) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async readAuth(): Promise<AuthData> {
    return normalizeAuth(await this.getJson<AuthData>('auth'));
  }

  async writeAuth(data: AuthData): Promise<void> {
    await this.kv.set(`${KEY_PREFIX}auth`, JSON.stringify(data));
  }

  async claimAdminSetup(): Promise<boolean> {
    return this.kv.setIfAbsent(`${KEY_PREFIX}admin-setup-lock`, '1');
  }

  async releaseAdminSetup(): Promise<void> {
    await this.kv.del(`${KEY_PREFIX}admin-setup-lock`);
  }

  async readPharmacy(id: PharmacyId): Promise<unknown | null> {
    return this.getJson(`pharmacy:${id}`);
  }

  async writePharmacy(id: PharmacyId, data: unknown): Promise<void> {
    await this.kv.set(`${KEY_PREFIX}pharmacy:${id}`, JSON.stringify(data));
  }

  async getSession(token: string): Promise<SessionRecord | null> {
    return this.getJson<SessionRecord>(`session:${tokenKey(token)}`);
  }

  async setSession(token: string, record: SessionRecord): Promise<void> {
    const ttl = Math.max(1, record.expiresAtMs - Date.now());
    await this.kv.set(`${KEY_PREFIX}session:${tokenKey(token)}`, JSON.stringify(record), ttl);
  }

  async deleteSession(token: string): Promise<void> {
    await this.kv.del(`${KEY_PREFIX}session:${tokenKey(token)}`);
  }

  async hitRateLimit(key: string, windowMs: number): Promise<number> {
    return this.kv.incrWindow(`${KEY_PREFIX}rl:${key}`, windowMs);
  }

  async clearRateLimit(key: string): Promise<void> {
    await this.kv.del(`${KEY_PREFIX}rl:${key}`);
  }
}

// ---------------------------------------------------------------------------
// Upstash Redis (REST API)
// ---------------------------------------------------------------------------

class UpstashKv implements KvBackend {
  constructor(
    private readonly url: string,
    private readonly token: string
  ) {}

  private async request(pathSuffix: string, body: unknown): Promise<unknown> {
    const resp = await fetch(`${this.url.replace(/\/$/, '')}${pathSuffix}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const payload = await resp.json().catch(() => null);
    if (!resp.ok || payload == null) {
      throw new Error(`Database request failed: HTTP ${resp.status}`);
    }
    return payload;
  }

  private async call<T>(command: (string | number)[]): Promise<T> {
    const payload = (await this.request('', command)) as { result?: T; error?: string };
    if (payload.error) throw new Error(`Database request failed: ${payload.error}`);
    return payload.result as T;
  }

  async get(key: string): Promise<string | null> {
    return this.call<string | null>(['GET', key]);
  }

  async set(key: string, value: string, ttlMs?: number): Promise<void> {
    await this.call(ttlMs ? ['SET', key, value, 'PX', ttlMs] : ['SET', key, value]);
  }

  async setIfAbsent(key: string, value: string): Promise<boolean> {
    return (await this.call<string | null>(['SET', key, value, 'NX'])) === 'OK';
  }

  async del(key: string): Promise<void> {
    await this.call(['DEL', key]);
  }

  async incrWindow(key: string, windowMs: number): Promise<number> {
    const payload = (await this.request('/pipeline', [
      ['SET', key, '0', 'PX', windowMs, 'NX'],
      ['INCR', key],
    ])) as { result?: unknown; error?: string }[];
    const failed = Array.isArray(payload) ? payload.find((p) => p.error) : { error: 'bad response' };
    if (failed) throw new Error(`Database request failed: ${failed.error}`);
    return Number(payload[1]?.result) || 0;
  }
}

export class RedisStore extends KvStore {
  readonly kind = 'redis' as const;
  protected readonly kv: KvBackend;

  constructor(url: string, token: string) {
    super();
    this.kv = new UpstashKv(url, token);
  }
}

// ---------------------------------------------------------------------------
// PostgreSQL (e.g. Supabase via the Vercel integration)
// ---------------------------------------------------------------------------

/**
 * The table lives in its own schema, which Supabase does not publish through its
 * public REST API, and has row level security on with no policies, so the browser
 * "anon" key can never read password hashes or sessions. Only this server's direct
 * database connection (the table owner) can.
 */
const PG_SETUP_SQL = `
  CREATE SCHEMA IF NOT EXISTS medstock;
  CREATE TABLE IF NOT EXISTS medstock.kv (
    key text PRIMARY KEY,
    value text NOT NULL,
    expires_at timestamptz
  );
  ALTER TABLE medstock.kv ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON SCHEMA medstock FROM PUBLIC;
`;

class PostgresKv implements KvBackend {
  private pool: pg.Pool;
  private ready: Promise<void> | null = null;

  constructor(connectionString: string) {
    // Supabase's pooler presents a certificate chain Node does not trust by default, and
    // newer pg versions treat "sslmode=require" in the URL as full verification. Keep the
    // connection encrypted but skip chain verification, as Supabase's own docs do.
    const url = new URL(connectionString);
    const isLocal = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
    url.searchParams.delete('sslmode');
    url.searchParams.delete('supa');
    this.pool = new pg.Pool({
      connectionString: url.toString(),
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 3,
      idleTimeoutMillis: 10_000,
    });
  }

  private async query<R extends pg.QueryResultRow>(sql: string, params: unknown[] = []) {
    if (!this.ready) {
      this.ready = this.pool.query(PG_SETUP_SQL).then(
        () => undefined,
        (err) => {
          this.ready = null;
          throw err;
        }
      );
    }
    await this.ready;
    return this.pool.query<R>(sql, params);
  }

  async get(key: string): Promise<string | null> {
    const { rows } = await this.query<{ value: string }>(
      'SELECT value FROM medstock.kv WHERE key = $1 AND (expires_at IS NULL OR expires_at > now())',
      [key]
    );
    return rows[0]?.value ?? null;
  }

  async set(key: string, value: string, ttlMs?: number): Promise<void> {
    await this.query(
      `INSERT INTO medstock.kv (key, value, expires_at)
       VALUES ($1, $2, CASE WHEN $3::bigint IS NULL THEN NULL ELSE now() + ($3::bigint * interval '1 millisecond') END)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at`,
      [key, value, ttlMs ?? null]
    );
    // Expired sessions and rate-limit rows are otherwise never removed; sweep now and then.
    if (ttlMs && Math.random() < 0.02) {
      await this.query('DELETE FROM medstock.kv WHERE expires_at IS NOT NULL AND expires_at <= now()');
    }
  }

  async setIfAbsent(key: string, value: string): Promise<boolean> {
    const { rows } = await this.query(
      `INSERT INTO medstock.kv (key, value, expires_at) VALUES ($1, $2, NULL)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = NULL
         WHERE medstock.kv.expires_at IS NOT NULL AND medstock.kv.expires_at <= now()
       RETURNING key`,
      [key, value]
    );
    return rows.length === 1;
  }

  async del(key: string): Promise<void> {
    await this.query('DELETE FROM medstock.kv WHERE key = $1', [key]);
  }

  async incrWindow(key: string, windowMs: number): Promise<number> {
    const { rows } = await this.query<{ value: string }>(
      `INSERT INTO medstock.kv AS t (key, value, expires_at)
       VALUES ($1, '1', now() + ($2::bigint * interval '1 millisecond'))
       ON CONFLICT (key) DO UPDATE SET
         value = CASE WHEN t.expires_at IS NULL OR t.expires_at > now()
                      THEN (t.value::bigint + 1)::text ELSE '1' END,
         expires_at = CASE WHEN t.expires_at IS NULL OR t.expires_at > now()
                           THEN t.expires_at ELSE EXCLUDED.expires_at END
       RETURNING value`,
      [key, windowMs]
    );
    return Number(rows[0]?.value) || 0;
  }
}

export class PostgresStore extends KvStore {
  readonly kind = 'postgres' as const;
  protected readonly kv: KvBackend;

  constructor(connectionString: string) {
    super();
    this.kv = new PostgresKv(connectionString);
  }
}

// ---------------------------------------------------------------------------
// Local JSON file store (development / self-hosted with a persistent disk)
// ---------------------------------------------------------------------------

interface StoredDataFile {
  version: number;
  admin: StoredAdminAccount | null;
  pharmacists: StoredPharmacistAccount[];
  pharmacyData: Partial<Record<PharmacyId, unknown>>;
}

export class FileStore implements Store {
  readonly kind = 'file' as const;
  private readonly storePath: string;
  private data: StoredDataFile;
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly buckets = new Map<string, { count: number; resetAtMs: number }>();

  constructor(private readonly dataDir: string) {
    this.storePath = path.resolve(dataDir, 'medstock_store.json');
    this.data = this.load();
  }

  private load(): StoredDataFile {
    try {
      if (!fs.existsSync(this.storePath)) {
        return { version: 1, admin: null, pharmacists: [], pharmacyData: {} };
      }
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8')) as Partial<StoredDataFile>;
      return {
        version: 1,
        ...normalizeAuth(parsed),
        pharmacyData:
          parsed.pharmacyData && typeof parsed.pharmacyData === 'object' ? parsed.pharmacyData : {},
      };
    } catch (err) {
      console.error('Failed to read store file:', err);
      return { version: 1, admin: null, pharmacists: [], pharmacyData: {} };
    }
  }

  private persist(): void {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    }
    const tmpPath = `${this.storePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, this.storePath);
  }

  async readAuth(): Promise<AuthData> {
    return structuredClone({ admin: this.data.admin, pharmacists: this.data.pharmacists });
  }

  async writeAuth(auth: AuthData): Promise<void> {
    const previous = { admin: this.data.admin, pharmacists: this.data.pharmacists };
    this.data.admin = auth.admin;
    this.data.pharmacists = auth.pharmacists;
    try {
      this.persist();
    } catch (err) {
      this.data.admin = previous.admin;
      this.data.pharmacists = previous.pharmacists;
      throw err;
    }
  }

  async claimAdminSetup(): Promise<boolean> {
    return !this.data.admin;
  }

  async releaseAdminSetup(): Promise<void> {}

  async readPharmacy(id: PharmacyId): Promise<unknown | null> {
    return this.data.pharmacyData[id] ?? null;
  }

  async writePharmacy(id: PharmacyId, snapshot: unknown): Promise<void> {
    this.data.pharmacyData[id] = snapshot;
    this.persist();
  }

  async getSession(token: string): Promise<SessionRecord | null> {
    const rec = this.sessions.get(tokenKey(token));
    if (!rec) return null;
    if (Date.now() > rec.expiresAtMs) {
      this.sessions.delete(tokenKey(token));
      return null;
    }
    return rec;
  }

  async setSession(token: string, record: SessionRecord): Promise<void> {
    this.sessions.set(tokenKey(token), record);
  }

  async deleteSession(token: string): Promise<void> {
    this.sessions.delete(tokenKey(token));
  }

  async hitRateLimit(key: string, windowMs: number): Promise<number> {
    const now = Date.now();
    const existing = this.buckets.get(key);
    if (!existing || now > existing.resetAtMs) {
      this.buckets.set(key, { count: 1, resetAtMs: now + windowMs });
      return 1;
    }
    existing.count += 1;
    return existing.count;
  }

  async clearRateLimit(key: string): Promise<void> {
    this.buckets.delete(key);
  }
}

/** Returns the Upstash REST credentials from the environment, if configured. */
export function redisEnv(): { url: string; token: string } | null {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url, token } : null;
}

/** Postgres connection string (the Supabase/Neon Vercel integrations set POSTGRES_URL). */
export function postgresEnv(): string | null {
  return process.env.POSTGRES_URL || process.env.DATABASE_URL || null;
}

/** The shared online database configured in the environment, or null if there is none. */
export function sharedStoreFromEnv(): Store | null {
  const pgUrl = postgresEnv();
  if (pgUrl) return new PostgresStore(pgUrl);
  const redis = redisEnv();
  if (redis) return new RedisStore(redis.url, redis.token);
  return null;
}

export { emptyAuth };
