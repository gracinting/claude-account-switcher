import fixture from './fixtures/usage.json';
import { fetchUsage, markStale, parseUsage } from '../src/usage';

const NOW = 1_000;

test('fixture parses 5h and weekly windows as percentages', () => {
  const u = parseUsage(fixture, NOW);
  expect(u.fiveHour).toEqual({ name: '5h', utilization: 21, resetsAt: '2026-11-20T10:20:00.044734+00:00' });
  expect(u.sevenDay).toEqual({ name: 'wk', utilization: 17, resetsAt: '2026-11-21T06:00:00.044755+00:00' });
  expect(u.fetchedAt).toBe(NOW);
  expect(u.stale).toBe(false);
});

test('fixture: null buckets and null-utilization objects are not extras', () => {
  expect(parseUsage(fixture, NOW).extras).toEqual([]);
});

test('per-model weekly buckets become extras with friendly names', () => {
  const u = parseUsage({ ...fixture, seven_day_opus: { utilization: 55, resets_at: 'X' } }, NOW);
  expect(u.extras).toEqual([{ name: 'wk opus', utilization: 55, resetsAt: 'X' }]);
});

test('null five_hour is tolerated', () => {
  const u = parseUsage({ five_hour: null, seven_day: { utilization: 3, resets_at: null } }, NOW);
  expect(u.fiveHour).toBeUndefined();
  expect(u.sevenDay).toEqual({ name: 'wk', utilization: 3, resetsAt: undefined });
});

test('shape without either window throws usage-shape', () => {
  expect(() => parseUsage({}, NOW)).toThrow('usage-shape');
  expect(() => parseUsage(null, NOW)).toThrow('usage-shape');
  expect(() => parseUsage([], NOW)).toThrow('usage-shape');
});

function fakeFetch(status: number, body: unknown, seen?: { url?: string; headers?: Record<string, string> }) {
  return (async (url: string, init: any) => {
    if (seen) { seen.url = url; seen.headers = init.headers; }
    return { ok: status < 400, status, json: async () => body } as Response;
  }) as unknown as typeof fetch;
}

test('fetchUsage sends the bearer token and beta header', async () => {
  const seen: { url?: string; headers?: Record<string, string> } = {};
  await fetchUsage('T', fakeFetch(200, fixture, seen), NOW);
  expect(seen.url).toBe('https://api.anthropic.com/api/oauth/usage');
  expect(seen.headers).toMatchObject({ Authorization: 'Bearer T', 'anthropic-beta': 'oauth-2025-04-20' });
});

test('fetchUsage 401 rejects with code and no token', async () => {
  const err = await fetchUsage('SECRET-T', fakeFetch(401, {}), NOW).catch((e) => e);
  expect(err.message).toBe('usage-http-401');
  expect(String(err)).not.toContain('SECRET-T');
});

test('fetchUsage 429 rejects with code', async () => {
  await expect(fetchUsage('T', fakeFetch(429, {}), NOW)).rejects.toThrow('usage-http-429');
});

test('fetchUsage network failure rejects with usage-network', async () => {
  const boom = (async () => { throw new TypeError('fetch failed: Bearer SECRET-T'); }) as unknown as typeof fetch;
  const err = await fetchUsage('SECRET-T', boom, NOW).catch((e) => e);
  expect(err.message).toBe('usage-network');
});

test('fetchUsage non-JSON body rejects with usage-shape', async () => {
  const bad = (async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('x'); } })) as unknown as typeof fetch;
  await expect(fetchUsage('T', bad, NOW)).rejects.toThrow('usage-shape');
});

test('markStale keeps values and flags stale', () => {
  const s = parseUsage(fixture, NOW);
  expect(markStale(s)).toEqual({ ...s, stale: true });
  expect(markStale(undefined)).toBeUndefined();
});

test('fetchUsage sets a timeout signal (I4)', async () => {
  let signal: unknown;
  const f = (async (_u: string, init: any) => { signal = init.signal; return { ok: true, status: 200, json: async () => fixture } as Response; }) as unknown as typeof fetch;
  await fetchUsage('T', f, NOW);
  expect(signal).toBeInstanceOf(AbortSignal);
});

test('tokenOwner returns account uuid, undefined on failure', async () => {
  const { tokenOwner } = await import('../src/usage');
  const seen: { url?: string; headers?: Record<string, string> } = {};
  expect(await tokenOwner('T', fakeFetch(200, { account: { uuid: 'u7' } }, seen))).toBe('u7');
  expect(seen.url).toBe('https://api.anthropic.com/api/oauth/profile');
  expect(seen.headers).toMatchObject({ Authorization: 'Bearer T' });
  expect(await tokenOwner('T', fakeFetch(401, {}))).toBeUndefined();
  expect(await tokenOwner('T', fakeFetch(200, { nope: 1 }))).toBeUndefined();
  const boom = (async () => { throw new Error('x'); }) as unknown as typeof fetch;
  expect(await tokenOwner('T', boom)).toBeUndefined();
});
