import { evaluateMismatch } from '../src/mismatch';
import { autoSwitchAllowed } from '../src/mismatch';
import { ProfileStore } from '../src/profiles';
import { MemKV, MemSecrets } from './helpers/fakes';

async function store() {
  const s = new ProfileStore(new MemKV(), new MemSecrets());
  const l = (u: string) => ({ claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt: 1 }, oauthAccount: { accountUuid: u, emailAddress: u } });
  await s.upsert({ label: 'Personal', accountUuid: 'u1', email: 'u1' }, l('u1'));
  await s.upsert({ label: 'Company', accountUuid: 'u2', email: 'u2' }, l('u2'));
  return s;
}

test('no expectation → ok', async () => expect(evaluateMismatch(undefined, 'u1', await store())).toEqual({ kind: 'ok' }));
test('matching account → ok (case-insensitive)', async () => expect(evaluateMismatch('company', 'u2', await store())).toEqual({ kind: 'ok' }));
test('wrong saved account → switch target', async () =>
  expect(evaluateMismatch('Company', 'u1', await store())).toMatchObject({ kind: 'switch', target: { accountUuid: 'u2' } }));
test('unsaved current account still flagged (I5)', async () =>
  expect(evaluateMismatch('Company', 'u9', await store())).toMatchObject({ kind: 'switch', target: { accountUuid: 'u2' } }));
test('logged out → switch target', async () =>
  expect(evaluateMismatch('Personal', undefined, await store())).toMatchObject({ kind: 'switch', target: { accountUuid: 'u1' } }));
test('expected label with no saved profile → missing-profile', async () =>
  expect(evaluateMismatch('Side', 'u1', await store())).toEqual({ kind: 'missing-profile', expected: 'Side' }));

test('auto-switch allowed when never done', () => expect(autoSwitchAllowed(undefined, 1_000_000)).toBe(true));
test('auto-switch blocked within 5 minutes of the last one (I2)', () => expect(autoSwitchAllowed(1_000_000, 1_000_000 + 299_000)).toBe(false));
test('auto-switch allowed after 5 minutes', () => expect(autoSwitchAllowed(1_000_000, 1_000_000 + 301_000)).toBe(true));
