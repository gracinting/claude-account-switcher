import { sameLabel } from './rules';
import type { Profile, SavedLogin, UsageSnapshot } from './types';

/** Subset of vscode.Memento. Holds nothing secret. */
export interface KV {
  get<T>(k: string): T | undefined;
  update(k: string, v: unknown): Thenable<void>;
}

/** Subset of vscode.SecretStorage. */
export interface Secrets {
  get(k: string): Thenable<string | undefined>;
  store(k: string, v: string): Thenable<void>;
  delete(k: string): Thenable<void>;
}

const PROFILES = 'profiles';
const loginKey = (uuid: string) => `login:${uuid}`;
const usageKey = (uuid: string) => `usage:${uuid}`;
const BACKUP = 'backup:last';

export class ProfileStore {
  constructor(private kv: KV, private secrets: Secrets) {}

  list(): Profile[] {
    return this.kv.get<Profile[]>(PROFILES) ?? [];
  }

  byUuid(uuid: string): Profile | undefined {
    return this.list().find((p) => p.accountUuid === uuid);
  }

  byLabel(label: string): Profile | undefined {
    return this.list().find((p) => sameLabel(p.label, label));
  }

  async upsert(p: Profile, login: SavedLogin): Promise<void> {
    await this.saveLogin(p.accountUuid, login);
    const list = this.list();
    const i = list.findIndex((x) => x.accountUuid === p.accountUuid);
    if (i >= 0) list[i] = p;
    else list.push(p);
    await this.kv.update(PROFILES, list);
  }

  async getLogin(uuid: string): Promise<SavedLogin | undefined> {
    const raw = await this.secrets.get(loginKey(uuid));
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as SavedLogin;
    } catch {
      return undefined;
    }
  }

  async saveLogin(uuid: string, login: SavedLogin): Promise<void> {
    await this.secrets.store(loginKey(uuid), JSON.stringify(login));
  }

  async remove(uuid: string): Promise<void> {
    await this.secrets.delete(loginKey(uuid));
    await this.kv.update(usageKey(uuid), undefined);
    await this.kv.update(PROFILES, this.list().filter((p) => p.accountUuid !== uuid));
  }

  async setBackup(raw: string): Promise<void> {
    await this.secrets.store(BACKUP, raw);
  }

  async getBackup(): Promise<string | undefined> {
    return this.secrets.get(BACKUP);
  }

  lastUsage(uuid: string): UsageSnapshot | undefined {
    return this.kv.get<UsageSnapshot>(usageKey(uuid));
  }

  async setLastUsage(uuid: string, u: UsageSnapshot): Promise<void> {
    await this.kv.update(usageKey(uuid), u);
  }
}
