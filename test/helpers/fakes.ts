import type { KV, Secrets } from '../../src/profiles';
import type { ConfigIO, KeychainIO } from '../../src/io';

export class MemKV implements KV {
  data = new Map<string, unknown>();
  get<T>(k: string) { return this.data.get(k) as T | undefined; }
  async update(k: string, v: unknown) { if (v === undefined) this.data.delete(k); else this.data.set(k, structuredClone(v)); }
}

export class MemSecrets implements Secrets {
  data = new Map<string, string>();
  async get(k: string) { return this.data.get(k); }
  async store(k: string, v: string) { this.data.set(k, v); }
  async delete(k: string) { this.data.delete(k); }
}

export class MemIO implements KeychainIO, ConfigIO {
  writes: string[] = [];
  /** When set, read() returns this instead of the stored value (simulates a failed write). */
  readOverride?: string;
  failWrite = false;
  /** When true, every read after the first write returns garbage (simulates a write that didn't stick). */
  corruptReadsAfterWrite = false;
  /** Reads return garbage only while 0 < writes.length < this (a first write that doesn't stick, restore that does). */
  corruptUntilWrites = 0;
  constructor(public value: string) {}
  async read() {
    if (this.corruptReadsAfterWrite && this.writes.length > 0) return 'garbage';
    if (this.writes.length > 0 && this.writes.length < this.corruptUntilWrites) return 'garbage';
    return this.readOverride ?? this.value;
  }
  async write(v: string) {
    if (this.failWrite) throw new Error('keychain-write-failed');
    this.writes.push(v);
    this.value = v;
  }
}
