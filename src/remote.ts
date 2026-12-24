/**
 * A module in a process of its own (a crash or a heavy library stays there): `RemoteModule` stands in the core
 * for it, starts the process (remoteChild.ts, which runs the real module), and passes everything between them
 * over Node's IPC channel (about 0.2 ms each way, measured 2026-12-02):
 *
 * - the module's events come out on the core's bus (times taken with performance.now are moved onto the
 *   core's clock for the events named in `clockEvents`, by how far apart the two were when it started: the
 *   PC's clock can have been set right between the two starts); the events it listens for go in;
 * - the services it provides are stood in for by objects made from `spec`: values read synchronously
 *   (`mirror`) are kept up to date by the process, methods that answer (`call`) and that do not (`send`)
 *   go over, and a FrameSource handed to it (`output`) is read from the process one frame at a time;
 * - its log goes to the core's log; the command list and running commands (slash commands) are the core's.
 *
 * If the process stops on its own, it is started again after a moment, and again (waiting longer each time) until
 * it is up. Meanwhile mirrored values are null.
 */
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tsxExecArgv } from './child.ts';
import type { ModuleContext, NimbiModule } from './kernel.ts';
import type { FrameSource } from './contracts.ts';

/** How one service is stood in for. A mirrored name ending in "()" is a method returning that value. */
export type RemoteServiceSpec = { mirror?: string[]; call?: string[]; send?: string[]; output?: string };

export interface RemoteModuleOptions {
  id: string;
  configSection?: string;
  provides: readonly string[];
  wants?: readonly string[];
  /** The file that exports the real module's maker, and the export's name (a function returning the module). */
  entry: string;
  exportName: string;
  spec: Record<string, RemoteServiceSpec>;
  /** Events whose payload's `at` is the process's performance.now(): moved onto the core's. */
  clockEvents?: readonly string[];
  /** Wait before starting the process again after it stopped on its own (ms), doubling up to a minute. */
  restartMs?: number;
  /** The process stopped on its own: tells the core what that ended, by the last mirrored values (a call she was in). */
  onLost?: (ctx: ModuleContext, mirrored: (service: string, member: string) => unknown) => void;
}

/** The longest wait before the process is started again, and how long it must have run for the wait to begin anew (ms). */
const RESTART_MAX_MS = 60_000;
/** Questions that tell the process's clock from the core's (the quickest answer counts). */
const CLOCK_ASKS = 5;

/** Messages to the process. */
export type ToChild =
  | { t: 'init'; config: unknown; dataDir: string; id: string; spec: Record<string, RemoteServiceSpec>; clockEvents: readonly string[] }
  | { t: 'event'; name: string; payload: unknown }
  | { t: 'call'; id: number; service: string; member: string; args: unknown[] }
  | { t: 'send'; service: string; member: string; args: unknown[] }
  | { t: 'output'; service: string; member: string }
  | { t: 'frame'; id: number; frame: Uint8Array | null }
  | { t: 'commands'; list: unknown[] }
  | { t: 'exec-done'; id: number; lines: { err: boolean; line: string }[]; code: number }
  | { t: 'clock'; at: number }
  | { t: 'stop' };

/** Messages from the process. */
export type FromChild =
  | { t: 'ready' }
  | { t: 'clock'; at: number; here: number }
  | { t: 'failed'; message: string }
  | { t: 'emit'; name: string; payload: unknown }
  | { t: 'listen'; name: string }
  | { t: 'mirror'; service: string; values: Record<string, unknown> }
  | { t: 'reply'; id: number; ok: boolean; value?: unknown; message?: string }
  | { t: 'log'; level: 'debug' | 'info' | 'warn' | 'error'; msg: string }
  | { t: 'frame'; id: number; service: string }
  | { t: 'exec'; id: number; line: string; permissions: string[] }
  | { t: 'stopped' };

const CHILD = fileURLToPath(new URL('./remoteChild.ts', import.meta.url));

export class RemoteModule implements NimbiModule {
  readonly id: string;
  readonly configSection?: string;
  readonly provides: readonly string[];
  readonly wants?: readonly string[];
  private child: ChildProcess | null = null;
  private stopping = false;
  private readonly mirrors = new Map<string, Record<string, unknown>>();
  private readonly outputs = new Map<string, FrameSource>();
  private readonly pending = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
  private readonly listening = new Set<string>();
  private nextId = 1;
  private ctx: ModuleContext | null = null;
  private started = false;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private restarts = 0;
  /** The core's performance.now() less the process's; null until known. */
  private ahead: number | null = null;

  constructor(private readonly o: RemoteModuleOptions) {
    this.id = o.id;
    this.configSection = o.configSection;
    this.provides = o.provides;
    this.wants = o.wants;
  }

  async start(ctx: ModuleContext): Promise<void> {
    this.ctx = ctx;
    this.stopping = false;
    await this.launch();
    for (const [name, spec] of Object.entries(this.o.spec)) ctx.services.provide(name as never, this.standIn(name, spec) as never);
    ctx.bus.on('kernel.started', () => {
      this.started = true;
      this.sendCommands();
    });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    const c = this.child;
    this.child = null;
    if (!c || c.exitCode !== null) return;
    await new Promise<void>((done) => {
      const t = setTimeout(() => {
        c.kill();
        done();
      }, 5000);
      c.once('exit', () => {
        clearTimeout(t);
        done();
      });
      this.post({ t: 'stop' }, c);
    });
  }

  /** Sends to the process; one that is gone or going gets nothing (its exit says so). */
  private post(m: ToChild, c = this.child): void {
    if (c?.connected) c.send(m, () => {});
  }

  /** Starts the process and waits until the module in it has started (or says why it did not). */
  private launch(): Promise<void> {
    const ctx = this.ctx!;
    const child = fork(CHILD, [this.o.entry, this.o.exportName], { execArgv: tsxExecArgv(), serialization: 'advanced', stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    this.child = child;
    this.ahead = null;
    return new Promise<void>((resolve, reject) => {
      let up = false;
      let upAt = 0;
      let asked = 0;
      let quickest = Infinity;
      const ask = () => {
        asked++;
        this.post({ t: 'clock', at: performance.now() }, child);
      };
      child.on('message', (m: FromChild) => {
        if (m.t === 'ready') return ask(); // it is up once the clocks are known
        if (m.t === 'clock') {
          const now = performance.now();
          if (now - m.at < quickest) {
            quickest = now - m.at;
            this.ahead = (m.at + now) / 2 - m.here;
          }
          if (asked < CLOCK_ASKS) return ask();
          up = true;
          upAt = now;
          if (this.started) this.sendCommands();
          for (const k of this.outputs.keys()) {
            const [service, member] = k.split('.');
            this.post({ t: 'output', service: service!, member: member! }, child);
          }
          return resolve();
        }
        if (m.t === 'failed') return reject(new Error(m.message));
        this.onMessage(m);
      });
      child.on('error', (e) => {
        if (up) ctx.log.warn(`the ${this.id} process: ${e.message}`);
        else reject(e);
      });
      child.on('exit', (code) => {
        const mine = this.child === child;
        if (mine) this.child = null;
        if (!up) return reject(new Error(`the ${this.id} process stopped before it started (${code})`));
        for (const p of this.pending.values()) p.fail(new Error(`the ${this.id} process stopped`));
        this.pending.clear();
        if (this.stopping || !mine) return;
        if (performance.now() - upAt > RESTART_MAX_MS) this.restarts = 0;
        const last = new Map(this.mirrors);
        this.mirrors.clear();
        this.again(`stopped (${code})`);
        this.o.onLost?.(ctx, (service, member) => last.get(service)?.[member] ?? null);
      });
      this.post({ t: 'init', config: ctx.config, dataDir: ctx.dataDir, id: this.id, spec: this.o.spec, clockEvents: this.o.clockEvents ?? [] }, child);
    });
  }

  /** Starts the process again after a while, until it is up. */
  private again(why: string): void {
    if (this.stopping) return;
    const wait = Math.min(RESTART_MAX_MS, (this.o.restartMs ?? 2000) * 2 ** this.restarts++);
    this.ctx!.log.error(`the ${this.id} process ${why}; starting it again in ${Math.round(wait / 100) / 10} s`);
    this.restartTimer = setTimeout(() => {
      if (this.stopping) return;
      this.launch().then(
        () => this.ctx!.log.info(`the ${this.id} process runs again`),
        (e: unknown) => this.again(`could not start (${e instanceof Error ? e.message : String(e)})`),
      );
    }, wait);
  }

  private onMessage(m: FromChild) {
    const ctx = this.ctx!;
    switch (m.t) {
      case 'emit': {
        let p = m.payload;
        // the process's clock onto the core's
        if (this.o.clockEvents?.includes(m.name) && p && typeof p === 'object' && typeof (p as { at?: unknown }).at === 'number') p = { ...(p as object), at: this.ahead === null ? performance.now() : (p as { at: number }).at + this.ahead };
        ctx.bus.emit(m.name as never, p as never);
        return;
      }
      case 'listen':
        if (this.listening.has(m.name) || m.name === 'kernel.started') return;
        this.listening.add(m.name);
        ctx.bus.on(m.name as never, (payload: unknown) => {
          this.post({ t: 'event', name: m.name, payload });
        });
        return;
      case 'mirror':
        this.mirrors.set(m.service, { ...this.mirrors.get(m.service), ...m.values });
        return;
      case 'reply': {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.ok) p?.ok(m.value);
        else p?.fail(new Error(m.message ?? 'failed'));
        return;
      }
      case 'log':
        ctx.log[m.level](m.msg);
        return;
      case 'frame': {
        const src = [...this.outputs.entries()].find(([k]) => k.startsWith(`${m.service}.`))?.[1];
        const f = src?.nextFrame() ?? null;
        this.post({ t: 'frame', id: m.id, frame: f });
        return;
      }
      case 'exec': {
        const lines: { err: boolean; line: string }[] = [];
        void ctx.commands
          .exec(m.line, { permissions: new Set(m.permissions) } as never, { out: (line) => lines.push({ err: false, line }), err: (line) => lines.push({ err: true, line }) })
          .then(
            (code) => this.post({ t: 'exec-done', id: m.id, lines, code }),
            (e: unknown) => this.post({ t: 'exec-done', id: m.id, lines: [...lines, { err: true, line: String(e) }], code: 1 }),
          );
        return;
      }
    }
  }

  private sendCommands() {
    const list = this.ctx!.commands.list().map((c) => JSON.parse(JSON.stringify(c)) as unknown);
    this.post({ t: 'commands', list });
    this.post({ t: 'event', name: 'kernel.started', payload: {} });
  }

  /** The object the core's modules use for one service. */
  private standIn(service: string, spec: RemoteServiceSpec): object {
    const obj: Record<string, unknown> = {};
    for (const m of spec.mirror ?? []) {
      if (m.endsWith('()')) {
        const name = m.slice(0, -2);
        obj[name] = () => this.mirrors.get(service)?.[m] ?? null;
      } else {
        Object.defineProperty(obj, m, { enumerable: true, get: () => this.mirrors.get(service)?.[m] ?? null });
      }
    }
    for (const m of spec.call ?? []) {
      obj[m] = (...args: unknown[]) =>
        new Promise((ok, fail) => {
          if (!this.child?.connected) return fail(new Error(`the ${this.id} process is not running`));
          const id = this.nextId++;
          this.pending.set(id, { ok, fail });
          this.post({ t: 'call', id, service, member: m, args });
        });
    }
    for (const m of spec.send ?? []) {
      obj[m] = (...args: unknown[]) => {
        this.post({ t: 'send', service, member: m, args });
      };
    }
    if (spec.output) {
      const m = spec.output;
      obj[m] = (src: FrameSource) => {
        this.outputs.set(`${service}.${m}`, src);
        this.post({ t: 'output', service, member: m });
      };
    }
    return obj;
  }
}

export { CHILD as REMOTE_CHILD };
