import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeJsonFile, securityKeychain } from '../src/io';

const SERVICE = 'claude-account-switcher-test';
const kc = securityKeychain(SERVICE);

afterAll(() => {
  try { execFileSync('/usr/bin/security', ['delete-generic-password', '-s', SERVICE], { stdio: 'ignore' }); } catch { /* already gone */ }
});

test('keychain write then read round-trips tricky characters', async () => {
  const v = JSON.stringify({ a: 'x"y\'z \\ $HOME `cmd` ✓', n: 1 });
  await kc.write(v);
  expect(await kc.read()).toBe(v);
});

test('keychain write updates in place', async () => {
  await kc.write('{"v":1}');
  await kc.write('{"v":2}');
  expect(await kc.read()).toBe('{"v":2}');
});

test('keychain read of missing item rejects without leaking', async () => {
  await expect(securityKeychain('claude-account-switcher-missing').read()).rejects.toThrow('keychain-unreadable');
});

test('config file write is atomic, 0600, no temp left behind', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cas-'));
  const p = join(dir, '.claude.json');
  writeFileSync(p, '{"old":true}', { mode: 0o644 });
  const cfg = claudeJsonFile(p);
  await cfg.write('{"new":true}\n');
  expect(await cfg.read()).toBe('{"new":true}\n');
  expect(statSync(p).mode & 0o777).toBe(0o600);
  expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
});

test('keychain write larger than the security -i line limit round-trips (C1)', async () => {
  for (const size of [3403, 5000, 20000]) {
    const v = JSON.stringify({ pad: 'x'.repeat(size) });
    await kc.write(v);
    expect((await kc.read()).length).toBe(v.length);
    expect(await kc.read()).toBe(v);
  }
});
