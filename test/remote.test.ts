import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Kernel, RemoteModule, type NimbiModule, type RemoteModuleOptions } from '../src/index.ts';

const FAKE = fileURLToPath(new URL('./fixtures/remoteFake.ts', import.meta.url));
const remote = () =>
  new RemoteModule({
    id: 'fake',
    provides: ['voice'],
    entry: FAKE,
    exportName: 'makeFake',
    spec: { voice: { mirror: ['channelId', 'ownerChannel()', 'calls()'], call: ['join'], send: ['leave'], output: 'setOutput' } },
    clockEvents: ['voice.audio'],
  });
const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('a module in a process of its own', () => {
  it('stands in for its services, passes events both ways, reads its output from the core and runs commands in the core', async () => {
    const k = new Kernel({ config: {}, dataRoot: mkdtempSync(join(tmpdir(), 'remote-')) });
    const user: NimbiModule = {
      id: 'user', provides: ['echo-cmd'], wants: ['voice'],
      async start(ctx) {
        ctx.commands.register({ name: 'echo', summary: 'says it back', permission: 'observe', run: ({ args, out }: { args: string[]; out: (l: string) => void }) => out(args.join(' ')) } as never);
      },
      async stop() {},
    };
    k.add(remote(), user);
    const got: Record<string, unknown[]> = {};
    for (const n of ['voice.joined', 'voice.left', 'voice.audio', 'test.frame', 'test.exec']) k.bus.on(n as never, (p: unknown) => { (got[n] ??= []).push(p); });
    await k.start();
    const voice = k.services.get('voice');
    expect(voice.channelId).toBeNull();
    expect(voice.ownerChannel()).toBe('owner-room');
    expect(voice.calls()[0]!.name).toBe('Room');
    // a call that answers; the mirrored value is already new when the answer and the event come
    let seenInEvent: string | null = null;
    k.bus.on('voice.joined', () => { seenInEvent = voice.channelId; });
    expect(await voice.join('room-1')).toBe(true);
    expect(voice.channelId).toBe('room-1');
    await until(() => (got['voice.joined'] ?? []).length > 0);
    expect(seenInEvent).toBe('room-1');
    // the output: frames read from the core's source on demand
    let n = 0;
    voice.setOutput({ nextFrame: () => (n++ === 0 ? Buffer.from([7, 8, 9]) : null) });
    await new Promise((r) => setTimeout(r, 100));
    (k.bus as unknown as { emit(n: string, p: unknown): void }).emit('test.ping', {});
    await until(() => (got['voice.audio'] ?? []).length > 0);
    expect(got['test.frame']![0]).toEqual({ bytes: 3, first: 7 });
    const audio = got['voice.audio']![0] as { samples: Float32Array; at: number };
    expect([...audio.samples]).toEqual([0.5, -0.5]);
    // its time on the core's clock: a moment ago
    expect(performance.now() - audio.at).toBeGreaterThanOrEqual(0);
    expect(performance.now() - audio.at).toBeLessThan(1000);
    // a command run in the core
    await until(() => (got['test.exec'] ?? []).length > 0);
    expect(got['test.exec']![0]).toEqual({ code: 0, lines: ['hi there'], listed: true });
    voice.leave();
    await until(() => (got['voice.left'] ?? []).length > 0);
    expect(voice.channelId).toBeNull();
    await k.stop();
  }, 30_000);

  it('a process that stopped is started again, each time it does; what it was in is told, and calls to it fail meanwhile', async () => {
    const k = new Kernel({ config: {}, dataRoot: mkdtempSync(join(tmpdir(), 'remote-')) });
    const lost: unknown[] = [];
    const m = remote();
    (m as unknown as { o: RemoteModuleOptions }).o = { ...(m as unknown as { o: RemoteModuleOptions }).o, restartMs: 50, onLost: (_ctx, was) => void lost.push(was('voice', 'channelId')) };
    k.add(m);
    await k.start();
    const voice = k.services.get('voice');
    const die = () => (k.bus as unknown as { emit(n: string, p: unknown): void }).emit('test.die', {});
    for (let i = 1; i <= 2; i++) {
      await voice.join('room-1');
      die();
      await until(() => lost.length === i);
      expect(voice.calls()).toBeNull();
      await expect(voice.join('room-1')).rejects.toThrow(/not running|stopped/);
      voice.leave(); // nothing happens
      await until(() => voice.calls() !== null, 10_000);
      expect(voice.channelId).toBeNull();
    }
    expect(lost).toEqual(['room-1', 'room-1']);
    await k.stop();
  }, 40_000);

  it('a module that cannot start: the start says why', async () => {
    const k = new Kernel({ config: { fake: { fail: true } }, dataRoot: mkdtempSync(join(tmpdir(), 'remote-')) });
    k.add(remote());
    await k.start();
    expect(k.status()[0]).toMatchObject({ state: 'failed', why: expect.stringMatching(/told to fail/) });
    await k.stop();
  }, 30_000);
});
