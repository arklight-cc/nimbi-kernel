/**
 * State (2026-11-28, decided with the owner: everything kept in databases, memory and state apart).
 * One SQLite file, <dataRoot>/state.db, for what modules keep between runs that is not memory: whether she is
 * asleep, the owner's pace, her usual places, counters. Each module sees only its own keys (ctx.state).
 * Memory (what happened) is the memory module's own database; going back to a memory backup does not touch this,
 * so she does not wake up thinking she slept for days.
 */
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/** What one module keeps (values are JSON). */
export interface KeptState {
  get<T>(key: string): T | undefined;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  /**
   * The value, taking over an old JSON file once: when the key is not kept yet and the file exists, its contents
   * are kept and the file is renamed to <file>.old (a broken file is left where it is). Undefined when neither.
   */
  adopt<T>(key: string, file: string): T | undefined;
}

/** SQLite's result codes for a damaged file. */
const CORRUPT = 11;
const NOT_A_DATABASE = 26;

export class StateStore {
  private constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS state (
      module     TEXT NOT NULL,
      key        TEXT NOT NULL,
      value      TEXT NOT NULL,              -- JSON
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (module, key)
    )`);
  }

  /** Opens it. A damaged file is set aside (onDamaged is told its new name) and a new one begun: she starts all the same. */
  static async open(path: string, onDamaged?: (kept: string, why: string) => void): Promise<StateStore> {
    // silence only SQLite's "experimental" warning
    const emit = process.emitWarning;
    process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
      if (/SQLite/i.test(typeof w === 'string' ? w : w.message)) return;
      return (emit as (...a: unknown[]) => void).call(process, w, ...rest);
    }) as typeof process.emitWarning;
    let mod: typeof import('node:sqlite');
    try {
      mod = await import('node:sqlite');
    } catch {
      throw new Error(`SQLite is not available in this Node.js (${process.version}). Update to Node.js 22.13 or later.`);
    } finally {
      process.emitWarning = emit;
    }
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const open = () => {
      const db = new mod.DatabaseSync(path);
      try {
        db.exec('PRAGMA journal_mode = WAL;');
        const found = Object.values((db.prepare('PRAGMA quick_check(1)').get() ?? {}) as Record<string, unknown>)[0];
        if (found !== 'ok') throw Object.assign(new Error(String(found)), { errcode: CORRUPT });
        return new StateStore(db);
      } catch (e) {
        db.close();
        throw e;
      }
    };
    try {
      return open();
    } catch (e) {
      // only a damaged file: one another program holds is not touched
      const code = (e as { errcode?: number }).errcode;
      if (path === ':memory:' || (code !== CORRUPT && code !== NOT_A_DATABASE)) throw e;
      const kept = `${path}.damaged-${new Date().toISOString().slice(0, 19).replace(/\D/g, '')}`;
      renameSync(path, kept);
      for (const ext of ['-wal', '-shm']) if (existsSync(path + ext)) renameSync(path + ext, kept + ext);
      onDamaged?.(kept, e instanceof Error ? e.message : String(e));
      return open();
    }
  }

  /** The keys of one module. */
  forModule(module: string): KeptState {
    const get = <T>(key: string): T | undefined => {
      const r = this.db.prepare('SELECT value FROM state WHERE module = ? AND key = ?').get(module, key) as { value: string } | undefined;
      return r ? (JSON.parse(r.value) as T) : undefined;
    };
    const set = (key: string, value: unknown) => {
      this.db
        .prepare('INSERT INTO state (module, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(module, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
        .run(module, key, JSON.stringify(value ?? null), Date.now());
    };
    return {
      get,
      set,
      delete: (key) => void this.db.prepare('DELETE FROM state WHERE module = ? AND key = ?').run(module, key),
      adopt: <T>(key: string, file: string): T | undefined => {
        const had = get<T>(key);
        if (had !== undefined || !existsSync(file)) return had;
        let v: T;
        try {
          v = JSON.parse(readFileSync(file, 'utf8')) as T;
        } catch {
          return undefined;
        }
        set(key, v);
        try {
          renameSync(file, `${file}.old`);
        } catch {
          // kept in the database either way; the file is only left behind
        }
        return v;
      },
    };
  }

  close(): void {
    this.db.close();
  }
}
