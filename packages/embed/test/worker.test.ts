import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cosine, EmbedWorker, normalize } from '../src/index.ts';

// Real models are large, so this runs only on a PC that already downloaded one (skipped in CI)
const haveBge = existsSync(join('data', 'models', 'embed', 'Xenova', 'bge-m3', 'onnx', 'model_quantized.onnx'));

describe('embedding child process', () => {
  it('rejects an unknown model name clearly', async () => {
    await expect(EmbedWorker.start('no-such-model')).rejects.toThrow('unknown embedding model');
  });

  it('cosine of length-1 vectors', () => {
    const v = normalize(Float32Array.from([3, 4]));
    expect(cosine(v, v)).toBeCloseTo(1, 6);
  });

  it.skipIf(!haveBge)(
    'real: the main thread never stops while it computes (call audio does not break up)',
    async () => {
      const e = await EmbedWorker.start('bge-m3', { device: 'cpu', threads: 2 });
      try {
        const text = 'Yesterday I played Splatoon with a friend and lost the last match in a comeback. I practised until night out of spite.';
        await e.embed([text], 'query'); // warm-up
        let last = performance.now();
        let maxGap = 0;
        const t = setInterval(() => {
          const now = performance.now();
          maxGap = Math.max(maxGap, now - last);
          last = now;
        }, 5);
        const [one] = await e.embed([text], 'query');
        for (let i = 0; i < 10; i++) await e.embed([text], 'query');
        await e.embed(Array(8).fill(text), 'doc');
        clearInterval(t);
        expect(one!.length).toBe(1024);
        // Computing on the same thread stalls about 80 ms. Windows timers are coarse (about 16 ms), so allow 50 ms
        expect(maxGap).toBeLessThan(50);
      } finally {
        await e.dispose();
      }
    },
    120_000,
  );
});
