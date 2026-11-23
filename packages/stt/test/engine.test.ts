import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSection } from '@arklight/nimbi-kernel';
import { MODELS, modelDir, sttConfigSchema, SttEngine, to16k, wavToMono } from '../src/index.ts';

const sherpa = (model: string) => ({ adapter: 'sherpa', model });
const cfg = (stt: Record<string, unknown>) => parseSection(sttConfigSchema, stt, 'stt');

describe('speech recognition for conversation (worker thread)', () => {
  it('says what is missing from the config', () => {
    expect(() => SttEngine.start(cfg({}))).toThrow(/stt\.fast is not set/);
    expect(() => SttEngine.start(cfg({ fast: 'a', providers: { a: sherpa('sense-voice') } }))).toThrow(/stt\.accurate is not set/);
    expect(() => SttEngine.start(cfg({ fast: 'a', accurate: 'ghost', providers: { a: sherpa('sense-voice') } }))).toThrow(/stt\.providers\.ghost/);
  });

  it('rejects cloud endpoints and streaming-only models', () => {
    const providers = { a: sherpa('sense-voice'), cloud: { adapter: 'openai-transcribe' }, s: sherpa('nemotron-3.5-160ms') };
    expect(() => SttEngine.start(cfg({ fast: 'cloud', accurate: 'a', providers }))).toThrow(/local per-utterance model/);
    expect(() => SttEngine.start(cfg({ fast: 'a', accurate: 's', providers }))).toThrow(/local per-utterance model/);
  });

  it('notices a missing model inside the worker and explains how to install it', async () => {
    // Runs without models, so CI (Windows included) checks that the worker itself starts
    const missing = { adapter: 'sherpa', model: 'sense-voice', options: { dir: join('data', 'no-such-dir') } };
    await expect(SttEngine.start(cfg({ fast: 'f', accurate: 'f', providers: { f: missing } }))).rejects.toThrow(/pnpm stt:models sense-voice/);
  }, 30_000);

  const have = (name: string) => MODELS[name]!.files.every((f) => existsSync(join(modelDir(name), f)));
  const sample = join(modelDir('reazonspeech-k2-v2'), 'test_wavs', '1.wav');

  // With real models. Runs only on a PC that has them. The sample is Japanese, so the models are Japanese ones
  it.skipIf(!have('sense-voice') || !have('parakeet-ja') || !existsSync(sample))(
    'real: fast and accurate stages run in the worker and the main thread never stalls',
    async () => {
      const engine = await SttEngine.start(cfg({ fast: 'f', accurate: 'a', providers: { f: { ...sherpa('sense-voice'), language: 'ja' }, a: sherpa('parakeet-ja') } }));
      try {
        const mono = wavToMono(readFileSync(sample));
        const samples = to16k(mono.samples, mono.sampleRate);

        // While the work is pending, a 20 ms timer on the main thread keeps running
        const gaps: number[] = [];
        let last = performance.now();
        const timer = setInterval(() => {
          const now = performance.now();
          gaps.push(now - last);
          last = now;
        }, 20);
        const pending = engine.partial(samples.subarray(0, 16000 * 3));
        expect(engine.busy).toBe(true);
        const [early, full] = await Promise.all([pending, engine.final(samples)]);
        clearInterval(timer);

        expect(engine.busy).toBe(false);
        expect(early.text).toContain('気象庁');
        expect(full.text).toContain('呼びかけています');
        expect(full.text.length).toBeGreaterThan(early.text.length);
        expect(gaps.length).toBeGreaterThan(3);
        expect(Math.max(...gaps)).toBeLessThan(80); // the main thread does not freeze during hundreds of ms of work
      } finally {
        await engine.close();
      }
    },
    120_000,
  );
});
