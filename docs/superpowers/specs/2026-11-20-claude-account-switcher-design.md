# Claude Account Switcher for VS Code — Design

Date: 2026-11-20 · Status: draft, awaiting approval

## Intent

The user has two Claude accounts: a **personal** one and a **company** one (Team plan).
They must never spend company usage on personal projects. Today, switching in VS Code means logging
out and back in, which is tedious, so it gets skipped. They also want to **see their usage limits**
in VS Code without having to run `/usage`.

## Goals

1. Switch the account the Claude Code VS Code extension uses with one click, with no logout or login.
2. Folder rules: each project is tied to an account. Opening a project on the wrong account is caught,
   and the extension asks to switch.
3. The status bar always shows which account is active and how much of its plan limits is used
   (5-hour and weekly), with reset times on hover.
4. Self-contained: no third-party tool touches either account's login. Everything is code in this folder.

## Non-goals (v1)

- Windows and Linux. The user is on macOS (Apple Silicon), so Keychain only.
- Two accounts running at the same time. The user works one window at a time.
- Counting tokens from local session logs. v1 shows plan-limit percentages only.
- API-key accounts and long-lived setup tokens.
- Publishing to the VS Code Marketplace. The extension is installed from a local `.vsix` file.

## Anti-goals (a failure even if it technically works)

- **Ever moving work onto the company account without the user knowing.** No switching based on
  usage limits, ever. claude-swap's `auto` mode does this, and it is the opposite of what the user wants.
- **A switch that logs an account out**, forcing a browser sign-in again.
- **Leaking tokens**: in logs, in process arguments visible to `ps`, in plaintext files, or in error messages.
- Breaking other logins: the MCP-server sign-ins stored next to the Claude login.

## How Claude Code stores the login today (verified on this machine)

- **Keychain** generic password: service `Claude Code-credentials`, account = macOS username.
  The value is JSON:
  - `claudeAiOauth`: `accessToken`, `refreshToken`, `expiresAt`, `refreshTokenExpiresAt`, `scopes`,
    `subscriptionType`, `subscriptionTypeSource`, `rateLimitTier`. **This is the account login.**
  - `mcpOAuth`: logins for MCP servers (Slack, Figma, …). **These are not tied to the account and must
    survive a switch.**
- **`~/.claude.json`** (about 100 keys) holds `oauthAccount`: `accountUuid`, `emailAddress`,
  `organizationUuid`, `organizationName`, `displayName`, `seatTier`, `billingType`, … The rest of the
  file is account-independent state and must be preserved byte-for-byte apart from `oauthAccount`.
  (`~/.claude/.claude.json` also exists, but it holds no account data. Leave it alone.)
- The VS Code extension (`anthropic.claude-code`) runs a bundled `claude` binary that reads the same
  Keychain entry and the same `~/.claude.json`. That binary contains the strings `api/oauth/usage` and
  `five_hour`, so the usage endpoint is real.
- The binary reads the Keychain when it starts, and claude-swap reports a cache of about 30 seconds.
  **A running Claude process keeps using the old login until it is restarted.**

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | A separate `CLAUDE_CONFIG_DIR` per account, set per workspace through `claudeCode.environmentVariables` | Lets both accounts run at the same time, but splits skills, plugins, settings and history into two folders. Not needed for one-window-at-a-time use. |
| B | Manual toggle that swaps the Keychain login and `oauthAccount` | Simple and keeps one shared setup, but relies on the user remembering to switch. |
| **C** | **B plus folder rules that catch a mismatch when a project opens** | **Chosen (Claude's recommendation).** Keeps one shared setup and directly prevents the anti-goal. |
| D | A VS Code extension built on top of claude-swap's CLI | Less code to write, but a third-party tool would hold the company login. **The user chose self-contained instead.** |

Borrowed from claude-swap: swap only the account-specific part of the login, and save the active
account's (possibly refreshed) tokens back before loading the other one.

## Design

### Shape

A TypeScript VS Code extension in this folder, built into a `.vsix` file and installed locally.
It has no runtime npm dependencies: it uses Node built-ins and the macOS `/usr/bin/security` tool.

### Accounts and saved logins

- An account is a **profile**: `{ id, label, accountUuid, email, orgName }`, where label is, for
  example, "Personal" or "Company".
  The profile list is stored in the extension's `globalState`. It contains nothing secret.
- Each profile's saved login is stored in **VS Code SecretStorage** (which is encrypted by the OS
  keychain), under the key `login:<accountUuid>`. The saved login holds:
  - `claudeAiOauth`: the token object, exactly as found in the Keychain.
  - `oauthAccount`: the `oauthAccount` block, exactly as found in `~/.claude.json`.
- The **active account** is always read fresh from `~/.claude.json`, using `oauthAccount.accountUuid`.
  It is never cached. If the account is unknown, the extension offers to save it as a profile.

### Commands

- **Claude Accounts: Save Current Login…** Asks for a label, then snapshots the current login into a
  new profile, or updates the existing profile with the same `accountUuid`.
- **Claude Accounts: Switch…** A quick-pick of the profiles, showing each one's email, org and last
  known usage. This is also what clicking the status bar does.
- **Claude Accounts: Add Another Account** Shows a guided message: "Run Claude's /login with the
  other account (not /logout), then run Save Current Login." It does not script the login itself.
  *Revised after real-account testing (v0.1.1): `/logout` cancels the login on Anthropic's side, so a
  previously saved copy dies, and Claude then blanks the tokens after an `invalid_grant`. The
  extension now detects a blanked login, shows it as signed out, and refuses to switch to or save one.*
- **Claude Accounts: Remove Profile**
- **Claude Accounts: Refresh Usage**

### Switch sequence (the hardest part)

1. Read the current Keychain JSON and `~/.claude.json`. If the current `accountUuid` matches a saved
   profile, **write the current `claudeAiOauth` and `oauthAccount` back to that profile's saved login
   first**. Tokens rotate as they are used, so the saved copy may be stale. This is what keeps an
   account from being logged out by a switch.
2. Build the new Keychain JSON: the current JSON with **only `claudeAiOauth` replaced** by the target's
   saved one. `mcpOAuth` and any other keys stay exactly as they are.
3. Write the Keychain entry with `security -i`, passing the command on **stdin** so the token never
   shows up in process arguments. Before writing, take a full backup of the previous Keychain JSON
   into SecretStorage (`backup:last`).
4. Rewrite `~/.claude.json` with only `oauthAccount` replaced: write to a temp file in the same
   folder, then rename it into place. Keep file mode `0600`.
5. Read both back to verify. If verification fails, restore from `backup:last` and report the error
   without including any token text.
6. **Reload the window right away** (`workbench.action.reloadWindow`), with no extra prompt. The
   Claude process that is still running holds the old account's tokens in memory. If it refreshes
   them after step 3, it writes the old account's new tokens over the switch, and the saved copy from
   step 1 becomes invalid. Reloading immediately keeps that window down to about a second. The
   setting `claudeCode.continueAfterReload` keeps the conversation going. After the reload, the
   status bar confirms which account is active.

Switching is refused while another switch is already running (a simple in-process lock plus a lock
file in globalStorage, in case two windows are open by accident).

### Folder rules

- A setting, `claudeAccounts.folderRules`: `[{ "path": "~/Work/**", "account": "Company" }]`, plus
  `claudeAccounts.defaultAccount` (for example "Personal"). Rules are checked in order and the first
  match wins.
- A per-project override: `claudeAccounts.account` in that project's `.vscode/settings.json`. It takes
  precedence over the rules.
- When a window opens, and when the workspace folders change: work out which account the project
  expects. If it differs from the active account, apply `claudeAccounts.onMismatch`:
  - `"ask"` (default): a notification, "This project uses Company, but you're on Personal.
    [Switch] [Not now]".
  - `"switch"`: switch automatically.
  - `"warn"`: only flag it in the status bar.
- The status bar shows a mismatch in warning colors until it is resolved.
- **Never** switch for any reason other than a folder rule or a user click.

### Usage display

- `GET https://api.anthropic.com/api/oauth/usage`, sent with `Authorization: Bearer <active accessToken>`
  and `anthropic-beta: oauth-2025-04-20`. The extension reads `five_hour` and `seven_day`, each with a
  `utilization` and a `resets_at`, plus any per-model weekly buckets that are present. **The exact
  response shape and headers must be checked against the live endpoint before the parser is written.**
- It polls only the **active** account, every 5 minutes, and also right after a switch or a manual
  refresh. If the access token has expired (`expiresAt` is in the past), it does not refresh the
  token itself, which would rotate it behind Claude's back. It shows the last known numbers, marked
  as stale.
- Status bar (left side): `$(account) Personal · 5h 42% · wk 18%`.
  - It turns yellow at 80% or more and red at 95% or more, based on whichever window is higher.
  - It shows `$(warning) Company ≠ project (Personal)` when there is a mismatch.
  - It shows `$(sync~spin) Switching…` during a switch.
- Hovering shows a Markdown tooltip with both windows, a progress bar for each, the reset time
  ("resets in 2h 14m"), the account's email and org, and when the numbers were last updated.
- Saved profiles keep their last known usage, so the Switch quick-pick can show it as stale but useful.

### Safety rules for the code

- Never log a token, never put one in an error message, and never write one to a plain file.
  Log output may show only `accountUuid`, email and label.
- All Keychain writes go through stdin, never through command-line arguments.
- Every write is backed up and verified first, and restored if verification fails.

## Decided by the user

- Personal and company accounts are switched in VS Code, one window at a time.
- Self-contained: no third-party switching tool.

## Claude's calls (correct any of these)

- Approach C (a toggle plus folder rules), with mismatches defaulting to **ask** rather than auto-switch.
- Saved logins go in VS Code SecretStorage, not in custom Keychain entries.
- Reloading the window is how Claude gets restarted after a switch.
- The usage panel lives in the status bar plus a hover tooltip. No sidebar panel in v1.
- Warning thresholds are 80% and 95%. Polling is every 5 minutes.

## Left to the builder

- Check the exact JSON shape of the usage endpoint against the live API, using the active token.
- Find out whether the `claude` binary takes a lock file while refreshing tokens. If it does, hold it
  during steps 1–5; otherwise rely on the save-back step.
- How to package it: `tsc` or `esbuild`, and `@vscode/vsce` to build the `.vsix`. Install it with
  `"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" --install-extension`,
  because `code` is not on the user's PATH.
- Tests: unit tests for rule matching, building the merged Keychain JSON, rewriting `~/.claude.json`
  while preserving everything else, and parsing usage. Write Keychain and file code against an
  injectable interface so tests never touch the real Keychain.
