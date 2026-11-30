import { loginState, mergeLogin, parseKeychain, readOauthAccount, replaceOauthAccount, savedLoginUsable } from '../src/claudeState';

const cur = {
  claudeAiOauth: { accessToken: 'A', refreshToken: 'R', expiresAt: 1 },
  mcpOAuth: { 'slack|x': { t: 1 } },
  future: 7,
};
const next = { accessToken: 'B', refreshToken: 'S', expiresAt: 2 };

test('mergeLogin replaces only claudeAiOauth', () => expect(mergeLogin(cur, next)).toEqual({ ...cur, claudeAiOauth: next }));
test('mergeLogin with no mcpOAuth adds nothing', () =>
  expect(Object.keys(mergeLogin({ claudeAiOauth: cur.claudeAiOauth }, next))).toEqual(['claudeAiOauth']));
test('mergeLogin does not mutate input', () => {
  mergeLogin(cur, next);
  expect(cur.claudeAiOauth.accessToken).toBe('A');
});

const text = JSON.stringify(
  { numStartups: 3, oauthAccount: { accountUuid: 'u1', emailAddress: 'a@x' }, projects: { '/p': {} } },
  null,
  2,
);
test('replaceOauthAccount round-trips unchanged when same account', () =>
  expect(replaceOauthAccount(text, readOauthAccount(text))).toBe(text));
test('replaceOauthAccount swaps only oauthAccount, keeps key order', () => {
  const out = JSON.parse(replaceOauthAccount(text, { accountUuid: 'u2', emailAddress: 'b@y' }));
  expect(Object.keys(out)).toEqual(['numStartups', 'oauthAccount', 'projects']);
  expect(out.oauthAccount.accountUuid).toBe('u2');
  expect(out.projects).toEqual({ '/p': {} });
});
test('trailing newline preserved', () => expect(replaceOauthAccount(text + '\n', readOauthAccount(text)).endsWith('}\n')).toBe(true));
test('no trailing newline added when absent', () => expect(replaceOauthAccount(text, readOauthAccount(text)).endsWith('}')).toBe(true));
test('readOauthAccount rejects truncated JSON', () => expect(() => readOauthAccount(text.slice(0, 20))).toThrow('config-unreadable'));
test('readOauthAccount rejects missing oauthAccount', () => expect(() => readOauthAccount('{}')).toThrow('config-unreadable'));
test('replaceOauthAccount rejects bad JSON', () =>
  expect(() => replaceOauthAccount('{', { accountUuid: 'u', emailAddress: 'e' })).toThrow('config-unreadable'));
test('parseKeychain rejects garbage', () => expect(() => parseKeychain('nope')).toThrow('keychain-unreadable'));
test('parseKeychain rejects non-object JSON', () => expect(() => parseKeychain('42')).toThrow('keychain-unreadable'));
test('parseKeychain error never echoes content', () => {
  try { parseKeychain('{"accessToken":"SECRET"'); } catch (e) { expect(String(e)).not.toContain('SECRET'); }
});

describe('loginState', () => {
  test('live tokens → ok', () => expect(loginState({ claudeAiOauth: { accessToken: 'A', refreshToken: 'R', expiresAt: 1 } })).toBe('ok'));
  test('tokens blanked by Claude after invalid_grant → signed-out', () =>
    expect(loginState({ claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0, accountUuid: 'u1' } })).toBe('signed-out'));
  test('only refresh token blank → signed-out', () =>
    expect(loginState({ claudeAiOauth: { accessToken: 'A', refreshToken: '', expiresAt: 1 } })).toBe('signed-out'));
  test('no claudeAiOauth → missing', () => expect(loginState({ mcpOAuth: {} })).toBe('missing'));
  test('savedLoginUsable mirrors ok', () => {
    expect(savedLoginUsable({ accessToken: 'A', refreshToken: 'R', expiresAt: 1 })).toBe(true);
    expect(savedLoginUsable({ accessToken: '', refreshToken: '', expiresAt: 0 })).toBe(false);
  });
});
