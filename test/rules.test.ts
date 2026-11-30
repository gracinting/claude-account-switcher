import { expectedAccount, sameLabel } from '../src/rules';

const home = '/Users/me';
const rules = [
  { path: '~/Work/**', account: 'Company' },
  { path: '/opt/side/**', account: 'Personal' },
];

test('matches folder under rule', () => expect(expectedAccount('/Users/me/Work/api', rules, undefined, 'Personal', home)).toBe('Company'));
test('matches the rule root itself', () => expect(expectedAccount('/Users/me/Work', rules, undefined, 'Personal', home)).toBe('Company'));
test('trailing slash on folder still matches', () => expect(expectedAccount('/Users/me/Work/', rules, undefined, 'Personal', home)).toBe('Company'));
test('no prefix false-positive', () => expect(expectedAccount('/Users/me/Workshop', rules, undefined, 'Personal', home)).toBe('Personal'));
test('absolute rule path', () => expect(expectedAccount('/opt/side/x', rules, undefined, undefined, home)).toBe('Personal'));
test('first match wins', () =>
  expect(expectedAccount('/Users/me/Work/x', [...rules, { path: '~/**', account: 'Other' }], undefined, undefined, home)).toBe('Company'));
test('override beats rules', () => expect(expectedAccount('/Users/me/Work/x', rules, 'Personal', undefined, home)).toBe('Personal'));
test('empty override is ignored', () => expect(expectedAccount('/Users/me/Work/x', rules, '', undefined, home)).toBe('Company'));
test('no folder → undefined', () => expect(expectedAccount(undefined, rules, undefined, 'Personal', home)).toBeUndefined());
test('no match and no default → undefined', () => expect(expectedAccount('/tmp/x', rules, undefined, undefined, home)).toBeUndefined());
test('empty default → undefined', () => expect(expectedAccount('/tmp/x', rules, undefined, '', home)).toBeUndefined());
test('single * does not cross /', () => expect(expectedAccount('/Users/me/a/b', [{ path: '~/*', account: 'C' }], undefined, undefined, home)).toBeUndefined());
test('regex chars in path are literal', () =>
  expect(expectedAccount('/Users/me/aXb', [{ path: '~/a.b/**', account: 'C' }], undefined, undefined, home)).toBeUndefined());
test('labels compare case-insensitively', () => expect(sameLabel('company', 'Company')).toBe(true));
test('different labels differ', () => expect(sameLabel('Personal', 'Company')).toBe(false));

test('case-insensitive path matching when requested (macOS)', () =>
  expect(expectedAccount('/Users/me/Work/x', [{ path: '~/work/**', account: 'C' }], undefined, 'P', home, true)).toBe('C'));
test('case-sensitive path matching when not requested', () =>
  expect(expectedAccount('/Users/me/Work/x', [{ path: '~/work/**', account: 'C' }], undefined, 'P', home, false)).toBe('P'));
