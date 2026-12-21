import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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
  readonly kind: 'redis' | 'file';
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
// Upstash Redis (REST) store
// ---------------------------------------------------------------------------

const KEY_PREFIX = 'medstock:';

export class RedisStore implements Store {
  readonly kind = 'redis' as const;

  constructor(
    private readonly url: string,
    private readonly token: string
  ) {}

  private async call<T = unknown>(command: (string | number)[]): Promise<T> {
    const resp = await fetch(this.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(command),
    });
    const payload = (await resp.json().catch(() => null)) as { result?: T; error?: string } | null;
    if (!resp.ok || !payload || payload.error) {
      throw new Error(`Database request failed: ${payload?.error ?? `HTTP ${resp.status}`}`);
    }
    return payload.result as T;
  }

  private async pipeline(commands: (string | number)[][]): Promise<unknown[]> {
    const resp = await fetch(`${this.url.replace(/\/$/, '')}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(commands),
    });
    const payload = (await resp.json().catch(() => null)) as
      | { result?: unknown; error?: string }[]
      | null;
    if (!resp.ok || !Array.isArray(payload)) {
      throw new Error(`Database request failed: HTTP ${resp.status}`);
    }
    const failed = payload.find((p) => p.error);
    if (failed) throw new Error(`Database request failed: ${failed.error}`);
    return payload.map((p) => p.result);
  }

  private async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.call<string | null>(['GET', KEY_PREFIX + key]);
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
    await this.call(['SET', `${KEY_PREFIX}auth`, JSON.stringify(data)]);
  }

  async claimAdminSetup(): Promise<boolean> {
    const result = await this.call<string | null>(['SET', `${KEY_PREFIX}admin-setup-lock`, '1', 'NX']);
    return result === 'OK';
  }

  async releaseAdminSetup(): Promise<void> {
    await this.call(['DEL', `${KEY_PREFIX}admin-setup-lock`]);
  }

  async readPharmacy(id: PharmacyId): Promise<unknown | null> {
    return this.getJson(`pharmacy:${id}`);
  }

  async writePharmacy(id: PharmacyId, data: unknown): Promise<void> {
    await this.call(['SET', `${KEY_PREFIX}pharmacy:${id}`, JSON.stringify(data)]);
  }

  async getSession(token: string): Promise<SessionRecord | null> {
    return this.getJson<SessionRecord>(`session:${tokenKey(token)}`);
  }

  async setSession(token: string, record: SessionRecord): Promise<void> {
    const ttl = Math.max(1, record.expiresAtMs - Date.now());
    await this.call([
      'SET',
      `${KEY_PREFIX}session:${tokenKey(token)}`,
      JSON.stringify(record),
      'PX',
      ttl,
    ]);
  }

  async deleteSession(token: string): Promise<void> {
    await this.call(['DEL', `${KEY_PREFIX}session:${tokenKey(token)}`]);
  }

  async hitRateLimit(key: string, windowMs: number): Promise<number> {
    const k = `${KEY_PREFIX}rl:${key}`;
    const results = await this.pipeline([
      ['SET', k, '0', 'PX', windowMs, 'NX'],
      ['INCR', k],
    ]);
    return Number(results[1]) || 0;
  }

  async clearRateLimit(key: string): Promise<void> {
    await this.call(['DEL', `${KEY_PREFIX}rl:${key}`]);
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

export { emptyAuth };
