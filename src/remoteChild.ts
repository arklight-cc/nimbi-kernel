/**
 * The process a RemoteModule (remote.ts) starts: it runs the real module with a context that passes everything
 * to the core over IPC. node remoteChild.ts <module file> <export name>
 */
import { pathToFileURL } from 'node:url';
import type { CommandSpec, ExecIo, ModuleCommands, Session } from './commands.ts';
import type { FrameSource } from './contracts.ts';
import type { ModuleContext, NimbiModule } from './kernel.ts';
import type { Logger } from './log.ts';
import type { FromChild, RemoteServiceSpec, ToChild } from './remote.ts';

const [entry, exportName] = process.argv.slice(2);
const send = (m: FromChild) => process.send?.(m);

/** A frame source whose frames come from the core, one at a time (the reader waits about 0.2 ms for each). */
export interface AsyncFrameSource {
  nextFrame(): Promise<Buffer | null>;
}

let mod: NimbiModule | null = null;
const services = new Map<string, Record<string, unknown>>();
const listeners = new Map<string, ((p: unknown) => void)[]>();
const frames = new Map<number, (f: Buffer | null) => void>();
const execs = new Map<number, (r: { lines: { err: boolean; line: string }[]; code: number }) => void>();
let commandList: CommandSpec[] = [];
let spec: Record<string, RemoteServiceSpec> = {};
let clockEvents: readonly string[] = [];
let nextId = 1;
const lastMirror = new Map<string, string>();

/** The mirrored values of every service, sent when they changed (before an event or a reply that may rely on them). */
function pushMirrors() {
  for (const [name, s] of Object.entries(spec)) {
    const impl = services.get(name);
    if (!impl || !s.mirror?.length) continue;
    const values: Record<string, unknown> = {};
    for (const m of s.mirror) {
      try {
        values[m] = m.endsWith('()') ? (impl[m.slice(0, -2)] as () => unknown).call(impl) : impl[m];
      } catch {
        values[m] = null;
      }
    }
    const json = JSON.stringify(values);
    if (lastMirror.get(name) === json) continue;
    lastMirror.set(name, json);
    send({ t: 'mirror', service: name, values });
  }
}

function logger(prefix = ''): Logger {
  const msg = (s: string, err?: unknown) => (prefix ? `${prefix}: ` : '') + s + (err ? ` ${err instanceof Error ? (err.stack ?? err.message) : String(err)}` : '');
  return {
    debug: (s) => send({ t: 'log', level: 'debug', msg: msg(s) }),
    info: (s) => send({ t: 'log', level: 'info', msg: msg(s) }),
    warn: (s, e) => send({ t: 'log', level: 'warn', msg: msg(s, e) }),
    error: (s, e) => send({ t: 'log', level: 'error', msg: msg(s, e) }),
    child: (name) => logger(prefix ? `${prefix}.${name}` : name),
  };
}

function context(config: unknown, dataDir: string): ModuleContext {
  const bus = {
    emit: (name: string, payload: unknown) => {
      pushMirrors();
      let p = payload;
      // on a clock the core can read: ms since 1970 (the core takes its own timeOrigin away)
      if (clockEvents.includes(name) && p && typeof p === 'object' && typeof (p as { at?: unknown }).at === 'number') p = { ...(p as object), at: (p as { at: number }).at + performance.timeOrigin };
      send({ t: 'emit', name, payload: p });
    },
    on: (name: string, fn: (p: unknown) => void) => {
      const l = listeners.get(name) ?? [];
      l.push(fn);
      listeners.set(name, l);
      send({ t: 'listen', name });
      return () => listeners.set(name, (listeners.get(name) ?? []).filter((f) => f !== fn));
    },
    onAny: () => {
      throw new Error('a module in its own process cannot follow every event');
    },
  };
  const commands: ModuleCommands = {
    register: () => {
      throw new Error('a module in its own process cannot add commands (yet)');
    },
    list: () => commandList,
    exec: (line: string, session: Session, io: ExecIo) =>
      new Promise<number>((done) => {
        const id = nextId++;
        execs.set(id, (r) => {
          for (const l of r.lines) (l.err ? io.err : io.out)(l.line);
          done(r.code);
        });
        send({ t: 'exec', id, line, permissions: [...session.permissions] });
      }),
  };
  return {
    config,
    bus: bus as unknown as ModuleContext['bus'],
    services: {
      provide: (name: string, impl: unknown) => {
        services.set(name, impl as Record<string, unknown>);
      },
      get: () => {
        throw new Error('a module in its own process cannot use the core\'s services (yet)');
      },
      has: () => false,
    } as unknown as ModuleContext['services'],
    commands,
    log: logger(),
    dataDir,
    state: new Proxy({}, { get: () => { throw new Error('a module in its own process has no kept state (yet)'); } }) as ModuleContext['state'],
  };
}

process.on('message', async (m: ToChild) => {
  switch (m.t) {
    case 'init': {
      spec = m.spec;
      clockEvents = m.clockEvents;
      try {
        const make = (await import(pathToFileURL(entry!).href))[exportName!] as () => NimbiModule;
        mod = make();
        await mod.start(context(m.config, m.dataDir));
        pushMirrors();
        // values that change on their own (who is in which call): looked at four times a second
        setInterval(pushMirrors, 250).unref();
        send({ t: 'ready' });
      } catch (e) {
        send({ t: 'failed', message: e instanceof Error ? e.message : String(e) });
        setTimeout(() => process.exit(1), 50);
      }
      return;
    }
    case 'event':
      for (const fn of listeners.get(m.name) ?? []) fn(m.payload);
      return;
    case 'call': {
      const impl = services.get(m.service);
      try {
        const f = impl?.[m.member] as ((...a: unknown[]) => unknown) | undefined;
        if (typeof f !== 'function') throw new Error(`${m.service}.${m.member} is not there`);
        const value = await f.apply(impl, m.args);
        pushMirrors();
        send({ t: 'reply', id: m.id, ok: true, value });
      } catch (e) {
        pushMirrors();
        send({ t: 'reply', id: m.id, ok: false, message: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
    case 'send': {
      const impl = services.get(m.service);
      try {
        (impl?.[m.member] as (...a: unknown[]) => unknown)?.apply(impl, m.args);
      } catch (e) {
        send({ t: 'log', level: 'warn', msg: `${m.service}.${m.member}: ${e instanceof Error ? e.message : String(e)}` });
      }
      pushMirrors();
      return;
    }
    case 'output': {
      const impl = services.get(m.service);
      const src: AsyncFrameSource = {
        nextFrame: () =>
          new Promise((done) => {
            const id = nextId++;
            frames.set(id, done);
            send({ t: 'frame', id, service: m.service });
          }),
      };
      (impl?.[m.member] as (s: FrameSource | AsyncFrameSource) => void)?.call(impl, src);
      return;
    }
    case 'frame': {
      const done = frames.get(m.id);
      frames.delete(m.id);
      done?.(m.frame ? Buffer.from(m.frame.buffer, m.frame.byteOffset, m.frame.byteLength) : null);
      return;
    }
    case 'commands':
      commandList = m.list as CommandSpec[];
      return;
    case 'exec-done':
      execs.get(m.id)?.(m);
      execs.delete(m.id);
      return;
    case 'stop':
      try {
        await mod?.stop();
      } finally {
        send({ t: 'stopped' });
        setTimeout(() => process.exit(0), 50);
      }
      return;
  }
});
// the core gone: so is this
process.on('disconnect', () => process.exit(0));
