import type { UsageSnapshot, UsageWindow } from './types';

export type Severity = 'ok' | 'warn' | 'error';

const pct = (n: number) => `${Math.round(n)}%`;

function windows(u: UsageSnapshot): UsageWindow[] {
  return [u.fiveHour, u.sevenDay].filter((w): w is UsageWindow => !!w);
}

/** Based on whichever of the 5-hour / weekly windows is higher: ≥95 error, ≥80 warn. */
export function severity(u: UsageSnapshot | undefined): Severity {
  if (!u) return 'ok';
  const max = Math.max(0, ...windows(u).map((w) => w.utilization));
  return max >= 95 ? 'error' : max >= 80 ? 'warn' : 'ok';
}

export function statusText(label: string, u: UsageSnapshot | undefined): string {
  const parts = [`$(account) ${label}`];
  if (u) parts.push(...windows(u).map((w) => `${w.name} ${pct(w.utilization)}`));
  return parts.join(' · ') + (u?.stale ? ' (stale)' : '');
}

export function mismatchText(active: string, expected: string): string {
  return `$(warning) ${active} ≠ project (${expected})`;
}

export function resetIn(resetsAt: string | undefined, now: number): string {
  if (!resetsAt) return '';
  const t = Date.parse(resetsAt);
  if (Number.isNaN(t)) return '';
  const mins = Math.round((t - now) / 60_000);
  if (mins <= 0) return 'now';
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function bar(p: number): string {
  const filled = Math.max(0, Math.min(10, Math.round(p / 10)));
  return '█'.repeat(filled) + '░'.repeat(10 - filled);
}

function ago(then: number, now: number): string {
  const mins = Math.max(0, Math.round((now - then) / 60_000));
  return mins < 1 ? 'just now' : mins < 60 ? `${mins}m ago` : `${Math.floor(mins / 60)}h ${mins % 60}m ago`;
}

export function tooltipMarkdown(p: { label: string; email: string; org?: string; usage?: UsageSnapshot; now: number }): string {
  const lines = [`**Claude: ${p.label}**`, '', `${p.email}${p.org ? ` · ${p.org}` : ''}`, ''];
  if (!p.usage) {
    lines.push('Usage not loaded yet.');
  } else {
    for (const w of [...windows(p.usage), ...p.usage.extras]) {
      const r = resetIn(w.resetsAt, p.now);
      lines.push(`\`${w.name.padEnd(7)}\` \`${bar(w.utilization)}\` ${pct(w.utilization)}${r ? ` — resets in ${r}` : ''}  `);
    }
    lines.push('', `_Updated ${ago(p.usage.fetchedAt, p.now)}${p.usage.stale ? ' (stale)' : ''}_`);
  }
  lines.push('', 'Click to switch account');
  return lines.join('\n');
}
