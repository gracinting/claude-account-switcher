import type { ProfileStore } from './profiles';
import type { Profile } from './types';

export type MismatchResult =
  | { kind: 'ok' }
  | { kind: 'switch'; target: Profile }
  | { kind: 'missing-profile'; expected: string };

/** Compare the project's expected account with the active one. Works for unsaved and logged-out states too. */
export function evaluateMismatch(expected: string | undefined, currentUuid: string | undefined, store: ProfileStore): MismatchResult {
  if (!expected) return { kind: 'ok' };
  const target = store.byLabel(expected);
  if (!target) return { kind: 'missing-profile', expected };
  return target.accountUuid === currentUuid ? { kind: 'ok' } : { kind: 'switch', target };
}

export const AUTO_SWITCH_COOLDOWN_MS = 300_000;

/** Never auto-switch twice within the cooldown: guards against a reload loop. */
export function autoSwitchAllowed(lastAutoSwitchAt: number | undefined, now: number, cooldownMs = AUTO_SWITCH_COOLDOWN_MS): boolean {
  return lastAutoSwitchAt === undefined || now - lastAutoSwitchAt > cooldownMs;
}
