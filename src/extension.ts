import * as vscode from 'vscode';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loginState, parseKeychain, readOauthAccount, savedLoginUsable } from './claudeState';
import { mismatchText, severity, statusText, tooltipMarkdown } from './format';
import { claudeJsonFile, securityKeychain } from './io';
import { ProfileStore } from './profiles';
import { expectedAccount } from './rules';
import { autoSwitchAllowed, evaluateMismatch } from './mismatch';
import { fileLock, restoreBackup, switchTo, type SwitchFailure } from './switcher';
import type { FolderRule, OauthAccount, Profile, UsageSnapshot } from './types';
import { fetchUsage, markStale, tokenOwner } from './usage';

const POLL_MS = 300_000;

type Current =
  | { kind: 'account'; acct: OauthAccount; profile?: Profile }
  | { kind: 'logged-out' }
  | { kind: 'unreadable' };

const FAILURE_TEXT: Record<Exclude<SwitchFailure, 'current-not-saved' | 'already-active'>, string> = {
  busy: 'Another switch is already in progress.',
  'unknown-target': "That account's saved login is missing. Log in to it and run “Save Current Login” again.",
  'config-unreadable': "Couldn't switch: couldn't read Claude's config (~/.claude.json). Nothing changed.",
  'keychain-unreadable': "Couldn't switch: couldn't read Claude's login from the Keychain. Nothing changed.",
  'verify-failed': "Couldn't switch: the new login didn't stick. Restored your previous login.",
  'restore-failed':
    "Couldn't switch, and putting your previous login back couldn't be confirmed. Run “Claude Accounts: Restore Last Backup”, or /login in Claude.",
  'target-signed-out':
    "That account's saved login was signed out (usually by /logout, which cancels it on Anthropic's side). Switch to it by running /login with that account, then “Save Current Login”.",
  'login-mismatch':
    "Didn't switch: the login in the Keychain belongs to a different account than Claude's config says. Run /login in Claude for the account you want, then Save Current Login.",
};
const LAST_AUTO_SWITCH = 'lastAutoSwitchAt';

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  const store = new ProfileStore(ctx.globalState, ctx.secrets);
  const keychain = securityKeychain();
  const config = claudeJsonFile();
  await fs.mkdir(ctx.globalStorageUri.fsPath, { recursive: true });
  const lock = fileLock(join(ctx.globalStorageUri.fsPath, 'switch.lock'));
  const owner = (t: string) => tokenOwner(t, fetch);
  const deps = { keychain, config, store, lock, tokenOwner: owner };
  const log = vscode.window.createOutputChannel('Claude Accounts');
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  item.name = 'Claude Account';
  item.command = 'claudeAccounts.switch';
  ctx.subscriptions.push(log, item);

  let current: Current = { kind: 'unreadable' };
  let usage: UsageSnapshot | undefined;
  let switching = false;
  let offeredSave = false;
  let loginMismatch = false;
  let signedOut = false;
  const promptedMismatch = new Set<string>();

  // ---------- state ----------

  async function readCurrent(): Promise<Current> {
    let text: string;
    try {
      text = await config.read();
    } catch {
      return { kind: 'unreadable' };
    }
    try {
      const acct = readOauthAccount(text);
      return { kind: 'account', acct, profile: store.byUuid(acct.accountUuid) };
    } catch {
      try {
        JSON.parse(text);
        return { kind: 'logged-out' };
      } catch {
        return { kind: 'unreadable' };
      }
    }
  }

  function expected(): string | undefined {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder || folder.uri.scheme !== 'file') return undefined;
    const cfg = vscode.workspace.getConfiguration('claudeAccounts', folder.uri);
    return expectedAccount(
      folder.uri.fsPath,
      cfg.get<FolderRule[]>('folderRules', []),
      cfg.get<string>('account'),
      cfg.get<string>('defaultAccount'),
      homedir(),
    );
  }

  function render(): void {
    item.backgroundColor = undefined;
    if (switching) {
      item.text = '$(sync~spin) Switching…';
      item.tooltip = 'Switching Claude account…';
    } else if (current.kind === 'unreadable') {
      item.text = '$(account) Claude: ?';
      item.tooltip = "Couldn't read Claude's config (~/.claude.json).";
    } else if (loginMismatch) {
      item.text = "$(error) Claude login doesn't match account";
      item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
      item.tooltip = "The Keychain login belongs to a different account than Claude's config. Run /login in Claude, then Save Current Login.";
    } else if (current.kind === 'account' && signedOut) {
      const name = current.profile?.label ?? current.acct.emailAddress;
      item.text = `$(warning) ${name}: signed out — run /login`;
      item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
      item.tooltip = `Claude cleared the login for ${current.acct.emailAddress} (Anthropic rejected it). In the Claude panel run /login with that account, then “Claude Accounts: Save Current Login”.`;
    } else if (current.kind === 'logged-out') {
      item.text = '$(account) Claude: logged out';
      item.tooltip = 'Claude Code is not logged in. Click to switch to a saved account.';
    } else {
      const { acct, profile } = current;
      const label = profile?.label ?? `${acct.emailAddress} (unsaved)`;
      const exp = expected();
      const mm = evaluateMismatch(exp, acct.accountUuid, store);
      const md = new vscode.MarkdownString(
        tooltipMarkdown({ label, email: acct.emailAddress, org: acct.organizationName, usage, now: Date.now() }),
      );
      if (mm.kind === 'switch') {
        item.text = mismatchText(profile?.label ?? acct.emailAddress, mm.target.label);
        item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
        md.appendMarkdown(`\n\n**This project expects ${exp}.**`);
      } else {
        item.text = statusText(label, usage);
        const sev = severity(usage);
        if (sev !== 'ok') {
          item.backgroundColor = new vscode.ThemeColor(
            sev === 'error' ? 'statusBarItem.errorBackground' : 'statusBarItem.warningBackground',
          );
        }
      }
      item.tooltip = md;
    }
    item.show();
  }

  async function refreshUsage(): Promise<void> {
    if (current.kind !== 'account') return;
    const uuid = current.acct.accountUuid;
    const last = usage ?? store.lastUsage(uuid);
    try {
      const kc = parseKeychain(await keychain.read());
      const tok = kc.claudeAiOauth;
      if (!tok?.accessToken || (typeof tok.expiresAt === 'number' && tok.expiresAt < Date.now())) {
        // Never refresh tokens ourselves: that would rotate them behind Claude's back.
        usage = markStale(last);
      } else {
        usage = await fetchUsage(tok.accessToken, fetch, Date.now());
        if (current.kind === 'account' && current.acct.accountUuid === uuid) await store.setLastUsage(uuid, usage);
      }
    } catch (e) {
      log.appendLine(`usage: ${(e as Error).message}`);
      usage = markStale(last);
    }
    render();
  }

  async function checkLoginOwner(): Promise<void> {
    if (current.kind !== 'account') return;
    const uuid = current.acct.accountUuid;
    try {
      const tok = parseKeychain(await keychain.read()).claudeAiOauth;
      if (!tok?.accessToken || (typeof tok.expiresAt === 'number' && tok.expiresAt < Date.now())) return;
      const o = await owner(tok.accessToken);
      const was = loginMismatch;
      loginMismatch = !!o && current.kind === 'account' && current.acct.accountUuid === uuid && o !== uuid;
      if (loginMismatch !== was) log.appendLine(`login owner check: ${loginMismatch ? 'MISMATCH' : 'ok'}`);
      render();
    } catch {
      /* can't tell: leave as is */
    }
  }

  async function refresh(opts: { usage?: boolean; mismatch?: 'full' | 'ask-only' } = {}): Promise<void> {
    const prevUuid = current.kind === 'account' ? current.acct.accountUuid : undefined;
    current = await readCurrent();
    try {
      signedOut = loginState(parseKeychain(await keychain.read())) === 'signed-out';
    } catch {
      signedOut = false;
    }
    const uuid = current.kind === 'account' ? current.acct.accountUuid : undefined;
    const changed = uuid !== prevUuid;
    if (changed) {
      usage = uuid ? store.lastUsage(uuid) : undefined;
      loginMismatch = false;
    }
    render();
    if (current.kind === 'account' && !current.profile && !offeredSave) {
      offeredSave = true;
      // Not awaited: a notification can sit unanswered indefinitely.
      void vscode.window
        .showInformationMessage(`Save this Claude login (${current.acct.emailAddress}) as an account?`, 'Save')
        .then((pick) => (pick === 'Save' ? saveCurrent() : undefined));
    }
    // Mismatch first: it must not wait on the network.
    if (opts.mismatch) void checkMismatch(opts.mismatch);
    if (opts.usage || changed) {
      await refreshUsage();
      await checkLoginOwner();
    }
  }

  // ---------- mismatch ----------

  async function checkMismatch(mode: 'full' | 'ask-only' = 'full'): Promise<void> {
    if (switching || current.kind === 'unreadable' || loginMismatch) return;
    const currentUuid = current.kind === 'account' ? current.acct.accountUuid : undefined;
    const currentLabel = current.kind === 'account' ? current.profile?.label ?? current.acct.emailAddress : 'logged out';
    const mm = evaluateMismatch(expected(), currentUuid, store);
    if (mm.kind === 'ok') return;
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
    const key = `${folder}|${(mm.kind === 'switch' ? mm.target.label : mm.expected).toLowerCase()}|${currentUuid ?? ''}`;
    if (promptedMismatch.has(key)) return;
    promptedMismatch.add(key);
    if (mm.kind === 'missing-profile') {
      vscode.window.showWarningMessage(`This project expects a Claude account named “${mm.expected}”, but no saved account has that name.`);
      return;
    }
    const setting = vscode.workspace.getConfiguration('claudeAccounts').get<string>('onMismatch', 'ask');
    if (setting === 'warn') return;
    const now = Date.now();
    if (setting === 'switch' && mode === 'full' && autoSwitchAllowed(ctx.globalState.get<number>(LAST_AUTO_SWITCH), now)) {
      await ctx.globalState.update(LAST_AUTO_SWITCH, now);
      await doSwitch(mm.target, { skipMismatch: true });
      return;
    }
    const pick = await vscode.window.showWarningMessage(
      `This project uses ${mm.target.label}, but you're on ${currentLabel}.`,
      'Switch',
      'Not now',
    );
    if (pick === 'Switch') await doSwitch(mm.target, { skipMismatch: true });
  }

  // ---------- actions ----------

  async function saveCurrent(opts: { skipMismatch?: boolean } = {}): Promise<boolean> {
    const cur = await readCurrent();
    let token;
    try {
      token = parseKeychain(await keychain.read()).claudeAiOauth;
    } catch {
      token = undefined;
    }
    if (cur.kind !== 'account' || !savedLoginUsable(token)) {
      vscode.window.showErrorMessage('Claude Code is not logged in (or its login was signed out). Run /login in Claude first, then save.');
      return false;
    }
    const existing = cur.profile?.label;
    const suggestion = existing ?? (store.byLabel('Personal') ? 'Company' : 'Personal');
    const label = await vscode.window.showInputBox({
      title: 'Save Claude login',
      prompt: `Name for ${cur.acct.emailAddress}${cur.acct.organizationName ? ` (${cur.acct.organizationName})` : ''}`,
      value: suggestion,
      validateInput: (v) => {
        if (!v.trim()) return 'Enter a name, e.g. Personal or Company.';
        const clash = store.byLabel(v);
        return clash && clash.accountUuid !== cur.acct.accountUuid ? `“${clash.label}” is already used by ${clash.email}.` : undefined;
      },
    });
    if (!label) return false;
    await store.upsert(
      { label: label.trim(), accountUuid: cur.acct.accountUuid, email: cur.acct.emailAddress, orgName: cur.acct.organizationName },
      { claudeAiOauth: token!, oauthAccount: cur.acct },
    );
    log.appendLine(`saved ${label.trim()} (${cur.acct.accountUuid})`);
    vscode.window.showInformationMessage(`Saved ${label.trim()}.`);
    await refresh({ usage: true, mismatch: opts.skipMismatch ? undefined : 'full' });
    return true;
  }

  async function doSwitch(target: Profile, opts: { skipMismatch?: boolean } = {}): Promise<void> {
    if (switching) return;
    switching = true;
    render();
    let r: Awaited<ReturnType<typeof switchTo>>;
    try {
      r = await switchTo(target.accountUuid, deps);
    } catch (e) {
      log.appendLine(`switch to ${target.label} threw: ${(e as Error)?.message ?? 'unknown'}`);
      r = { ok: false, reason: 'verify-failed' };
    } finally {
      switching = false;
    }
    if (r.ok) {
      log.appendLine(`switched ${r.from?.label ?? '(none)'} → ${r.to.label}`);
      switching = true; // keep the spinner until the reload happens
      item.text = `$(sync~spin) Switching to ${r.to.label}…`;
      item.show();
      // Restart now: the running Claude process still holds the old tokens and could write them back.
      await vscode.commands.executeCommand('workbench.action.reloadWindow');
      return;
    }
    log.appendLine(`switch to ${target.label} failed: ${r.reason}`);
    await refresh();
    if (r.reason === 'already-active') {
      vscode.window.showInformationMessage(`Already on ${target.label}.`);
    } else if (r.reason === 'current-not-saved') {
      const pick = await vscode.window.showWarningMessage(
        "The account you're on now isn't saved yet, so switching away would lose its login.",
        'Save current login first',
      );
      if (pick && (await saveCurrent({ skipMismatch: true }))) await doSwitch(target, opts);
    } else {
      vscode.window.showErrorMessage(FAILURE_TEXT[r.reason]);
    }
  }

  async function restoreLast(): Promise<void> {
    const ok = await vscode.window.showWarningMessage(
      'Put back the Claude login from just before the last switch?',
      { modal: true, detail: 'Use this if a switch left Claude logged out or on the wrong account. The window reloads afterwards.' },
      'Restore',
    );
    if (ok !== 'Restore') return;
    const r = await restoreBackup(deps);
    if (r.ok) {
      log.appendLine('restored last backup');
      await vscode.commands.executeCommand('workbench.action.reloadWindow');
      return;
    }
    log.appendLine(`restore failed: ${r.reason}`);
    vscode.window.showErrorMessage(
      r.reason === 'no-backup' ? 'There is no backup yet (one is taken at each switch).' : `Couldn't restore (${r.reason}). Run /login in Claude.`,
    );
  }

  async function pickSwitch(): Promise<void> {
    await refresh();
    const activeUuid = current.kind === 'account' ? current.acct.accountUuid : undefined;
    type Item = vscode.QuickPickItem & { profile?: Profile; action?: 'save' | 'add' };
    const items: Item[] = store.list().map((p) => {
      const u = p.accountUuid === activeUuid ? usage : store.lastUsage(p.accountUuid);
      return {
        label: `${p.accountUuid === activeUuid ? '$(check)' : '$(account)'} ${p.label}`,
        description: [p.email, p.orgName].filter(Boolean).join(' · '),
        detail: u ? statusText(p.label, u).replace(/^\$\(account\) [^·]*· ?/, '') || undefined : undefined,
        profile: p,
      };
    });
    items.push(
      { label: '', kind: vscode.QuickPickItemKind.Separator },
      { label: '$(save) Save current login…', action: 'save' },
      { label: '$(add) Add another account…', action: 'add' },
    );
    const pick = await vscode.window.showQuickPick(items, { title: 'Switch Claude account', placeHolder: 'Pick an account' });
    if (!pick) return;
    if (pick.action === 'save') return void (await saveCurrent());
    if (pick.action === 'add') return addAnother();
    if (pick.profile) await doSwitch(pick.profile);
  }

  async function addAnother(): Promise<void> {
    await vscode.window.showInformationMessage(
      'To add another Claude account:',
      {
        modal: true,
        detail:
          '1. Make sure the account you are on now is saved (Claude Accounts: Save Current Login).\n' +
          '2. In the Claude panel, run /login (NOT /logout) and sign in with the other account.\n' +
          '3. Run “Claude Accounts: Save Current Login…” and give it a name.\n\n' +
          "Don't use /logout on an account you want to keep: it cancels that login on Anthropic's side, so the saved copy stops working.",
      },
    );
  }

  async function removeProfile(): Promise<void> {
    const pick = await vscode.window.showQuickPick(
      store.list().map((p) => ({ label: p.label, description: p.email, profile: p })),
      { title: 'Remove saved Claude account' },
    );
    if (!pick) return;
    const ok = await vscode.window.showWarningMessage(
      `Remove the saved login for ${pick.profile.label}?`,
      { modal: true, detail: "You'd need to log in to it again to re-add it. Claude's current login is not changed." },
      'Remove',
    );
    if (ok !== 'Remove') return;
    await store.remove(pick.profile.accountUuid);
    log.appendLine(`removed ${pick.profile.label} (${pick.profile.accountUuid})`);
    await refresh();
  }

  // ---------- wiring ----------

  ctx.subscriptions.push(
    vscode.commands.registerCommand('claudeAccounts.switch', pickSwitch),
    vscode.commands.registerCommand('claudeAccounts.saveCurrent', () => saveCurrent()),
    vscode.commands.registerCommand('claudeAccounts.restoreBackup', restoreLast),
    vscode.commands.registerCommand('claudeAccounts.addAnother', addAnother),
    vscode.commands.registerCommand('claudeAccounts.removeProfile', removeProfile),
    vscode.commands.registerCommand('claudeAccounts.refreshUsage', () => refresh({ usage: true })),
    vscode.workspace.onDidChangeWorkspaceFolders(async () => {
      render();
      await checkMismatch('full');
    }),
    vscode.workspace.onDidChangeConfiguration(async (e) => {
      if (!e.affectsConfiguration('claudeAccounts')) return;
      promptedMismatch.clear();
      render();
      await checkMismatch('full');
    }),
    vscode.window.onDidChangeWindowState(async (s) => {
      // Another window may have switched accounts: ask (never auto-switch) if this project now mismatches.
      if (s.focused && !switching) await refresh({ mismatch: 'ask-only' });
    }),
  );
  const timer = setInterval(() => void refresh({ usage: true }), POLL_MS);
  ctx.subscriptions.push({ dispose: () => clearInterval(timer) });

  // Don't block activation on network or on mismatch prompts.
  void refresh({ usage: true, mismatch: 'full' });
}

export function deactivate(): void {}
