import { mkdtempSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EventBus,
  Kernel,
  LogHub,
  modulesFromCatalog,
  orderModules,
  ServiceRegistry,
  type ModuleContext,
  type NimbiModule,
  type Session,
} from '../src/index.ts';

// Test-only events and services, added the same way a real module adds its own
declare module '../src/bus.ts' {
  interface NimbiEvents {
    'test.ping': { n: number };
  }
}
declare module '../src/services.ts' {
  interface NimbiServices {
    echo: { say(s: string): string };
  }
}

const admin: Session = { permissions: new Set(['observe', 'talk', 'control', 'memory', 'admin']) };
const dataRoot = () => mkdtempSync(join(tmpdir(), 'nimbi-kernel-'));

/** A module that records what happens to it. */
function fake(id: string, opts: Partial<Pick<NimbiModule, 'provides' | 'wants' | 'configSection'>> & {
  journal?: string[];
  onStart?: (ctx: ModuleContext) => void | Promise<void>;
  failStop?: boolean;
} = {}): NimbiModule {
  const j = opts.journal ?? [];
  return {
    id,
    configSection: opts.configSection,
    provides: opts.provides ?? [],
    wants: opts.wants ?? [],
    async start(ctx) {
      j.push(`start ${id}`);
      await opts.onStart?.(ctx);
    },
    async stop() {
      j.push(`stop ${id}`);
      if (opts.failStop) throw new Error('stuck');
    },
  };
}

describe('EventBus', () => {
  it('delivers in order, and a failing listener never reaches the emitter', async () => {
    const errors: string[] = [];
    const bus = new EventBus((event, err) => errors.push(`${event}: ${(err as Error).message}`));
    const got: number[] = [];
    bus.on('test.ping', ({ n }) => { got.push(n); });
    bus.on('test.ping', () => { throw new Error('sync'); });
    bus.on('test.ping', async () => { throw new Error('async'); });
    const off = bus.on('test.ping', ({ n }) => { got.push(n * 10); });
    bus.emit('test.ping', { n: 1 });
    off();
    bus.emit('test.ping', { n: 2 });
    await Promise.resolve();
    expect(got).toEqual([1, 10, 2]);
    expect(errors).toEqual(['test.ping: sync', 'test.ping: sync', 'test.ping: async', 'test.ping: async']);
  });
});

describe('ServiceRegistry', () => {
  it('provides, gets, and refuses a second provider', () => {
    const reg = new ServiceRegistry();
    expect(() => reg.get('echo')).toThrow('no module provides the service "echo"');
    reg.provide('echo', { say: (s) => s }, 'a');
    expect(reg.get('echo').say('hi')).toBe('hi');
    expect(() => reg.provide('echo', { say: (s) => s }, 'b')).toThrow('already provided by a');
    reg.removeOwner('a');
    expect(reg.has('echo')).toBe(false);
  });
});

describe('orderModules', () => {
  it('starts providers first and otherwise keeps the given order', () => {
    const mods = [fake('character', { wants: ['llm', 'tts'] }), fake('tts', { provides: ['tts'] }), fake('llm', { provides: ['llm'] }), fake('logger')];
    expect(orderModules(mods).order.map((m) => m.id)).toEqual(['llm', 'tts', 'character', 'logger']);
  });

  it('a service nobody provides is no matter: the module is still ordered and started', () => {
    expect(orderModules([fake('character', { wants: ['tts'] })]).order.map((m) => m.id)).toEqual(['character']);
  });

  it('refuses cycles, duplicate ids and two providers of one service', () => {
    expect(() => orderModules([fake('a', { provides: ['x'], wants: ['y'] }), fake('b', { provides: ['y'], wants: ['x'] })])).toThrow('a -> b -> a');
    expect(() => orderModules([fake('a'), fake('a')])).toThrow('listed twice');
    expect(() => orderModules([fake('a', { provides: ['x'] }), fake('b', { provides: ['x'] })])).toThrow('both a and b');
  });
});

describe('modulesFromCatalog', () => {
  it('makes the listed modules and names unknown ones', () => {
    const catalog = { tts: () => fake('tts'), llm: () => fake('llm') };
    expect(modulesFromCatalog(['llm'], catalog).map((m) => m.id)).toEqual(['llm']);
    expect(() => modulesFromCatalog(['llm', 'nope'], catalog)).toThrow('unknown module(s): nope (known: llm, tts)');
  });
});

describe('Kernel', () => {
  it('gives each module its config section, a data folder, and wires services', async () => {
    const root = dataRoot();
    const seen: unknown[] = [];
    const k = new Kernel({ config: { kernel: { name: 'home' }, tts: { speed: 1.2 } }, dataRoot: root });
    k.add(
      fake('user', {
        wants: ['echo'],
        onStart: (ctx) => {
          seen.push(ctx.services.get('echo').say('hi'));
          expect(existsSync(ctx.dataDir)).toBe(true);
        },
      }),
      fake('driver.tts', {
        configSection: 'tts',
        provides: ['echo'],
        onStart: (ctx) => {
          seen.push(ctx.config);
          ctx.services.provide('echo', { say: (s) => `${s}!` });
        },
      }),
    );
    await k.start();
    expect(seen).toEqual([{ speed: 1.2 }, 'hi!']);
    expect(k.config.name).toBe('home');
    expect(k.status()).toEqual([{ id: 'user', state: 'running' }, { id: 'driver.tts', state: 'running' }]);
    await k.stop();
    expect(k.services.has('echo')).toBe(false);
  });

  it('stops in reverse order and removes what each module registered', async () => {
    const journal: string[] = [];
    const k = new Kernel({ config: {}, dataRoot: dataRoot() });
    let pings = 0;
    k.add(
      fake('a', {
        journal,
        provides: ['echo'],
        onStart: (ctx) => {
          ctx.bus.on('test.ping', () => { pings++; });
          ctx.commands.register({ name: 'hello', summary: 'x', permission: 'observe', run: () => {} });
        },
      }),
      fake('b', { journal, wants: ['echo'], failStop: true }),
    );
    await k.start();
    k.bus.emit('test.ping', { n: 1 });
    expect(k.commands.get('hello')).toBeDefined();
    await k.stop();
    k.bus.emit('test.ping', { n: 2 });
    expect(pings).toBe(1);
    expect(k.commands.get('hello')).toBeUndefined();
    expect(journal).toEqual(['start a', 'start b', 'stop b', 'stop a']);
    expect(k.status().find((s) => s.id === 'b')?.state).toBe('failed');
    expect(k.logs.recent().some((r) => r.level === 'error' && r.msg.startsWith('b failed to stop'))).toBe(true);
  });

  it('when one module fails to start, it is off and every other module still starts, even one using its service', async () => {
    const journal: string[] = [];
    const k = new Kernel({ config: {}, dataRoot: dataRoot() });
    k.add(
      fake('a', { journal }),
      fake('b', { journal, provides: ['model'], onStart: () => { throw new Error('no model'); } }),
      fake('c', { journal, wants: ['model'] }),
    );
    await k.start();
    expect(journal).toEqual(['start a', 'start b', 'start c']);
    expect(k.status()).toEqual([
      { id: 'a', state: 'running' },
      { id: 'b', state: 'failed', why: 'no model' },
      { id: 'c', state: 'running' },
    ]);
    await k.stop();
    expect(journal).toEqual(['start a', 'start b', 'start c', 'stop c', 'stop a']);
  });

  it('says when every module has started, and lets a front end run commands', async () => {
    const k = new Kernel({ config: {}, dataRoot: dataRoot() });
    const events: string[] = [];
    k.bus.on('module.started', ({ id }) => { events.push(id); });
    k.bus.on('kernel.started', () => { events.push('all'); });
    let ran = '';
    k.add(
      fake('front', {
        onStart: (ctx) => {
          ctx.bus.on('kernel.started', async () => {
            const names = ctx.commands.list().map((c) => c.name);
            const out: string[] = [];
            await ctx.commands.exec('hello there', admin, { out: (l) => out.push(l), err: () => {} });
            ran = `${names.includes('hello')} ${out.join()}`;
          });
        },
      }),
      fake('back', {
        onStart: (ctx) => ctx.commands.register({ name: 'hello', summary: 'x', permission: 'talk', run: ({ args, out }) => out(args.join(' ')) }),
      }),
    );
    await k.start();
    await new Promise((r) => setImmediate(r));
    expect(events).toEqual(['front', 'back', 'all']);
    expect(ran).toBe('true there');
    await k.stop();
  });

  it('rejects a bad core name in the config', () => {
    expect(() => new Kernel({ config: { kernel: { name: 'my pc' } }, dataRoot: dataRoot() })).toThrow('kernel.name');
  });

  it('status and logs commands', async () => {
    const logs = new LogHub();
    const k = new Kernel({ config: {}, dataRoot: dataRoot(), logs });
    k.add(fake('a', { provides: ['echo'], onStart: (ctx) => ctx.services.provide('echo', { say: (s) => s }) }));
    await k.start();
    const out: string[] = [];
    const io = { out: (l: string) => out.push(l), err: (l: string) => out.push(`ERR ${l}`) };
    expect(await k.commands.exec('status', admin, io)).toBe(0);
    expect(out).toEqual(['core: nimbi', '  running  a  (echo)']);

    out.length = 0;
    expect(await k.commands.exec('logs -n 1', admin, io)).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^\d\d:\d\d:\d\d info  kernel: a started$/);

    // -f keeps printing until the caller aborts
    out.length = 0;
    const ac = new AbortController();
    const done = k.commands.exec('logs -n0 -f', admin, { ...io, signal: ac.signal });
    logs.logger('x').warn('later');
    ac.abort();
    expect(await done).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('warn  x: later');

    expect(await k.commands.exec('logs -n abc', admin, io)).toBe(1);
    await k.stop();
  });
});

describe('LogHub', () => {
  it('keeps the last records above the level and adds error details', () => {
    const hub = new LogHub({ keep: 2, level: 'info' });
    const log = hub.logger('stt').child('worker');
    log.debug('hidden');
    log.info('one');
    log.info('two');
    log.error('three', new Error('boom'));
    const r = hub.recent();
    expect(r.map((x) => x.msg.split('\n')[0])).toEqual(['two', 'three: Error: boom']);
    expect(r[0]!.scope).toBe('stt.worker');
  });
});

describe('state', () => {
  it('a damaged state.db is set aside and a new one begun; everything starts', async () => {
    const root = dataRoot();
    writeFileSync(join(root, 'state.db'), 'not a database at all '.repeat(400));
    let kept: unknown = 'x';
    const m: NimbiModule = { id: 'm', provides: [], start: async (ctx) => { kept = ctx.state.get('a'); ctx.state.set('a', 1); }, stop: async () => {} };
    const k = new Kernel({ config: {}, dataRoot: root });
    k.add(m);
    await k.start();
    expect(k.status()[0]).toMatchObject({ state: 'running' });
    expect(kept).toBeUndefined();
    expect(readdirSync(root).some((f) => f.startsWith('state.db.damaged-'))).toBe(true);
    expect(k.logs.recent().some((r) => r.level === 'error' && r.msg.includes('state.db is damaged'))).toBe(true);
    await k.stop();
  });

  it('each module keeps its own keys in state.db, kept over a restart; an old JSON file is taken over once', async () => {
    const root = dataRoot();
    const seen: unknown[] = [];
    const a = fake('a', { onStart: (ctx) => void (ctx.state.set('n', { x: 1 }), seen.push(ctx.state.get('n'))) });
    const b = fake('b', { onStart: (ctx) => void seen.push(ctx.state.get('n')) });
    const k = new Kernel({ config: {}, dataRoot: root }).add(a, b);
    await k.start();
    await k.stop();
    expect(seen).toEqual([{ x: 1 }, undefined]); // b does not see a's keys
    expect(existsSync(join(root, 'state.db'))).toBe(true);
    // a restart: still there; an old file next to it is taken over and renamed
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(root, 'old.json'), JSON.stringify([3, 4]));
    const got: unknown[] = [];
    const c = fake('a', { onStart: (ctx) => void got.push(ctx.state.get('n'), ctx.state.adopt('list', join(root, 'old.json')), ctx.state.adopt('list', join(root, 'old.json'))) });
    const k2 = new Kernel({ config: {}, dataRoot: root }).add(c);
    await k2.start();
    await k2.stop();
    expect(got).toEqual([{ x: 1 }, [3, 4], [3, 4]]);
    expect(existsSync(join(root, 'old.json'))).toBe(false);
    expect(existsSync(join(root, 'old.json.old'))).toBe(true);
  });
});
