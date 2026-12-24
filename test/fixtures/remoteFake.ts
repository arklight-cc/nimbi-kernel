// A module for remote.test.ts, run in a process of its own: a voice service with values to mirror, calls,
// an output it reads, events out (one with a time), an event in, and a command run in the core.
import type { ModuleContext, NimbiModule } from '../../src/index.ts';

export function makeFake(): NimbiModule {
  let channel: string | null = null;
  let source: { nextFrame(): unknown } | null = null;
  return {
    id: 'fake',
    provides: ['voice'],
    async start(ctx: ModuleContext) {
      if ((ctx.config as { fail?: boolean } | undefined)?.fail) throw new Error('told to fail');
      ctx.services.provide('voice', {
        get channelId() {
          return channel;
        },
        ownerChannel: () => 'owner-room',
        calls: () => [{ channelId: 'owner-room', name: 'Room', people: [] }],
        join: async (id: string) => {
          channel = id;
          ctx.bus.emit('voice.joined', { channelId: id, rejoin: false });
          return true;
        },
        leave: () => {
          const was = channel;
          channel = null;
          if (was) ctx.bus.emit('voice.left', { channelId: was, reason: 'asked' });
        },
        setOutput: (s: { nextFrame(): unknown }) => {
          source = s;
        },
      } as never);
      const bus = ctx.bus as unknown as { on(n: string, f: (p: unknown) => void): void; emit(n: string, p: unknown): void };
      bus.on('test.ping', async () => {
        const f = (await source?.nextFrame()) as Buffer | null;
        bus.emit('test.frame', { bytes: f ? f.length : -1, first: f ? f[0] : -1 });
        bus.emit('voice.audio', { samples: new Float32Array([0.5, -0.5]), at: performance.now() });
      });
      bus.on('test.die', () => process.exit(7));
      bus.on('kernel.started', async () => {
        const lines: string[] = [];
        const code = await ctx.commands.exec('echo hi there', { permissions: new Set(['observe']) } as never, { out: (l) => lines.push(l), err: (l) => lines.push(`!${l}`) });
        bus.emit('test.exec', { code, lines, listed: ctx.commands.list().some((c) => c.name === 'echo') });
      });
      ctx.log.info('fake up');
    },
    async stop() {},
  };
}
