import { execFile, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, basename } from 'node:path';

const SECURITY = '/usr/bin/security';
/** Conservative: `security -i` reads lines into a ~4 KB buffer. */
const STDIN_LINE_LIMIT = 3800;

export interface KeychainIO {
  read(): Promise<string>;
  write(value: string): Promise<void>;
}

export interface ConfigIO {
  read(): Promise<string>;
  write(text: string): Promise<void>;
}

function quote(s: string): string {
  return '"' + s.replace(/(["\\])/g, '\\$1') + '"';
}

/**
 * The macOS Keychain generic-password item Claude Code uses.
 * Writes go through `security -i` on stdin with a hex-encoded value when it fits; larger values
 * (most real logins, ~3.4 KB JSON) fall back to arguments, exactly as Claude Code does. Errors carry only a code.
 */
export function securityKeychain(service = 'Claude Code-credentials', account = userInfo().username): KeychainIO {
  return {
    read: () =>
      new Promise((resolve, reject) => {
        execFile(SECURITY, ['find-generic-password', '-a', account, '-s', service, '-w'], { maxBuffer: 4 << 20 }, (err, stdout) => {
          if (err) return reject(new Error('keychain-unreadable'));
          const out = stdout.replace(/\n$/, '');
          // `security -w` prints non-ASCII values as bare hex. JSON never starts with a hex digit
          // ('{'), so an all-hex result is unambiguous here.
          resolve(/^(?:[0-9a-f]{2})+$/.test(out) ? Buffer.from(out, 'hex').toString('utf8') : out);
        });
      }),
    write: (value: string) =>
      new Promise((resolve, reject) => {
        const hex = Buffer.from(value, 'utf8').toString('hex');
        const line = `add-generic-password -U -a ${quote(account)} -s ${quote(service)} -X ${hex}\n`;
        // `security -i` silently truncates input lines around 4 KB and then runs the truncated command.
        // Above that, do what Claude Code itself does: pass the value as an argument.
        const viaStdin = line.length <= STDIN_LINE_LIMIT;
        const child = viaStdin
          ? spawn(SECURITY, ['-i'], { stdio: ['pipe', 'ignore', 'pipe'] })
          : spawn(SECURITY, ['add-generic-password', '-U', '-a', account, '-s', service, '-X', hex], { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        child.stderr!.on('data', (d) => (stderr += d));
        child.on('error', () => reject(new Error('keychain-write-failed')));
        child.on('close', (code) => {
          // `security -i` can exit 0 even when a command fails, so stderr output also counts as failure.
          if (code !== 0 || stderr.trim()) return reject(new Error('keychain-write-failed'));
          resolve();
        });
        if (viaStdin) {
          child.stdin!.on('error', () => reject(new Error('keychain-write-failed')));
          child.stdin!.end(line);
        }
      }),
  };
}

/** ~/.claude.json, written atomically (temp file + rename) with mode 0600. */
export function claudeJsonFile(path = join(homedir(), '.claude.json')): ConfigIO {
  return {
    read: () => fs.readFile(path, 'utf8'),
    write: async (text: string) => {
      const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
      try {
        await fs.writeFile(tmp, text, { mode: 0o600 });
        await fs.chmod(tmp, 0o600);
        await fs.rename(tmp, path);
      } catch (e) {
        await fs.rm(tmp, { force: true });
        throw new Error('config-write-failed');
      }
    },
  };
}
