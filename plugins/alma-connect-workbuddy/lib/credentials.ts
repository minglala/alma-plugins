import { homedir } from 'node:os';
import { join } from 'node:path';
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import type { VaultAuthDoc, WorkBuddyCredential, WorkBuddyRegion } from './types';

const ACCOUNT_ID_RE = /^[0-9a-f]{24}$/i;

function expiryToMs(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  // values already in ms are huge; seconds-era exp is ~1.7e9–2e9
  return value > 1e12 ? value : value * 1000;
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function parseVaultDoc(raw: unknown, sourcePath: string, region: WorkBuddyRegion): WorkBuddyCredential | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const doc = raw as VaultAuthDoc;
  const auth = (doc.auth && typeof doc.auth === 'object' ? doc.auth : doc) as Record<string, unknown>;
  const account = (doc.account && typeof doc.account === 'object' ? doc.account : {}) as Record<string, unknown>;

  const accessToken = asString(auth.accessToken);
  if (!accessToken) return null;

  const refreshToken = asString(auth.refreshToken);
  const domain = asString(auth.domain) || (region === 'global' ? 'www.workbuddy.ai' : 'www.codebuddy.cn');
  const accountId =
    asString(doc.accountId) ||
    asString(account.uid) ||
    asString(account.id) ||
    sourcePath.replace(/\\/g, '/').split('/').pop()?.replace(/\.json$/i, '') ||
    'unknown';

  return {
    accountId,
    region,
    accessToken,
    refreshToken,
    expiresAtMs: typeof auth.expiresAt === 'number' ? expiryToMs(auth.expiresAt) : 0,
    refreshExpiresAtMs:
      typeof auth.refreshExpiresAt === 'number' ? expiryToMs(auth.refreshExpiresAt) : undefined,
    lastRefreshAtMs:
      typeof auth.lastRefreshTime === 'number' ? expiryToMs(auth.lastRefreshTime) : undefined,
    domain,
    uid: asString(account.uid),
    nickname: asString(account.nickname) || asString(account.name) || accountId.slice(0, 8),
    enterpriseId: asString(auth.enterpriseId) || undefined,
    sourcePath,
  };
}

export function defaultVaultRoot(): string {
  return join(homedir(), '.dsh', 'workbuddy-vault');
}

export function resolveVaultRoot(override?: string): string {
  const trimmed = (override ?? '').trim();
  return trimmed || defaultVaultRoot();
}

async function readRegionVault(root: string, region: WorkBuddyRegion): Promise<WorkBuddyCredential[]> {
  const dir = join(root, region);
  if (!existsSync(dir)) return [];
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }

  const out: WorkBuddyCredential[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const full = join(dir, name);
    try {
      const text = await readFile(full, 'utf8');
      const parsed = JSON.parse(text);
      const cred = parseVaultDoc(parsed, full, region);
      if (cred) out.push(cred);
    } catch {
      // skip unreadable / encrypted / malformed
    }
  }
  return out;
}

export async function loadAllCredentials(vaultRoot: string): Promise<WorkBuddyCredential[]> {
  const [cn, global] = await Promise.all([
    readRegionVault(vaultRoot, 'cn'),
    readRegionVault(vaultRoot, 'global'),
  ]);
  return [...cn, ...global];
}

export function pickCredential(
  all: WorkBuddyCredential[],
  region: WorkBuddyRegion,
  preferredId?: string,
): WorkBuddyCredential | null {
  const pool = all.filter((c) => c.region === region);
  if (pool.length === 0) return null;
  const pref = (preferredId ?? '').trim();
  if (pref) {
    const hit = pool.find((c) => c.accountId === pref);
    if (hit) return hit;
  }
  // Prefer not-expired tokens
  const now = Date.now();
  const fresh = pool.find((c) => !c.expiresAtMs || c.expiresAtMs > now + 60_000);
  return fresh ?? pool[0] ?? null;
}

export function isExpiringSoon(cred: WorkBuddyCredential, skewMs = 120_000): boolean {
  if (!cred.expiresAtMs) return false;
  return cred.expiresAtMs <= Date.now() + skewMs;
}

/** Persist refreshed tokens back into the vault file (best-effort). */
export async function writeRefreshedCredential(cred: WorkBuddyCredential): Promise<void> {
  if (!cred.sourcePath || !existsSync(cred.sourcePath)) return;
  try {
    const text = await readFile(cred.sourcePath, 'utf8');
    const doc = JSON.parse(text) as VaultAuthDoc;
    if (!doc.auth || typeof doc.auth !== 'object') return;
    doc.auth.accessToken = cred.accessToken;
    if (cred.refreshToken) doc.auth.refreshToken = cred.refreshToken;
    if (cred.expiresAtMs) {
      // store seconds if original looked like seconds-era
      doc.auth.expiresAt = Math.floor(cred.expiresAtMs / 1000);
    }
    doc.auth.lastRefreshTime = Date.now();
    await writeFile(cred.sourcePath, JSON.stringify(doc, null, 2), 'utf8');
  } catch {
    // ignore — in-memory token still works for this process
  }
}

export function listAccountChoices(all: WorkBuddyCredential[], region: WorkBuddyRegion) {
  return all
    .filter((c) => c.region === region)
    .map((c) => ({
      label: c.nickname || c.accountId,
      description: c.accountId,
      detail: c.domain,
      value: c.accountId,
    }));
}

export function isAccountId(value: string): boolean {
  return ACCOUNT_ID_RE.test(value);
}

export async function ensurePluginStateDir(storagePath: string): Promise<string> {
  await mkdir(storagePath, { recursive: true });
  return storagePath;
}
