import { promises as fs } from 'node:fs';
import { mergeLogin, parseKeychain, readOauthAccount, replaceOauthAccount, savedLoginUsable } from './claudeState';
import type { ConfigIO, KeychainIO } from './io';
import type { ProfileStore } from './profiles';
import type { OauthAccount, Profile } from './types';

export type SwitchFailure =
  | 'busy'
  | 'unknown-target'
  | 'current-not-saved'
  | 'config-unreadable'
  | 'keychain-unreadable'
  | 'verify-failed'
  | 'restore-failed'
  | 'login-mismatch'
  | 'target-signed-out'
  | 'already-active';

export type SwitchResult = { ok: true; from?: Profile; to: Profile } | { ok: false; reason: SwitchFailure };

export interface SwitchDeps {
  keychain: KeychainIO;
  config: ConfigIO;
  store: ProfileStore;
  lock: () => Promise<() => Promise<void>>;
  /** Which account an access token belongs to (undefined = can't tell). Guards save-back against swapped tokens. */
  tokenOwner?: (accessToken: string) => Promise<string | undefined>;
}

interface Backup {
  keychain: string;
  oauthAccount?: OauthAccount;
}

export function activeAccount(configText: string, store: ProfileStore): { uuid: string; email: string; profile?: Profile } {
  const a = readOauthAccount(configText);
  return { uuid: a.accountUuid, email: a.emailAddress, profile: store.byUuid(a.accountUuid) };
}

/** Exclusive lock file. Throws Error('busy') if held and fresher than staleMs. */
export function fileLock(path: string, staleMs = 30_000): () => Promise<() => Promise<void>> {
  return async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const h = await fs.open(path, 'wx');
        await h.close();
        return async () => { await fs.rm(path, { force: true }); };
      } catch (e: any) {
        if (e?.code !== 'EEXIST') throw new Error('busy');
        const st = await fs.stat(path).catch(() => undefined);
        if (st && Date.now() - st.mtimeMs > staleMs) {
          await fs.rm(path, { force: true });
          continue;
        }
        throw new Error('busy');
      }
    }
    throw new Error('busy');
  };
}

function fail(reason: SwitchFailure): SwitchResult {
  return { ok: false, reason };
}

/**
 * Switch Claude Code's login to the saved profile `targetUuid`.
 * Order: save the current (possibly rotated) login → back up → write keychain → write config → verify.
 * Any failure after the first write restores the originals. Results never include token material.
 */
export async function switchTo(targetUuid: string, d: SwitchDeps): Promise<SwitchResult> {
  let release: (() => Promise<void>) | undefined;
  try {
    release = await d.lock();
  } catch {
    return fail('busy');
  }
  try {
    const target = d.store.byUuid(targetUuid);
    const targetLogin = target && (await d.store.getLogin(targetUuid));
    if (!target || !targetLogin) return fail('unknown-target');
    if (!savedLoginUsable(targetLogin.claudeAiOauth)) return fail('target-signed-out');

    let configText: string;
    let rawKeychain: string;
    try { configText = await d.config.read(); } catch { return fail('config-unreadable'); }
    try { rawKeychain = await d.keychain.read(); } catch { return fail('keychain-unreadable'); }

    let kc;
    try { kc = parseKeychain(rawKeychain); } catch { return fail('keychain-unreadable'); }

    // Who is logged in now? A logged-out state (no account block AND no token) is allowed.
    let current: OauthAccount | undefined;
    try {
      current = readOauthAccount(configText);
    } catch {
      let parsedOk = true;
      try { JSON.parse(configText); } catch { parsedOk = false; }
      if (!parsedOk || kc.claudeAiOauth) return fail('config-unreadable');
    }

    let from: Profile | undefined;
    if (current) {
      if (current.accountUuid === targetUuid) return fail('already-active');
      from = d.store.byUuid(current.accountUuid);
      if (!from) return fail('current-not-saved');
      // A login Claude has already cleared would blank the saved copy: keep the saved one instead.
      const live = savedLoginUsable(kc.claudeAiOauth);
      if (live && kc.claudeAiOauth && d.tokenOwner) {
        // If the Keychain token isn't this account's (e.g. an old Claude process wrote back after a switch),
        // saving it would file one account's login under the other's name. Refuse instead.
        const owner = await d.tokenOwner(kc.claudeAiOauth.accessToken).catch(() => undefined);
        if (owner && owner !== current.accountUuid) return fail('login-mismatch');
      }
      if (live && kc.claudeAiOauth) {
        await d.store.saveLogin(current.accountUuid, { claudeAiOauth: kc.claudeAiOauth, oauthAccount: current });
      }
    }

    await d.store.setBackup(JSON.stringify({ keychain: rawKeychain, oauthAccount: current } satisfies Backup));
    const newKeychain = JSON.stringify(mergeLogin(kc, targetLogin.claudeAiOauth));
    const newConfig = replaceOauthAccount(configText, targetLogin.oauthAccount);

    /** Put both originals back and confirm they stuck. */
    const restore = async (): Promise<boolean> => {
      try { await d.keychain.write(rawKeychain); } catch { /* checked below */ }
      try { await d.config.write(configText); } catch { /* checked below */ }
      try {
        const [k, c] = await Promise.all([d.keychain.read(), d.config.read()]);
        return k === rawKeychain && c === configText;
      } catch {
        return false;
      }
    };

    let stuck = false;
    try {
      await d.keychain.write(newKeychain);
      await d.config.write(newConfig);
      const [kcBack, cfgBack] = await Promise.all([d.keychain.read(), d.config.read()]);
      stuck = kcBack === newKeychain && cfgBack === newConfig;
    } catch {
      stuck = false;
    }
    if (!stuck) return fail((await restore()) ? 'verify-failed' : 'restore-failed');
    return { ok: true, from, to: target };
  } finally {
    await release().catch(() => {});
  }
}

export type RestoreResult = { ok: true } | { ok: false; reason: 'no-backup' | 'busy' | 'config-unreadable' | 'restore-failed' };

/** Put back the Keychain login and account block saved just before the last switch. */
export async function restoreBackup(d: SwitchDeps): Promise<RestoreResult> {
  const raw = await d.store.getBackup();
  let b: Backup | undefined;
  try { b = raw ? (JSON.parse(raw) as Backup) : undefined; } catch { b = undefined; }
  if (!b || typeof b.keychain !== 'string') return { ok: false, reason: 'no-backup' };
  let release: () => Promise<void>;
  try { release = await d.lock(); } catch { return { ok: false, reason: 'busy' }; }
  try {
    let newConfig: string | undefined;
    if (b.oauthAccount) {
      try { newConfig = replaceOauthAccount(await d.config.read(), b.oauthAccount); } catch { return { ok: false, reason: 'config-unreadable' }; }
    }
    try {
      await d.keychain.write(b.keychain);
      if (newConfig !== undefined) await d.config.write(newConfig);
      const k = await d.keychain.read();
      const c = newConfig !== undefined ? await d.config.read() : undefined;
      return k === b.keychain && c === newConfig ? { ok: true } : { ok: false, reason: 'restore-failed' };
    } catch {
      return { ok: false, reason: 'restore-failed' };
    }
  } finally {
    await release().catch(() => {});
  }
}
