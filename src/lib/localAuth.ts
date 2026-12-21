import {
  type AuthUser,
  type ManagedPharmacistRecord,
  PHARMACY_MAP,
  type PharmacyId,
  isPharmacyId,
} from '../types/pharmacies';

/**
 * Browser-side fallback authentication & pharmacy-scoped account store used ONLY
 * when the app is deployed on a static host where /api/* returns HTTP 404/405.
 * Uses Web Crypto PBKDF2-SHA256 (150,000 iterations + random 16-byte salt per account).
 * Never stores plaintext passwords or hardcoded credentials.
 */

const AUTH_STORE_KEY = 'medstock_auth_registry_v1';
const PBKDF2_ITERATIONS = 150_000;

interface StoredPasswordHash {
  saltHex: string;
  hashHex: string;
}

interface StoredAdmin {
  id: string;
  usernameLower: string;
  username: string;
  displayName: string;
  password: StoredPasswordHash;
  createdAtIso: string;
}

interface StoredPharmacist {
  id: string;
  pharmacyId: PharmacyId;
  usernameLower: string;
  username: string;
  displayName: string;
  password: StoredPasswordHash;
  active: boolean;
  createdAtIso: string;
}

interface BrowserAuthRegistry {
  version: number;
  admin: StoredAdmin | null;
  pharmacists: StoredPharmacist[];
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function hasWebCrypto(): boolean {
  return typeof globalThis !== 'undefined' && Boolean(globalThis.crypto?.subtle);
}

async function hashPassword(plain: string): Promise<StoredPasswordHash> {
  if (!hasWebCrypto()) {
    throw new Error('Secure browser cryptography requires HTTPS.');
  }
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(plain),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return {
    saltHex: bytesToHex(salt),
    hashHex: bytesToHex(new Uint8Array(derived)),
  };
}

async function verifyPassword(plain: string, stored: StoredPasswordHash): Promise<boolean> {
  if (!hasWebCrypto()) return false;
  try {
    const saltBytes = hexToBytes(stored.saltHex);
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(plain),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
    const derived = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: saltBytes.buffer as ArrayBuffer,
        iterations: PBKDF2_ITERATIONS,
        hash: 'SHA-256',
      },
      keyMaterial,
      256
    );
    return constantTimeEqualHex(bytesToHex(new Uint8Array(derived)), stored.hashHex);
  } catch {
    return false;
  }
}

function randomId(prefix: string): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `${prefix}_${bytesToHex(bytes)}`;
}

function readRegistry(): BrowserAuthRegistry {
  try {
    const raw = localStorage.getItem(AUTH_STORE_KEY);
    if (!raw) return { version: 1, admin: null, pharmacists: [] };
    const parsed = JSON.parse(raw) as Partial<BrowserAuthRegistry>;
    return {
      version: 1,
      admin: parsed.admin ?? null,
      pharmacists: Array.isArray(parsed.pharmacists) ? parsed.pharmacists : [],
    };
  } catch {
    return { version: 1, admin: null, pharmacists: [] };
  }
}

function writeRegistry(reg: BrowserAuthRegistry): void {
  localStorage.setItem(AUTH_STORE_KEY, JSON.stringify(reg));
}

function isValidUsername(name: string): boolean {
  return name.length >= 3 && name.length <= 48 && /^[a-zA-Z0-9._-]+$/.test(name);
}

function isValidPassword(pw: string): boolean {
  return pw.length >= 6 && pw.length <= 128;
}

function toSafeRecord(p: StoredPharmacist): ManagedPharmacistRecord {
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

export function isBrowserAdminConfigured(): boolean {
  return Boolean(readRegistry().admin);
}

export async function browserSetupAdmin(input: {
  username: string;
  displayName: string;
  password: string;
}): Promise<{ ok: true; token: string; user: AuthUser } | { ok: false; error: string }> {
  const reg = readRegistry();
  if (reg.admin) {
    return { ok: false, error: 'Admin account is already configured.' };
  }
  const username = input.username.trim();
  const displayName = input.displayName.trim().slice(0, 80) || 'Pharmacy Administrator';
  if (!isValidUsername(username)) {
    return {
      ok: false,
      error: 'Username must be 3–48 characters (letters, numbers, dot, underscore, or hyphen).',
    };
  }
  if (!isValidPassword(input.password)) {
    return { ok: false, error: 'Password must be at least 6 characters.' };
  }

  const password = await hashPassword(input.password);
  const admin: StoredAdmin = {
    id: randomId('adm'),
    usernameLower: username.toLowerCase(),
    username,
    displayName,
    password,
    createdAtIso: new Date().toISOString(),
  };
  reg.admin = admin;
  writeRegistry(reg);

  return {
    ok: true,
    token: randomId('sess'),
    user: {
      id: admin.id,
      username: admin.username,
      displayName: admin.displayName,
      role: 'admin',
      pharmacyId: null,
      pharmacyName: 'All Pharmacies (Admin)',
    },
  };
}

export async function browserLogin(input: {
  scope: 'pharmacy' | 'admin';
  pharmacyId?: PharmacyId;
  username: string;
  password: string;
}): Promise<{ ok: true; token: string; user: AuthUser } | { ok: false; error: string }> {
  const reg = readRegistry();
  const usernameLower = input.username.trim().toLowerCase();
  if (!usernameLower || !input.password) {
    return { ok: false, error: 'Please enter both username and password.' };
  }

  if (input.scope === 'admin') {
    if (!reg.admin) {
      return { ok: false, error: 'Admin account has not been configured yet.' };
    }
    const validUser = constantTimeEqualHex(usernameLower, reg.admin.usernameLower);
    const validPass = await verifyPassword(input.password, reg.admin.password);
    if (!validUser || !validPass) {
      return { ok: false, error: 'Invalid credentials.' };
    }
    return {
      ok: true,
      token: randomId('sess'),
      user: {
        id: reg.admin.id,
        username: reg.admin.username,
        displayName: reg.admin.displayName,
        role: 'admin',
        pharmacyId: null,
        pharmacyName: 'All Pharmacies (Admin)',
      },
    };
  }

  if (!isPharmacyId(input.pharmacyId)) {
    return { ok: false, error: 'Please select a valid pharmacy.' };
  }

  const acct = reg.pharmacists.find(
    (p) => p.pharmacyId === input.pharmacyId && p.usernameLower === usernameLower
  );
  if (acct && acct.active && (await verifyPassword(input.password, acct.password))) {
    return {
      ok: true,
      token: randomId('sess'),
      user: {
        id: acct.id,
        username: acct.username,
        displayName: acct.displayName,
        role: 'pharmacist',
        pharmacyId: acct.pharmacyId,
        pharmacyName: PHARMACY_MAP[acct.pharmacyId].name,
      },
    };
  }

  if (reg.admin) {
    const validAdminUser = constantTimeEqualHex(usernameLower, reg.admin.usernameLower);
    const validAdminPass = await verifyPassword(input.password, reg.admin.password);
    if (validAdminUser && validAdminPass) {
      return {
        ok: true,
        token: randomId('sess'),
        user: {
          id: reg.admin.id,
          username: reg.admin.username,
          displayName: reg.admin.displayName,
          role: 'admin',
          pharmacyId: null,
          pharmacyName: 'All Pharmacies (Admin)',
        },
      };
    }
  }

  return { ok: false, error: 'Invalid username or password for the selected pharmacy.' };
}

export function browserListPharmacists(): ManagedPharmacistRecord[] {
  return readRegistry()
    .pharmacists.map(toSafeRecord)
    .sort(
      (a, b) =>
        a.pharmacyName.localeCompare(b.pharmacyName) ||
        a.username.localeCompare(b.username)
    );
}

export async function browserCreatePharmacist(input: {
  pharmacyId: PharmacyId;
  displayName: string;
  username: string;
  password: string;
}): Promise<{ ok: true; user: ManagedPharmacistRecord } | { ok: false; error: string }> {
  if (!isPharmacyId(input.pharmacyId)) {
    return { ok: false, error: 'Please select a valid pharmacy.' };
  }
  const username = input.username.trim();
  const displayName = input.displayName.trim().slice(0, 80) || username;
  if (!isValidUsername(username)) {
    return {
      ok: false,
      error: 'Username must be 3–48 characters (letters, numbers, dot, underscore, or hyphen).',
    };
  }
  if (!isValidPassword(input.password)) {
    return { ok: false, error: 'Password must be at least 6 characters.' };
  }

  const reg = readRegistry();
  const usernameLower = username.toLowerCase();
  const dup = reg.pharmacists.some(
    (p) => p.pharmacyId === input.pharmacyId && p.usernameLower === usernameLower
  );
  if (dup) {
    return {
      ok: false,
      error: `Username "${username}" already exists in ${PHARMACY_MAP[input.pharmacyId].name}.`,
    };
  }

  const record: StoredPharmacist = {
    id: randomId('phr'),
    pharmacyId: input.pharmacyId,
    usernameLower,
    username,
    displayName,
    password: await hashPassword(input.password),
    active: true,
    createdAtIso: new Date().toISOString(),
  };
  reg.pharmacists.push(record);
  writeRegistry(reg);
  return { ok: true, user: toSafeRecord(record) };
}

export async function browserUpdatePharmacist(
  id: string,
  patch: { active?: boolean; password?: string; displayName?: string }
): Promise<{ ok: true; user: ManagedPharmacistRecord } | { ok: false; error: string }> {
  const reg = readRegistry();
  const idx = reg.pharmacists.findIndex((p) => p.id === id);
  if (idx === -1) return { ok: false, error: 'Pharmacist account not found.' };

  const next: StoredPharmacist = { ...reg.pharmacists[idx] };
  if (typeof patch.displayName === 'string' && patch.displayName.trim()) {
    next.displayName = patch.displayName.trim().slice(0, 80);
  }
  if (typeof patch.active === 'boolean') {
    next.active = patch.active;
  }
  if (typeof patch.password === 'string' && patch.password !== '') {
    if (!isValidPassword(patch.password)) {
      return { ok: false, error: 'New password must be at least 6 characters.' };
    }
    next.password = await hashPassword(patch.password);
  }
  reg.pharmacists[idx] = next;
  writeRegistry(reg);
  return { ok: true, user: toSafeRecord(next) };
}

export function browserDeletePharmacist(id: string): { ok: true } | { ok: false; error: string } {
  const reg = readRegistry();
  const idx = reg.pharmacists.findIndex((p) => p.id === id);
  if (idx === -1) return { ok: false, error: 'Pharmacist account not found.' };
  reg.pharmacists.splice(idx, 1);
  writeRegistry(reg);
  return { ok: true };
}
