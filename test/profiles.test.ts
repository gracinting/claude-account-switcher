import { ProfileStore } from '../src/profiles';
import type { SavedLogin } from '../src/types';
import { MemKV, MemSecrets } from './helpers/fakes';

const login = (uuid: string, token = 'TOKEN-' + uuid): SavedLogin => ({
  claudeAiOauth: { accessToken: token, refreshToken: 'R', expiresAt: 1 },
  oauthAccount: { accountUuid: uuid, emailAddress: uuid + '@x' },
});

function store() {
  const kv = new MemKV();
  const secrets = new MemSecrets();
  return { kv, secrets, s: new ProfileStore(kv, secrets) };
}

test('upsert with same uuid replaces, keeps one entry', async () => {
  const { s } = store();
  await s.upsert({ label: 'Work', accountUuid: 'u1', email: 'a' }, login('u1'));
  await s.upsert({ label: 'Company', accountUuid: 'u1', email: 'a' }, login('u1'));
  expect(s.list()).toEqual([{ label: 'Company', accountUuid: 'u1', email: 'a' }]);
});

test('upsert keeps list order', async () => {
  const { s } = store();
  await s.upsert({ label: 'A', accountUuid: 'u1', email: 'a' }, login('u1'));
  await s.upsert({ label: 'B', accountUuid: 'u2', email: 'b' }, login('u2'));
  await s.upsert({ label: 'A2', accountUuid: 'u1', email: 'a' }, login('u1'));
  expect(s.list().map((p) => p.label)).toEqual(['A2', 'B']);
});

test('getLogin returns stored login', async () => {
  const { s } = store();
  await s.upsert({ label: 'A', accountUuid: 'u1', email: 'a' }, login('u1'));
  expect(await s.getLogin('u1')).toEqual(login('u1'));
  expect(await s.getLogin('nope')).toBeUndefined();
});

test('saveLogin overwrites the saved login', async () => {
  const { s } = store();
  await s.upsert({ label: 'A', accountUuid: 'u1', email: 'a' }, login('u1'));
  await s.saveLogin('u1', login('u1', 'NEW'));
  expect((await s.getLogin('u1'))?.claudeAiOauth.accessToken).toBe('NEW');
});

test('remove deletes profile and its secret', async () => {
  const { s, secrets } = store();
  await s.upsert({ label: 'A', accountUuid: 'u1', email: 'a' }, login('u1'));
  await s.remove('u1');
  expect(s.list()).toEqual([]);
  expect(secrets.data.has('login:u1')).toBe(false);
});

test('byLabel is case-insensitive, byUuid exact', async () => {
  const { s } = store();
  await s.upsert({ label: 'Company', accountUuid: 'u1', email: 'a' }, login('u1'));
  expect(s.byLabel('company')?.accountUuid).toBe('u1');
  expect(s.byUuid('u1')?.label).toBe('Company');
  expect(s.byUuid('U1')).toBeUndefined();
});

test('backup round-trips', async () => {
  const { s } = store();
  await s.setBackup('{"raw":1}');
  expect(await s.getBackup()).toBe('{"raw":1}');
});

test('last usage round-trips', async () => {
  const { s } = store();
  const u = { extras: [], fetchedAt: 5, stale: false, fiveHour: { name: '5h', utilization: 10 } };
  await s.setLastUsage('u1', u);
  expect(s.lastUsage('u1')).toEqual(u);
});

test('tokens never land in plain KV', async () => {
  const { s, kv } = store();
  await s.upsert({ label: 'A', accountUuid: 'u1', email: 'a' }, login('u1', 'SENTINEL-TOKEN'));
  await s.setBackup('{"accessToken":"SENTINEL-TOKEN"}');
  for (const v of kv.data.values()) expect(JSON.stringify(v)).not.toContain('SENTINEL-TOKEN');
});
