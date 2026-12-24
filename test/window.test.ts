import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { eventJson, Kernel, matches, WindowModule, type NimbiModule, type WindowOut } from '../src/index.ts';

declare module '../src/bus.ts' {
  interface NimbiEvents {
    'test.said': { text: string; pcm?: Buffer };
    'test.other': { n: number };
  }
}

const GUI = 'a-token-for-the-gui-0123456789';
const BODY = 'a-token-for-the-body-0123456789';
process.env.NIMBI_TEST_GUI = GUI;
process.env.NIMBI_TEST_BODY = BODY;

const config = {
  window: {
    enabled: true,
    port: 0,
    helloSec: 1,
    tokens: [
      { name: 'gui', env: 'NIMBI_TEST_GUI', permissions: ['observe', 'talk', 'control', 'memory', 'admin'] },
      { name: 'body', env: 'NIMBI_TEST_BODY', permissions: ['observe'] },
      { name: 'unset', env: 'NIMBI_TEST_NOT_SET', permissions: ['observe'] },
    ],
  },
};

/** Something that emits events and has a command that needs control. */
const speaker = (): NimbiModule & { say?: (t: string) => void } => {
  const m: NimbiModule & { say?: (t: string) => void } = {
    id: 'speaker',
    provides: [],
    async start(ctx) {
      m.say = (text) => {
        ctx.bus.emit('test.said', { text, pcm: Buffer.alloc(8) });
        ctx.bus.emit('test.other', { n: 1 });
      };
      ctx.commands.register({ name: 'speak', summary: 'say', permission: 'control', run: ({ args, out }) => { m.say!(args.join(' ')); out('said'); } });
    },
    async stop() {},
  };
  return m;
};

let kernel: Kernel | null = null;
afterEach(async () => {
  await kernel?.stop();
  kernel = null;
});

async function boot() {
  const w = new WindowModule('home');
  const s = speaker();
  kernel = new Kernel({ config, dataRoot: mkdtempSync(join(tmpdir(), 'nimbi-window-')) });
  kernel.add(s, w);
  await kernel.start();
  return { w, s };
}

/** A client that keeps every message. */
async function connect(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const got: WindowOut[] = [];
  let closed: number | null = null;
  ws.on('message', (d) => got.push(JSON.parse(String(d)) as WindowOut));
  ws.on('close', (code) => (closed = code));
  await new Promise((ok) => ws.once('open', ok));
  const until = async (f: () => boolean) => {
    for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(f()).toBe(true);
  };
  return { ws, got, closed: () => closed, send: (m: unknown) => ws.send(JSON.stringify(m)), until };
}

describe('the window', () => {
  it('helpers: binary left out of events, subscriptions by name, prefix or all', () => {
    expect(eventJson({ text: 'hi', pcm: Buffer.alloc(4), f: new Float32Array(2), n: [1] })).toBe('{"text":"hi","n":[1]}');
    expect(matches(['brain.*'], 'brain.said')).toBe(true);
    expect(matches(['brain.*'], 'brainy.said')).toBe(false);
    expect(matches(['hear.end'], 'hear.end')).toBe(true);
    expect(matches(['*'], 'x')).toBe(true);
    expect(matches([], 'x')).toBe(false);
  });

  it('welcomes a right token, sends the events it follows, runs commands it may', async () => {
    const { w, s } = await boot();
    const c = await connect(w.port);
    c.send({ type: 'hello', version: 1, token: GUI });
    await c.until(() => c.got.some((m) => m.type === 'welcome'));
    expect(c.got[0]).toMatchObject({ type: 'welcome', core: 'home', name: 'gui', prompt: 'nimbi@home:~# ' });
    c.send({ type: 'subscribe', events: ['test.said'] });
    c.send({ type: 'command', id: '1', line: 'speak hello' });
    await c.until(() => c.got.some((m) => m.type === 'result'));
    expect(c.got.filter((m) => m.type === 'event')).toMatchObject([{ name: 'test.said', data: { text: 'hello' } }]); // not test.other, no pcm
    expect(c.got).toContainEqual({ type: 'output', id: '1', stream: 'out', line: 'said' });
    expect(c.got).toContainEqual({ type: 'result', id: '1', code: 0 });
    s.say!('again');
    await c.until(() => c.got.filter((m) => m.type === 'event').length === 2);
    c.ws.close();
  });

  it('sends how she is now when a connection starts following it', async () => {
    const { w } = await boot();
    kernel!.bus.emit('body.state', { state: 'asleep' });
    kernel!.bus.emit('body.state', { state: 'drowsy' });
    const c = await connect(w.port);
    c.send({ type: 'hello', version: 1, token: BODY });
    await c.until(() => c.got.some((m) => m.type === 'welcome'));
    c.send({ type: 'subscribe', events: ['body.*'] });
    await c.until(() => c.got.some((m) => m.type === 'event'));
    expect(c.got.filter((m) => m.type === 'event')).toMatchObject([{ name: 'body.state', data: { state: 'drowsy' } }]); // the last only
    c.ws.close();
  });

  it('tells a late GUI about the call in the order it went, so it ends with how it is now', async () => {
    const { w } = await boot();
    const bus = kernel!.bus as unknown as { emit(name: string, data: unknown): void };
    bus.emit('voice.joined', { channelId: 'a', rejoin: false });
    bus.emit('voice.left', { channelId: 'a', reason: 'asked' });
    bus.emit('voice.joined', { channelId: 'b', rejoin: false });
    const c = await connect(w.port);
    c.send({ type: 'hello', version: 1, token: BODY });
    await c.until(() => c.got.some((m) => m.type === 'welcome'));
    c.send({ type: 'subscribe', events: ['voice.joined', 'voice.left'] });
    await c.until(() => c.got.filter((m) => m.type === 'event').length === 2);
    expect(c.got.filter((m) => m.type === 'event')).toMatchObject([{ name: 'voice.left' }, { name: 'voice.joined', data: { channelId: 'b' } }]);
    c.ws.close();
  });

  it('a token with observe only: events yes, other commands no', async () => {
    const { w } = await boot();
    const c = await connect(w.port);
    c.send({ type: 'hello', version: 1, token: BODY });
    await c.until(() => c.got.some((m) => m.type === 'welcome'));
    expect(c.got[0]).toMatchObject({ permissions: ['observe'], prompt: 'nimbi@home:~$ ' });
    c.send({ type: 'command', id: 'a', line: 'speak no' });
    await c.until(() => c.got.some((m) => m.type === 'result'));
    expect(c.got).toContainEqual({ type: 'result', id: 'a', code: 126 });
    c.ws.close();
  });

  it('refuses a wrong token, another version, no hello, and anything before hello', async () => {
    const { w } = await boot();
    const wrong = await connect(w.port);
    wrong.send({ type: 'hello', version: 1, token: 'not-the-token-at-all-0000000' });
    await wrong.until(() => wrong.closed() === 4001);
    const old = await connect(w.port);
    old.send({ type: 'hello', version: 99, token: GUI });
    await old.until(() => old.closed() === 4003);
    const early = await connect(w.port);
    early.send({ type: 'command', id: '1', line: 'status' });
    await early.until(() => early.closed() === 4001);
    const silent = await connect(w.port);
    await silent.until(() => silent.closed() === 4008);
    expect(silent.got).toEqual([{ type: 'error', message: 'no hello' }]);
  });

  it('the tokens a launcher passes in the environment turn the window on, with their permissions', async () => {
    process.env.NIMBI_LAUNCH_TOKENS = JSON.stringify([
      { name: 'desktop', token: 'a-token-the-desktop-made-0123456789', permissions: ['observe', 'admin'] },
      { name: 'bad', token: 'short', permissions: ['observe'] },
    ]);
    try {
      const w = new WindowModule('home');
      kernel = new Kernel({ config: { window: { port: 0 } }, dataRoot: mkdtempSync(join(tmpdir(), 'nimbi-window-')) }); // not enabled in the config
      kernel.add(w);
      await kernel.start();
      const c = await connect(w.port);
      c.send({ type: 'hello', version: 1, token: 'a-token-the-desktop-made-0123456789' });
      await c.until(() => c.got.some((m) => m.type === 'welcome'));
      expect(c.got[0]).toMatchObject({ name: 'desktop', permissions: ['observe', 'admin'] });
      c.ws.close();
    } finally {
      delete process.env.NIMBI_LAUNCH_TOKENS;
    }
  });

  it('will not listen beyond this PC unless remote is on', async () => {
    kernel = new Kernel({ config: { window: { ...config.window, host: '0.0.0.0' } }, dataRoot: mkdtempSync(join(tmpdir(), 'nimbi-window-')) });
    kernel.add(new WindowModule());
    await kernel.start();
    expect(kernel.status()[0]).toMatchObject({ state: 'failed', why: expect.stringMatching(/remote/) });
  });
});
