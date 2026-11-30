import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProfileStore } from '../src/profiles';
import { activeAccount, fileLock, restoreBackup, switchTo } from '../src/switcher';
import type { SavedLogin } from '../src/types';
import { MemIO, MemKV, MemSecrets } from './helpers/fakes';

const acct = (uuid: string) => ({ accountUuid: uuid, emailAddress: `${uuid}@x`, organizationName: `Org ${uuid}` });
const tok = (t: string, r = 'R-' + t) => ({ accessToken: t, refreshToken: r, expiresAt: 1 });
const login = (uuid: string, t: string, r?: string): SavedLogin => ({ claudeAiOauth: tok(t, r), oauthAccount: acct(uuid) });
const MCP = { 'slack|1': { accessToken: 'mcp' } };

const noLock = async () => async () => {};

async function setup() {
  const keychain = new MemIO(JSON.stringify({ claudeAiOauth: tok('TOK-U1', 'R-new'), mcpOAuth: MCP }));
  const configText = JSON.stringify({ numStartups: 9, oauthAccount: acct('u1'), projects: { '/p': { x: 1 } } }, null, 2) + '\n';
  const config = new MemIO(configText);
  const store = new ProfileStore(new MemKV(), new MemSecrets());
  await store.upsert({ label: 'Personal', accountUuid: 'u1', email: 'u1@x' }, login('u1', 'TOK-U1', 'R-old'));
  await store.upsert({ label: 'Company', accountUuid: 'u2', email: 'u2@x' }, login('u2', 'TOK-U2'));
  return { keychain, config, configText, store, deps: { keychain, config, store, lock: noLock } };
}

test('happy path swaps only the account parts', async () => {
  const { keychain, config, deps } = await setup();
  const r = await switchTo('u2', deps);
  expect(r).toMatchObject({ ok: true, to: { label: 'Company' }, from: { label: 'Personal' } });
  const kc = JSON.parse(keychain.value);
  expect(kc.claudeAiOauth).toEqual(tok('TOK-U2'));
  expect(kc.mcpOAuth).toEqual(MCP);
  const cfg = JSON.parse(config.value);
  expect(cfg.oauthAccount.accountUuid).toBe('u2');
  expect(cfg.numStartups).toBe(9);
  expect(cfg.projects).toEqual({ '/p': { x: 1 } });
});

test('saves rotated token before leaving', async () => {
  const { store, deps } = await setup();
  await switchTo('u2', deps);
  expect((await store.getLogin('u1'))?.claudeAiOauth.refreshToken).toBe('R-new');
});

test('current-not-saved refuses with zero writes', async () => {
  const { keychain, config, deps } = await setup();
  config.value = JSON.stringify({ oauthAccount: acct('u9') });
  expect(await switchTo('u2', deps)).toEqual({ ok: false, reason: 'current-not-saved' });
  expect(keychain.writes).toEqual([]);
  expect(config.writes).toEqual([]);
});

test('config-unreadable refuses with zero writes', async () => {
  const { keychain, config, configText, deps } = await setup();
  config.value = configText.slice(0, 30);
  expect(await switchTo('u2', deps)).toEqual({ ok: false, reason: 'config-unreadable' });
  expect(keychain.writes.length + config.writes.length).toBe(0);
});

test('keychain-unreadable refuses with zero writes', async () => {
  const { keychain, config, deps } = await setup();
  keychain.value = 'not json';
  expect(await switchTo('u2', deps)).toEqual({ ok: false, reason: 'keychain-unreadable' });
  expect(keychain.writes.length + config.writes.length).toBe(0);
});

test('verify-failed restores the original keychain and config', async () => {
  const { keychain, config, configText, deps } = await setup();
  const original = keychain.value;
  keychain.corruptUntilWrites = 2;
  expect(await switchTo('u2', deps)).toEqual({ ok: false, reason: 'verify-failed' });
  expect(keychain.writes.at(-1)).toBe(original);
  expect(config.value).toBe(configText);
});

test('restore that cannot be verified reports restore-failed (C1)', async () => {
  const { keychain, deps } = await setup();
  keychain.corruptReadsAfterWrite = true;
  expect(await switchTo('u2', deps)).toEqual({ ok: false, reason: 'restore-failed' });
});

test('login-mismatch: token owned by another account refuses with zero writes (I1)', async () => {
  const { keychain, config, store, deps } = await setup();
  const r = await switchTo('u2', { ...deps, tokenOwner: async () => 'u2' });
  expect(r).toEqual({ ok: false, reason: 'login-mismatch' });
  expect(keychain.writes.length + config.writes.length).toBe(0);
  expect((await store.getLogin('u1'))?.claudeAiOauth.refreshToken).toBe('R-old');
});

test('token owner matching current account proceeds', async () => {
  const { deps } = await setup();
  expect(await switchTo('u2', { ...deps, tokenOwner: async () => 'u1' })).toMatchObject({ ok: true });
});

test('unknown token owner (offline/expired) proceeds', async () => {
  const { deps } = await setup();
  expect(await switchTo('u2', { ...deps, tokenOwner: async () => undefined })).toMatchObject({ ok: true });
});

test('restoreBackup puts back the keychain and account from before the last switch', async () => {
  const { keychain, config, configText, deps } = await setup();
  const original = keychain.value;
  await switchTo('u2', deps);
  expect(await restoreBackup(deps)).toEqual({ ok: true });
  expect(keychain.value).toBe(original);
  expect(JSON.parse(config.value).oauthAccount).toEqual(JSON.parse(configText).oauthAccount);
});

test('restoreBackup with no backup reports no-backup', async () => {
  const { deps } = await setup();
  expect(await restoreBackup(deps)).toEqual({ ok: false, reason: 'no-backup' });
});

test('keychain write failure restores and reports, without leaking tokens', async () => {
  const { keychain, config, configText, deps } = await setup();
  keychain.failWrite = true;
  const r = await switchTo('u2', deps);
  expect(r).toEqual({ ok: false, reason: 'verify-failed' });
  expect(JSON.stringify(r)).not.toContain('TOK-');
  expect(config.value).toBe(configText);
});

test('already-active makes no writes', async () => {
  const { keychain, config, deps } = await setup();
  expect(await switchTo('u1', deps)).toEqual({ ok: false, reason: 'already-active' });
  expect(keychain.writes.length + config.writes.length).toBe(0);
});

test('unknown-target makes no writes', async () => {
  const { keychain, deps } = await setup();
  expect(await switchTo('nope', deps)).toEqual({ ok: false, reason: 'unknown-target' });
  expect(keychain.writes).toEqual([]);
});

test('busy when lock is held', async () => {
  const { deps } = await setup();
  const lock = async (): Promise<() => Promise<void>> => { throw new Error('busy'); };
  expect(await switchTo('u2', { ...deps, lock })).toEqual({ ok: false, reason: 'busy' });
});

test('logged out (no oauthAccount, no token) switches without save-back', async () => {
  const { keychain, config, store, deps } = await setup();
  keychain.value = JSON.stringify({ mcpOAuth: MCP });
  config.value = JSON.stringify({ numStartups: 1 }, null, 2);
  const r = await switchTo('u2', deps);
  expect(r).toMatchObject({ ok: true, to: { label: 'Company' } });
  expect(JSON.parse(keychain.value)).toEqual({ mcpOAuth: MCP, claudeAiOauth: tok('TOK-U2') });
  expect((await store.getLogin('u1'))?.claudeAiOauth.refreshToken).toBe('R-old');
});

test('token present but oauthAccount missing is refused', async () => {
  const { config, deps } = await setup();
  config.value = JSON.stringify({ numStartups: 1 });
  expect(await switchTo('u2', deps)).toEqual({ ok: false, reason: 'config-unreadable' });
});

test('lock is released after a switch', async () => {
  const { deps } = await setup();
  let released = 0;
  const lock = async () => async () => { released++; };
  await switchTo('u2', { ...deps, lock });
  await switchTo('u1', { ...deps, lock });
  expect(released).toBe(2);
});

test('activeAccount resolves the profile', async () => {
  const { store, configText } = await setup();
  expect(activeAccount(configText, store)).toMatchObject({ uuid: 'u1', email: 'u1@x', profile: { label: 'Personal' } });
});

test('fileLock: second take is busy, release frees it, stale lock is taken over', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cas-lock-'));
  const p = join(dir, 'switch.lock');
  const take = fileLock(p, 30_000);
  const release = await take();
  await expect(take()).rejects.toThrow('busy');
  await release();
  const release2 = await take();
  await release2();
  writeFileSync(p, '');
  const old = new Date(Date.now() - 60_000);
  utimesSync(p, old, old);
  const release3 = await take();
  await release3();
});

test('signed-out current login is not saved over the profile (would blank it)', async () => {
  const { keychain, store, deps } = await setup();
  keychain.value = JSON.stringify({ claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0 }, mcpOAuth: MCP });
  const r = await switchTo('u2', deps);
  expect(r).toMatchObject({ ok: true, to: { label: 'Company' } });
  expect((await store.getLogin('u1'))?.claudeAiOauth.refreshToken).toBe('R-old');
});

test('switching to a profile whose saved login is signed out is refused with zero writes', async () => {
  const { keychain, config, store, deps } = await setup();
  await store.saveLogin('u2', login('u2', '', ''));
  expect(await switchTo('u2', deps)).toEqual({ ok: false, reason: 'target-signed-out' });
  expect(keychain.writes.length + config.writes.length).toBe(0);
});
