# Claude Account Switcher Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local VS Code extension that switches the Claude Code login between saved accounts in one click, flags projects that are open on the wrong account, and shows 5-hour and weekly usage in the status bar.

**Architecture:** Pure modules (folder rules, login transforms, usage parsing, formatting) sit behind small injectable interfaces for the Keychain, the filesystem, the secret store and the HTTP client. A single `switcher` module runs the save → merge → write → verify → reload sequence. `extension.ts` only wires VS Code APIs to these modules.

**Tech Stack:** TypeScript 5, esbuild (bundling), vitest (unit tests), `@types/vscode` ^1.90, `@vscode/vsce` (packaging). No runtime npm dependencies. Node v24 / npm 11 / VS Code 1.147 are installed.

**Spec:** `docs/superpowers/specs/2026-11-20-claude-account-switcher-design.md`

## Global Constraints

- macOS only. The Keychain is reached through `/usr/bin/security`.
- No runtime npm dependencies (devDependencies only).
- The Keychain item is service `Claude Code-credentials`, account = `os.userInfo().username`.
- A switch replaces **only** `claudeAiOauth` in the Keychain JSON and **only** `oauthAccount` in `~/.claude.json`. Every other key is preserved.
- Tokens never appear in logs, error messages, process arguments or plain files. Keychain writes go through `security -i` on stdin, with the value hex-encoded (`-X`).
- Never switch for any reason other than a folder rule or a user click. Never switch based on usage.
- Never refresh an OAuth token from this extension.
- Usage request: `GET https://api.anthropic.com/api/oauth/usage`, headers `Authorization: Bearer <accessToken>` and `anthropic-beta: oauth-2025-04-20`. Poll every 5 minutes, active account only.
- Color thresholds: warning ≥ 80%, error ≥ 95%, based on whichever usage window is higher.
- Settings namespace `claudeAccounts`: `folderRules` (`{path, account}[]`), `defaultAccount` (string), `onMismatch` (`"ask"` | `"switch"` | `"warn"`, default `"ask"`). Per-project override: `claudeAccounts.account`.
- Status text: `$(account) <Label> · 5h <n>% · wk <n>%`. Mismatch: `$(warning) <Active> ≠ project (<Expected>)`. During a switch: `$(sync~spin) Switching…`.
- After a successful switch, run `workbench.action.reloadWindow` immediately, with no prompt.

## Review Focus

1. **`~/.claude.json` is malformed or missing `oauthAccount`, for example caught mid-write by Claude.** Expected: the switch is refused, nothing is written, and the user sees "Couldn't read Claude's config; nothing changed." Test goes in Task 5.
2. **The active account isn't saved as a profile when the user switches away from it.** Expected: the switch is refused and the user is offered "Save current login first". The current login must never be silently overwritten. Test goes in Task 5.
3. **The Keychain JSON has no `mcpOAuth`, or has unknown extra keys.** Expected: every key except `claudeAiOauth` round-trips untouched, and nothing is added. Test goes in Task 2.
4. **Empty window or multi-root workspace.** Expected: an empty window gets no mismatch check. A multi-root workspace uses the first folder. Rule account names match case-insensitively ("company" matches "Company"). Test goes in Task 1.
5. **The usage endpoint returns 401, 429, a network error or an unexpected shape.** Expected: the status bar keeps the last values marked stale, nothing throws, and the error text contains no token. Test goes in Task 6.

---

### Task 1: Scaffold, shared types, folder rules

**Files:**
- Create: `package.json`, `tsconfig.json`, `esbuild.mjs`, `.vscodeignore`, `.gitignore`, `vitest.config.ts`
- Create: `src/types.ts`, `src/rules.ts`
- Test: `test/rules.test.ts`

**Interfaces:**
- Produces (`src/types.ts`):
  ```ts
  export interface OauthAccount { accountUuid: string; emailAddress: string; organizationName?: string; displayName?: string; [k: string]: unknown }
  export interface ClaudeAiOauth { accessToken: string; refreshToken: string; expiresAt: number; [k: string]: unknown }
  export interface KeychainBlob { claudeAiOauth?: ClaudeAiOauth; [k: string]: unknown }
  export interface Profile { label: string; accountUuid: string; email: string; orgName?: string }
  export interface SavedLogin { claudeAiOauth: ClaudeAiOauth; oauthAccount: OauthAccount }
  export interface FolderRule { path: string; account: string }
  export interface UsageWindow { name: string; utilization: number; resetsAt?: string }
  export interface UsageSnapshot { fiveHour?: UsageWindow; sevenDay?: UsageWindow; extras: UsageWindow[]; fetchedAt: number; stale: boolean }
  ```
- Produces (`src/rules.ts`): `expectedAccount(folder: string | undefined, rules: FolderRule[], override: string | undefined, defaultAccount: string | undefined, home: string): string | undefined` and `sameLabel(a: string, b: string): boolean`.

- [ ] **Step 1: Scaffold the project.** Run `git init`. `package.json`: name `claude-account-switcher`, `publisher` `local`, `engines.vscode` `^1.90.0`, `main` `./dist/extension.js`, `activationEvents` `["onStartupFinished"]`. `contributes.commands` declares `claudeAccounts.switch`, `claudeAccounts.saveCurrent`, `claudeAccounts.addAnother`, `claudeAccounts.removeProfile` and `claudeAccounts.refreshUsage`, all titled `Claude Accounts: …`. `contributes.configuration` declares the settings from Global Constraints. Scripts: `build` (`node esbuild.mjs`, which bundles `src/extension.ts` into `dist/extension.js` as cjs for node with `external: ['vscode']`), `test` (`vitest run`) and `package` (`vsce package --no-dependencies`). devDependencies: `typescript`, `esbuild`, `vitest`, `@types/vscode@1.90.0`, `@types/node`, `@vscode/vsce`. Then run `npm install`.

- [ ] **Step 2: Write the failing test** `test/rules.test.ts`:
  ```ts
  const home = '/Users/me';
  const rules = [{ path: '~/Work/**', account: 'Company' }, { path: '/opt/side/**', account: 'Personal' }];
  test('matches folder under rule', () => expect(expectedAccount('/Users/me/Work/api', rules, undefined, 'Personal', home)).toBe('Company'));
  test('matches the rule root itself', () => expect(expectedAccount('/Users/me/Work', rules, undefined, 'Personal', home)).toBe('Company'));
  test('no prefix false-positive', () => expect(expectedAccount('/Users/me/Workshop', rules, undefined, 'Personal', home)).toBe('Personal'));
  test('first match wins', () => expect(expectedAccount('/Users/me/Work/x', [...rules, { path: '~/**', account: 'Other' }], undefined, undefined, home)).toBe('Company'));
  test('override beats rules', () => expect(expectedAccount('/Users/me/Work/x', rules, 'Personal', undefined, home)).toBe('Personal'));
  test('no folder → undefined', () => expect(expectedAccount(undefined, rules, undefined, 'Personal', home)).toBeUndefined());
  test('no match and no default → undefined', () => expect(expectedAccount('/tmp/x', rules, undefined, undefined, home)).toBeUndefined());
  test('single * does not cross /', () => expect(expectedAccount('/Users/me/a/b', [{ path: '~/*', account: 'C' }], undefined, undefined, home)).toBeUndefined());
  test('labels compare case-insensitively', () => expect(sameLabel('company', 'Company')).toBe(true));
  ```

- [ ] **Step 3: Run** `npx vitest run test/rules.test.ts`. Expected: FAIL (module not found).

- [ ] **Step 4: Implement `src/types.ts` and `src/rules.ts`.** Expand a leading `~` to `home`. Convert the glob to an anchored regex: `**` matches any characters including `/`, `*` matches any characters except `/`, and every other character is escaped. A pattern ending in `/**` also matches the bare prefix folder. Strip trailing slashes from `folder` before matching.

- [ ] **Step 5: Run** `npx vitest run test/rules.test.ts`. Expected: all PASS.

- [ ] **Step 6: Commit** — `git add -A && git commit -m "feat: scaffold extension and folder rules"`

---

### Task 2: Login transforms (pure)

**Files:**
- Create: `src/claudeState.ts`
- Test: `test/claudeState.test.ts`

**Interfaces:**
- Consumes: the types from Task 1.
- Produces:
  - `parseKeychain(raw: string): KeychainBlob` (throws `Error('keychain-unreadable')`)
  - `mergeLogin(current: KeychainBlob, claudeAiOauth: ClaudeAiOauth): KeychainBlob`
  - `readOauthAccount(claudeJsonText: string): OauthAccount` (throws `Error('config-unreadable')` on bad JSON or a missing `accountUuid`)
  - `replaceOauthAccount(claudeJsonText: string, acct: OauthAccount): string`

- [ ] **Step 1: Write the failing tests:**
  ```ts
  const cur = { claudeAiOauth: { accessToken: 'A', refreshToken: 'R', expiresAt: 1 }, mcpOAuth: { 'slack|x': { t: 1 } }, future: 7 };
  const next = { accessToken: 'B', refreshToken: 'S', expiresAt: 2 };
  test('mergeLogin replaces only claudeAiOauth', () => expect(mergeLogin(cur, next)).toEqual({ ...cur, claudeAiOauth: next }));
  test('mergeLogin with no mcpOAuth adds nothing', () => expect(Object.keys(mergeLogin({ claudeAiOauth: cur.claudeAiOauth }, next))).toEqual(['claudeAiOauth']));
  test('mergeLogin does not mutate input', () => { mergeLogin(cur, next); expect(cur.claudeAiOauth.accessToken).toBe('A'); });
  const text = JSON.stringify({ numStartups: 3, oauthAccount: { accountUuid: 'u1', emailAddress: 'a@x' }, projects: { '/p': {} } }, null, 2);
  test('replaceOauthAccount round-trips unchanged when same account', () => expect(replaceOauthAccount(text, readOauthAccount(text))).toBe(text));
  test('replaceOauthAccount swaps only oauthAccount, keeps key order', () => {
    const out = JSON.parse(replaceOauthAccount(text, { accountUuid: 'u2', emailAddress: 'b@y' }));
    expect(Object.keys(out)).toEqual(['numStartups', 'oauthAccount', 'projects']);
    expect(out.oauthAccount.accountUuid).toBe('u2'); expect(out.projects).toEqual({ '/p': {} });
  });
  test('trailing newline preserved', () => expect(replaceOauthAccount(text + '\n', readOauthAccount(text)).endsWith('}\n')).toBe(true));
  test('readOauthAccount rejects truncated JSON', () => expect(() => readOauthAccount(text.slice(0, 20))).toThrow('config-unreadable'));
  test('readOauthAccount rejects missing oauthAccount', () => expect(() => readOauthAccount('{}')).toThrow('config-unreadable'));
  test('parseKeychain rejects garbage', () => expect(() => parseKeychain('nope')).toThrow('keychain-unreadable'));
  ```

- [ ] **Step 2: Run** `npx vitest run test/claudeState.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `src/claudeState.ts`.** In `replaceOauthAccount`, parse the text, assign the new `oauthAccount` in place (which keeps key order), and re-stringify with 2-space indentation. Keep a trailing newline only if the input had one. Error messages carry only the error code, never any file content.

- [ ] **Step 4: Run** `npx vitest run test/claudeState.test.ts`. Expected: all PASS.

- [ ] **Step 5: Commit** — `git commit -am "feat: login transforms that preserve unrelated keys"`

---

### Task 3: Keychain and config-file adapters

**Files:**
- Create: `src/io.ts`
- Test: `test/io.integration.test.ts` (macOS only; uses a throwaway Keychain service)

**Interfaces:**
- Produces:
  ```ts
  export interface KeychainIO { read(): Promise<string>; write(value: string): Promise<void> }
  export interface ConfigIO { read(): Promise<string>; write(text: string): Promise<void> }
  export function securityKeychain(service = 'Claude Code-credentials', account = os.userInfo().username): KeychainIO
  export function claudeJsonFile(path = join(os.homedir(), '.claude.json')): ConfigIO
  ```

- [ ] **Step 1: Write the failing integration test.** Use service `claude-account-switcher-test`. Write `{"a":"x\"y'z","n":1}`, read it back and check it is equal, then write a second value and check that update-in-place works. In `afterAll`, delete the item with `security delete-generic-password -s claude-account-switcher-test`. For `claudeJsonFile`, write into a temp directory, check that the content round-trips, check the file mode is `0o600`, and check that no `*.tmp` file is left behind.

- [ ] **Step 2: Run** `npx vitest run test/io.integration.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `src/io.ts`.**
  - **read:** `execFile('/usr/bin/security', ['find-generic-password', '-a', account, '-s', service, '-w'])`, with stdout trimmed.
  - **write:** `spawn('/usr/bin/security', ['-i'])`, then write `add-generic-password -U -a "<account>" -s "<service>" -X <utf8-hex>\n` to stdin and close it. Reject on a non-zero exit, with an error that contains no stdin content.
  - **Config file:** write to `<path>.<pid>.tmp` with mode `0o600`, then `rename` it over the target.

- [ ] **Step 4: Run** `npx vitest run test/io.integration.test.ts`. Expected: PASS, and `security find-generic-password -s claude-account-switcher-test` then reports that the item could not be found (it was cleaned up).

- [ ] **Step 5: Commit** — `git commit -am "feat: keychain and config adapters (stdin, atomic write)"`

---

### Task 4: Profile store

**Files:**
- Create: `src/profiles.ts`
- Test: `test/profiles.test.ts`

**Interfaces:**
- Consumes: `Profile`, `SavedLogin`, `UsageSnapshot`.
- Produces:
  ```ts
  export interface KV { get<T>(k: string): T | undefined; update(k: string, v: unknown): Thenable<void> }      // vscode.Memento subset
  export interface Secrets { get(k: string): Thenable<string | undefined>; store(k: string, v: string): Thenable<void>; delete(k: string): Thenable<void> }
  export class ProfileStore {
    constructor(kv: KV, secrets: Secrets)
    list(): Profile[]
    byUuid(uuid: string): Profile | undefined
    byLabel(label: string): Profile | undefined            // uses sameLabel
    upsert(p: Profile, login: SavedLogin): Promise<void>   // same accountUuid → replace, keeps list order
    getLogin(uuid: string): Promise<SavedLogin | undefined>
    saveLogin(uuid: string, login: SavedLogin): Promise<void>
    remove(uuid: string): Promise<void>                    // deletes profile and secret
    setBackup(raw: string): Promise<void>; getBackup(): Promise<string | undefined>   // key 'backup:last'
    lastUsage(uuid: string): UsageSnapshot | undefined; setLastUsage(uuid: string, u: UsageSnapshot): Promise<void>
  }
  ```

- [ ] **Step 1: Write the failing tests** with in-memory `KV`/`Secrets` fakes:
  - `upsert` twice with the same uuid but different labels leaves `list().length === 1` with the new label.
  - `getLogin` returns the stored login.
  - `remove` deletes the `login:<uuid>` secret.
  - `byLabel('company')` finds the profile labelled `Company`.
  - Nothing containing `accessToken` is ever written to `KV`: check that `JSON.stringify` of every KV value doesn't include the test token.

- [ ] **Step 2: Run** `npx vitest run test/profiles.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `src/profiles.ts`.** The profile list lives in KV key `profiles`, last usage in `usage:<uuid>`, and logins in secret `login:<uuid>` (JSON).

- [ ] **Step 4: Run** `npx vitest run test/profiles.test.ts`. Expected: all PASS.

- [ ] **Step 5: Commit** — `git commit -am "feat: profile store backed by globalState + SecretStorage"`

---

### Task 5: Switcher

**Files:**
- Create: `src/switcher.ts`
- Test: `test/switcher.test.ts`

**Interfaces:**
- Consumes: `KeychainIO`, `ConfigIO` (Task 3), `ProfileStore` (Task 4), and `parseKeychain`, `mergeLogin`, `readOauthAccount`, `replaceOauthAccount` (Task 2).
- Produces:
  ```ts
  export type SwitchResult =
    | { ok: true; from?: Profile; to: Profile }
    | { ok: false; reason: 'busy' | 'unknown-target' | 'current-not-saved' | 'config-unreadable' | 'keychain-unreadable' | 'verify-failed' | 'already-active' };
  export async function switchTo(targetUuid: string, d: { keychain: KeychainIO; config: ConfigIO; store: ProfileStore; lock: () => Promise<() => Promise<void>> }): Promise<SwitchResult>
  export function activeAccount(configText: string, store: ProfileStore): { uuid: string; email: string; profile?: Profile }
  export function fileLock(path: string, staleMs = 30_000): () => Promise<() => Promise<void>>   // O_EXCL lockfile; throws 'busy'
  ```

- [ ] **Step 1: Write the failing tests** with in-memory fakes for `KeychainIO` and `ConfigIO`, two saved profiles (`u1` Personal is active, `u2` Company):
  - `happy path`: the result is ok, the Keychain JSON's `claudeAiOauth` equals u2's saved token, `mcpOAuth` is unchanged, the config's `oauthAccount.accountUuid === 'u2'`, and the other config keys are unchanged.
  - `saves rotated token before leaving`: the Keychain holds the refreshToken `R-new` for u1 (different from the saved copy). After the switch, `store.getLogin('u1')` has `R-new`.
  - `current-not-saved`: the active account is `u9`, which has no profile. The result is `{ok:false, reason:'current-not-saved'}`, and the keychain and config fakes received 0 writes.
  - `config-unreadable`: the config returns truncated JSON. The result reason is `config-unreadable`, with 0 writes.
  - `verify-failed restores backup`: the keychain fake's `read()` after a write returns a different value. The result reason is `verify-failed`, and the last keychain write equals the original raw JSON.
  - `already-active`: switching to `u1` gives reason `already-active`, with 0 writes.
  - `busy`: when `lock` throws `'busy'`, the result reason is `busy`.
  - `no token in thrown errors`: if the keychain write rejects, the serialized result and any thrown message don't contain `'A'`'s sentinel token string.

- [ ] **Step 2: Run** `npx vitest run test/switcher.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `switchTo`** in this order:
  1. Take the lock.
  2. Read the config and the Keychain (map errors to reasons).
  3. Resolve the current account through `readOauthAccount`. If it has no profile, return `current-not-saved`.
  4. Return `already-active` if the target is already the current account.
  5. `saveLogin(current, {claudeAiOauth: kc.claudeAiOauth, oauthAccount})`.
  6. `setBackup(rawKeychain)`.
  7. Write `mergeLogin(kc, target.claudeAiOauth)`.
  8. Write `replaceOauthAccount(config, target.oauthAccount)`.
  9. Read both back and compare. If they don't match, write back the backup and the original config text, and return `verify-failed`.
  10. Release the lock in `finally`.

- [ ] **Step 4: Run** `npx vitest run test/switcher.test.ts`. Expected: all PASS.

- [ ] **Step 5: Commit** — `git commit -am "feat: switch sequence with save-back, backup and verify"`

---

### Task 6: Usage fetch and parse

**Files:**
- Create: `src/usage.ts`, `test/fixtures/usage.json`
- Test: `test/usage.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function parseUsage(body: unknown, now: number): UsageSnapshot      // throws Error('usage-shape')
  export async function fetchUsage(accessToken: string, fetchFn: typeof fetch, now: number): Promise<UsageSnapshot>   // throws Error('usage-http-<status>' | 'usage-network' | 'usage-shape')
  export function markStale(prev: UsageSnapshot | undefined): UsageSnapshot | undefined
  ```

- [ ] **Step 1: Probe the live response shape (one-off).** Run a Node one-liner that reads the token through `security find-generic-password -s "Claude Code-credentials" -w`, calls the endpoint with the two headers, and prints the JSON **with every string value replaced by its type, except `resets_at`**. Save the redacted output as `test/fixtures/usage.json`. Expected: top-level `five_hour` and `seven_day` objects, each with `utilization` and `resets_at`. If the names differ, update the field mapping in Step 3 to match, and note it in the spec's "Left to the builder" section.

- [ ] **Step 2: Write the failing tests:**
  - The fixture parses into a `fiveHour` with `name: '5h'` and a `sevenDay` with `name: 'wk'`. `utilization` is a number from 0 to 100. Other non-null objects that have `utilization` go in `extras`, named by their key.
  - A null `five_hour` leaves `fiveHour` undefined and doesn't throw.
  - `parseUsage({})` throws `usage-shape`.
  - `fetchUsage` sends `Authorization: Bearer T` and `anthropic-beta: oauth-2025-04-20`.
  - A 401 rejects with `usage-http-401`, and the message doesn't include `T`.
  - A fetch that throws rejects with `usage-network`.
  - `markStale(snap)` gives `stale === true` and keeps the values.

- [ ] **Step 3: Implement `src/usage.ts`.** If the API returns fractions (≤ 1) instead of percentages, scale them to 0–100. Decide which from the fixture.

- [ ] **Step 4: Run** `npx vitest run test/usage.test.ts`. Expected: all PASS.

- [ ] **Step 5: Commit** — `git commit -am "feat: usage endpoint client"`

---

### Task 7: Status bar text and tooltip

**Files:**
- Create: `src/format.ts`
- Test: `test/format.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type Severity = 'ok' | 'warn' | 'error'
  export function severity(u: UsageSnapshot | undefined): Severity               // max(5h, wk): ≥95 error, ≥80 warn
  export function statusText(label: string, u: UsageSnapshot | undefined): string
  export function mismatchText(active: string, expected: string): string
  export function resetIn(resetsAt: string | undefined, now: number): string     // "2h 14m", "3d 4h", "now", "" if undefined
  export function tooltipMarkdown(p: { label: string; email: string; org?: string; usage?: UsageSnapshot; now: number }): string
  ```

- [ ] **Step 1: Write the failing tests:**
  - `statusText('Personal', {5h 42.4, wk 18})` returns `'$(account) Personal · 5h 42% · wk 18%'`.
  - With no usage, it returns `'$(account) Personal'`.
  - With `stale` set, it ends with `' (stale)'`.
  - `mismatchText('Company','Personal')` returns `'$(warning) Company ≠ project (Personal)'`.
  - `severity` gives `ok` at 79, `warn` at 80, and `error` at 95. It uses the max of the two windows, so 5h at 10 and wk at 96 is `error`.
  - `resetIn` with 2h14m left returns `'2h 14m'`. With 76h left it returns `'3d 4h'`. A time in the past returns `'now'`.
  - The tooltip contains each window's name, its percentage, `resets in`, the email, and `Updated`.

- [ ] **Step 2: Run** `npx vitest run test/format.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `src/format.ts`.** Round percentages to whole numbers. Tooltip progress bars are 10 characters of `█` and `░`.

- [ ] **Step 4: Run** `npx vitest run test/format.test.ts`. Expected: all PASS.

- [ ] **Step 5: Commit** — `git commit -am "feat: status bar and tooltip formatting"`

---

### Task 8: Extension wiring, packaging, install

**Files:**
- Create: `src/extension.ts`, `README.md`

**Interfaces:**
- Consumes: everything above.
- Produces: the commands and settings declared in `package.json` (Task 1).

- [ ] **Step 1: Implement `activate(ctx)`:**
  - **Construction:** create a `ProfileStore(ctx.globalState, ctx.secrets)`, `securityKeychain()`, `claudeJsonFile()` and `fileLock(join(ctx.globalStorageUri.fsPath, 'switch.lock'))`. Create a left-aligned `StatusBarItem` with command `claudeAccounts.switch`.
  - **`refresh()`:**
    - Read the config and work out `activeAccount`. If the account has no profile, show `$(account) <email> (unsaved)` and, once per session, `showInformationMessage('Save this Claude login as an account?', 'Save')`, which runs `saveCurrent`.
    - Find the expected account from the first workspace folder through `expectedAccount` (setting `claudeAccounts.account` overrides). If it mismatches the active label, show `mismatchText` with `statusBarItem.warningBackground`.
    - Otherwise show `statusText` with the warning or error background from `severity`.
    - Set the tooltip to a `MarkdownString` from `tooltipMarkdown`.
  - **Usage:** call `fetchUsage` with the Keychain `claudeAiOauth.accessToken`, unless `expiresAt < Date.now()`, in which case use `markStale` on the last snapshot. Store the result with `setLastUsage`. On error, use `markStale`. Poll with `setInterval` every 300 000 ms and dispose it on deactivate.
  - **Mismatch on activation and on `onDidChangeWorkspaceFolders`:** apply `onMismatch`.
    - `ask`: `showWarningMessage('This project uses <Expected>, but you're on <Active>.', 'Switch', 'Not now')`.
    - `switch`: switch directly.
    - `warn`: status bar only.
  - **Commands:**
    - `switch`: a QuickPick of profiles showing label, `email · org`, and last usage as the detail. It calls `doSwitch`.
    - `saveCurrent`: an InputBox for the label, prefilled with the existing profile label or `Personal`. It saves `{claudeAiOauth, oauthAccount}` through `upsert`.
    - `addAnother`: an info message with the three-step `/logout` → `/login` → Save Current Login instructions.
    - `removeProfile`: a QuickPick, then a modal confirmation, then `remove`.
    - `refreshUsage`: runs the usage fetch now.
  - **`doSwitch(uuid)`:** set the status to `$(sync~spin) Switching…`, then call `switchTo`.
    - On `ok`, run `executeCommand('workbench.action.reloadWindow')`.
    - On `current-not-saved`, offer `Save current login first`, which runs `saveCurrent`.
    - On any other failure, show `Couldn't switch: <plain-language reason>. Nothing changed.` (or `Restored previous login.` for `verify-failed`).
  - **Logging:** an `OutputChannel` named `Claude Accounts`. Log only labels, uuids and reason codes.

- [ ] **Step 2: Build and check types.** Run `npx tsc --noEmit && npm run build && npm test`. Expected: no type errors, `dist/extension.js` exists, and all unit tests pass.

- [ ] **Step 3: Write `README.md`.** Cover first-time setup (save current, then add another), an example `folderRules` setting, what the status bar colors mean, and the safety notes (no auto-switching on limits; tokens stay in SecretStorage).

- [ ] **Step 4: Package and install.** Run `npm run package && "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" --install-extension claude-account-switcher-*.vsix`. Expected: `Extension 'claude-account-switcher-…vsix' was successfully installed.`

- [ ] **Step 5: Commit** — `git commit -am "feat: wire extension, package as vsix"`

---

### Task 9: End-to-end check in real VS Code (with the user)

The user's real accounts are needed here, and only the user can do the `/login` step.

- [ ] **Step 1:** Reload VS Code. Expected: the status bar shows `$(account) …` with no label yet. The "Save current login" offer appears, and saving it as `Company` shows `Company · 5h n% · wk n%`.
- [ ] **Step 2:** The user runs `/logout`, then `/login` with the personal account. They save it as `Personal`. Expected: two profiles in the Switch picker.
- [ ] **Step 3:** Switch to Company. Expected: the window reloads, the status bar shows Company, `/status` in Claude shows the company email, and `security find-generic-password -s "Claude Code-credentials" -w | python3 -c "import json,sys;print(sorted(json.load(sys.stdin)))"` still lists `mcpOAuth`.
- [ ] **Step 4:** Switch back to Personal, then to Company again. Expected: no login prompts at any point.
- [ ] **Step 5:** Add the rule `{"path": "~/Documents/Claude/**", "account": "Personal"}` while on Company, and open a folder under it. Expected: the mismatch notification and the warning-colored status bar. Clicking Switch fixes it.
