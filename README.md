# Claude Account Switcher (VS Code, macOS)

Switch the Claude Code extension between your saved Claude accounts with one click, get warned when a project is open on the wrong account, and see your plan usage in the status bar.

```
$(account) Personal · 5h 42% · wk 18%        ← click to switch
```

Hovering shows progress bars, reset times ("resets in 2h 14m"), and the account's email and org.
The item turns **yellow at 80%** and **red at 95%** of whichever window (5-hour or weekly) is higher.

> **Unofficial.** This is a community tool, not made or supported by Anthropic. It reads and writes Claude Code's own login (macOS Keychain + `~/.claude.json`) and uses the same usage/profile endpoints Claude Code uses, which aren't public APIs and may change. Read [How it works](#how-it-works-and-what-it-touches) before installing.

## Requirements

- macOS (it uses the macOS Keychain; Windows and Linux aren't supported)
- VS Code 1.90 or newer, with the [Claude Code extension](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code)
- Claude accounts that sign in with `/login` (Pro, Max, Team or Enterprise). API-key setups aren't supported.

## Install

1. Download `claude-account-switcher-<version>.vsix` from the [latest release](https://github.com/gracinting/claude-account-switcher/releases/latest).
2. In VS Code, open the Extensions view, click the `…` menu at the top, choose **Install from VSIX…**, and pick the file.
   Or from a terminal: `code --install-extension claude-account-switcher-<version>.vsix`

To build it yourself instead: `npm install && npm run package` produces the `.vsix` file.

## First-time setup

1. Reload VS Code. It offers to **save the login you're on now**. Name it, e.g. `Company`.
2. In the Claude panel run `/login` and sign in with your other account. **Don't run `/logout` first** (see below).
3. Run **Claude Accounts: Save Current Login…** and name it, e.g. `Personal`.

From then on, click the status bar item to switch. The window reloads, and your conversation continues.

> **Never use `/logout` on an account you want to keep.** It cancels that login on Anthropic's side, so the copy this extension saved stops working. Switch with the status bar instead. If it happens anyway, the status bar shows `⚠ Personal: signed out — run /login`: run `/login` with that account, then **Save Current Login** again.

## Tie projects to accounts

In your user `settings.json`:

```jsonc
"claudeAccounts.folderRules": [
  { "path": "~/Work/**", "account": "Company" }
],
"claudeAccounts.defaultAccount": "Personal",
"claudeAccounts.onMismatch": "ask"   // or "switch" (automatic) or "warn" (status bar only)
```

- Rules are checked in order and the first match wins. `~` is your home folder, `**` matches any depth, and `*` matches a single folder name.
- To override the rules for one project, put this in its `.vscode/settings.json`: `"claudeAccounts.account": "Company"`.
- When a project is open on the wrong account, the status bar shows `⚠ Company ≠ project (Personal)`.

## Commands

| Command | What it does |
|---|---|
| Claude Accounts: Switch… | Pick an account (shows each account's last known usage) |
| Claude Accounts: Save Current Login… | Save or rename the account you're logged in to now |
| Claude Accounts: Add Another Account | Step-by-step instructions |
| Claude Accounts: Remove Profile | Forget a saved login |
| Claude Accounts: Restore Last Backup | Put back the login from just before the last switch |
| Claude Accounts: Refresh Usage | Reload usage now (it also refreshes every 5 minutes) |

## How it works and what it touches

- **Claude Code's login** is a Keychain item (`Claude Code-credentials`) plus the `oauthAccount` block in `~/.claude.json`. A switch replaces **only** the Claude account login and that block. Your MCP and connector sign-ins and every other setting stay as they are.
- **Before it leaves an account**, it saves that account's current tokens, because they change as you use them. That's why switching never forces you to log in again.
- **Before saving an account's tokens**, it asks Anthropic which account the token in the Keychain belongs to (`/api/oauth/profile`). If that doesn't match Claude's config, it refuses to switch instead of filing one account's login under the other's name.
- **Each switch** takes a backup first and reads the result back. If anything doesn't match, it restores the previous login and confirms the restore. If even that can't be confirmed, it tells you so; it never claims success it hasn't checked.
- **Automatic switching** (`onMismatch: "switch"`) happens at most once every 5 minutes. After that it asks, so it can never get stuck in a reload loop.
- **Saved logins** live in VS Code's encrypted SecretStorage. Tokens are never logged or written to plain files.
- **Keychain writes** go through `security -i` on stdin when the value fits its ~4 KB line limit. Real logins are larger (about 3.4 KB of JSON, which doubles when hex-encoded), so those are passed as an argument to `/usr/bin/security`, exactly as Claude Code itself does. On macOS, only your own user's processes can see another process's arguments, and those processes can already read this Keychain item.
- **It never switches on its own because of usage limits.** Running low on Personal will never move you onto Company.
- **It never refreshes tokens itself.** If the active token has expired, usage shows as `(stale)` until Claude refreshes it.
- **Usage** comes from `GET https://api.anthropic.com/api/oauth/usage`, sent with the active account's token. That's the same endpoint Claude Code's `/usage` uses.

## Development

```bash
npm test          # unit tests, plus one Keychain test that uses a throwaway item
npm run typecheck
npm run package   # builds dist/ and the .vsix
```

## License

MIT. See [LICENSE](LICENSE).
