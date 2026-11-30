import { mismatchText, resetIn, severity, statusText, tooltipMarkdown } from '../src/format';
import type { UsageSnapshot } from '../src/types';

const snap = (h: number, w: number, extra: Partial<UsageSnapshot> = {}): UsageSnapshot => ({
  fiveHour: { name: '5h', utilization: h, resetsAt: '2026-11-20T12:14:00Z' },
  sevenDay: { name: 'wk', utilization: w, resetsAt: '2026-11-23T14:00:00Z' },
  extras: [],
  fetchedAt: Date.parse('2026-11-20T09:58:00Z'),
  stale: false,
  ...extra,
});
const NOW = Date.parse('2026-11-20T10:00:00Z');

test('statusText with usage', () => expect(statusText('Personal', snap(42.4, 18))).toBe('$(account) Personal · 5h 42% · wk 18%'));
test('statusText without usage', () => expect(statusText('Personal', undefined)).toBe('$(account) Personal'));
test('statusText stale', () => expect(statusText('Personal', snap(1, 2, { stale: true }))).toBe('$(account) Personal · 5h 1% · wk 2% (stale)'));
test('statusText with only weekly', () =>
  expect(statusText('P', { extras: [], fetchedAt: 0, stale: false, sevenDay: { name: 'wk', utilization: 5 } })).toBe('$(account) P · wk 5%'));
test('mismatchText', () => expect(mismatchText('Company', 'Personal')).toBe('$(warning) Company ≠ project (Personal)'));

test('severity thresholds', () => {
  expect(severity(snap(79, 0))).toBe('ok');
  expect(severity(snap(80, 0))).toBe('warn');
  expect(severity(snap(0, 95))).toBe('error');
  expect(severity(snap(10, 96))).toBe('error');
  expect(severity(undefined)).toBe('ok');
});

test('resetIn formats', () => {
  expect(resetIn('2026-11-20T12:14:00Z', NOW)).toBe('2h 14m');
  expect(resetIn(new Date(NOW + 76 * 3600_000).toISOString(), NOW)).toBe('3d 4h');
  expect(resetIn(new Date(NOW + 9 * 60_000).toISOString(), NOW)).toBe('9m');
  expect(resetIn('2026-11-20T09:00:00Z', NOW)).toBe('now');
  expect(resetIn(undefined, NOW)).toBe('');
  expect(resetIn('not a date', NOW)).toBe('');
});

test('tooltip includes windows, percentages, resets, account, update time', () => {
  const md = tooltipMarkdown({ label: 'Company', email: 'me@co', org: 'Acme', usage: snap(42, 18), now: NOW });
  for (const s of ['Company', 'me@co', 'Acme', '5h', '42%', 'wk', '18%', 'resets in 2h 14m', 'Updated']) expect(md).toContain(s);
  expect(md).toContain('████░░░░░░');
});

test('tooltip without usage says so', () =>
  expect(tooltipMarkdown({ label: 'P', email: 'e', now: NOW })).toContain('Usage not loaded yet'));
