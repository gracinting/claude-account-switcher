import type { ClaudeAiOauth, KeychainBlob, OauthAccount } from './types';

// Errors carry only a code: never any of the input, which may contain tokens.

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseObject(raw: string, code: string): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new Error(code);
  }
  if (!isPlainObject(v)) throw new Error(code);
  return v;
}

export function parseKeychain(raw: string): KeychainBlob {
  return parseObject(raw, 'keychain-unreadable') as KeychainBlob;
}

/** Copy of `current` with only the Claude account login replaced. MCP logins etc. are untouched. */
export function mergeLogin(current: KeychainBlob, claudeAiOauth: ClaudeAiOauth): KeychainBlob {
  return { ...current, claudeAiOauth };
}

export function readOauthAccount(claudeJsonText: string): OauthAccount {
  const obj = parseObject(claudeJsonText, 'config-unreadable');
  const acct = obj.oauthAccount;
  if (!isPlainObject(acct) || typeof acct.accountUuid !== 'string' || !acct.accountUuid) {
    throw new Error('config-unreadable');
  }
  return acct as OauthAccount;
}

/** Replace only `oauthAccount` in ~/.claude.json text, keeping key order, 2-space indent and trailing newline. */
export function replaceOauthAccount(claudeJsonText: string, acct: OauthAccount): string {
  const obj = parseObject(claudeJsonText, 'config-unreadable');
  obj.oauthAccount = acct;
  const out = JSON.stringify(obj, null, 2);
  return claudeJsonText.endsWith('\n') ? out + '\n' : out;
}

/** A login Claude Code has cleared (it blanks the tokens after an `invalid_grant`) can't be used again. */
export function savedLoginUsable(o: ClaudeAiOauth | undefined): boolean {
  return !!o && typeof o.accessToken === 'string' && !!o.accessToken && typeof o.refreshToken === 'string' && !!o.refreshToken;
}

export type LoginState = 'ok' | 'signed-out' | 'missing';

export function loginState(kc: KeychainBlob): LoginState {
  if (!kc.claudeAiOauth) return 'missing';
  return savedLoginUsable(kc.claudeAiOauth) ? 'ok' : 'signed-out';
}
