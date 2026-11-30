import type { UsageSnapshot, UsageWindow } from './types';

export const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
export const PROFILE_URL = 'https://api.anthropic.com/api/oauth/profile';
const TIMEOUT_MS = 10_000;

function authHeaders(accessToken: string) {
  return { Authorization: `Bearer ${accessToken}`, 'anthropic-beta': 'oauth-2025-04-20', Accept: 'application/json' };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function windowFrom(name: string, v: unknown): UsageWindow | undefined {
  if (!isObj(v) || typeof v.utilization !== 'number') return undefined;
  // The API already reports percentages (0–100).
  return { name, utilization: v.utilization, resetsAt: typeof v.resets_at === 'string' ? v.resets_at : undefined };
}

/** "seven_day_opus" → "wk opus"; other keys pass through with underscores as spaces. */
function friendlyName(key: string): string {
  return key.startsWith('seven_day_') ? 'wk ' + key.slice('seven_day_'.length).replace(/_/g, ' ') : key.replace(/_/g, ' ');
}

export function parseUsage(body: unknown, now: number): UsageSnapshot {
  if (!isObj(body)) throw new Error('usage-shape');
  const fiveHour = windowFrom('5h', body.five_hour);
  const sevenDay = windowFrom('wk', body.seven_day);
  if (!('five_hour' in body) && !('seven_day' in body)) throw new Error('usage-shape');
  const extras: UsageWindow[] = [];
  for (const [k, v] of Object.entries(body)) {
    if (k === 'five_hour' || k === 'seven_day' || !k.startsWith('seven_day_')) continue;
    const w = windowFrom(friendlyName(k), v);
    if (w) extras.push(w);
  }
  return { fiveHour, sevenDay, extras, fetchedAt: now, stale: false };
}

/** Fetch plan usage for the account owning `accessToken`. Errors carry only a code. */
export async function fetchUsage(accessToken: string, fetchFn: typeof fetch, now: number): Promise<UsageSnapshot> {
  let res: Response;
  try {
    res = await fetchFn(USAGE_URL, { headers: authHeaders(accessToken), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new Error('usage-network');
  }
  if (!res.ok) throw new Error(`usage-http-${res.status}`);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error('usage-shape');
  }
  return parseUsage(body, now);
}

export function markStale(prev: UsageSnapshot | undefined): UsageSnapshot | undefined {
  return prev ? { ...prev, stale: true } : undefined;
}

/** Which account an access token belongs to, or undefined if it can't be told (offline, expired, odd shape). */
export async function tokenOwner(accessToken: string, fetchFn: typeof fetch): Promise<string | undefined> {
  try {
    const res = await fetchFn(PROFILE_URL, { headers: authHeaders(accessToken), signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { account?: { uuid?: unknown } };
    return typeof body?.account?.uuid === 'string' ? body.account.uuid : undefined;
  } catch {
    return undefined;
  }
}
