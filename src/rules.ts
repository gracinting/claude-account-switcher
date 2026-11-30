import type { FolderRule } from './types';

export function sameLabel(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function stripTrailingSlash(p: string): string {
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

function globToRegex(pattern: string, caseInsensitive: boolean): RegExp {
  let body = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        body += '.*';
        i++;
      } else {
        body += '[^/]*';
      }
    } else {
      body += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  // "/base/**" also matches "/base" itself.
  if (body.endsWith('/.*')) body = body.slice(0, -3) + '(?:/.*)?';
  return new RegExp(`^${body}$`, caseInsensitive ? 'i' : '');
}

function expandHome(p: string, home: string): string {
  return p === '~' || p.startsWith('~/') ? home + p.slice(1) : p;
}

/** Which account label the project at `folder` expects, or undefined if none. */
export function expectedAccount(
  folder: string | undefined,
  rules: FolderRule[],
  override: string | undefined,
  defaultAccount: string | undefined,
  home: string,
  caseInsensitive = process.platform === 'darwin',
): string | undefined {
  if (!folder) return undefined;
  if (override && override.trim()) return override.trim();
  const target = stripTrailingSlash(folder);
  for (const rule of rules) {
    if (!rule?.path || !rule?.account) continue;
    if (globToRegex(stripTrailingSlash(expandHome(rule.path, home)), caseInsensitive).test(target)) return rule.account;
  }
  return defaultAccount && defaultAccount.trim() ? defaultAccount.trim() : undefined;
}
