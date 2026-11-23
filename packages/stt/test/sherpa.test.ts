import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSection } from '@arklight/nimbi-kernel';
import { MODELS, modelDir, SherpaProvider, sttConfigSchema, SttRegistry, tidyCjk, to16k, wavToMono } from '../src/index.ts';

function makeWav(rate: number, channels: number, frames: number[][]): Buffer {
  const data = Buffer.alloc(frames.length * channels * 2);
  frames.forEach((f, i) => f.forEach((v, c) => data.writeInt16LE(v, (i * channels + c) * 2)));
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * channels * 2, 28);
  h.writeUInt16LE(channels * 2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const registry = (providers: Record<string, unknown>) => new SttRegistry(parseSection(sttConfigSchema, { providers }, 'stt'), {});

describe('reading audio', () => {
  it('averages stereo into mono in -1..1', () => {
    const { sampleRate, samples } = wavToMono(makeWav(48000, 2, [[16384, 0], [-32768, -32768], [100, 300]]));
    expect(sampleRate).toBe(48000);
    expect([...samples].map((v) => +v.toFixed(4))).toEqual([0.25, -1, +(200 / 32768).toFixed(4)]);
  });

  it('keeps mono as is and rejects non-WAV data', () => {
    expect(wavToMono(makeWav(16000, 1, [[32767]])).samples[0]).toBeCloseTo(1, 3);
    expect(() => wavToMono(Buffer.from('this is not a WAV'))).toThrow(/not a WAV file/);
  });
});

describe('16 kHz conversion and result cleanup', () => {
  it('averages 48 kHz in threes to a third of the length', () => {
    const out = to16k(new Float32Array([0.3, 0.6, 0.9, -0.3, -0.3, -0.3, 1]), 48000);
    expect([...out].map((v) => +v.toFixed(3))).toEqual([0.6, -0.3]);
  });

  it('returns 16 kHz as is and interpolates lower rates up', () => {
    const same = new Float32Array([0.1, 0.2]);
    expect(to16k(same, 16000)).toBe(same);
    const up = to16k(new Float32Array([0, 1, 0, -1]), 8000);
    expect([...up].map((v) => +v.toFixed(2))).toEqual([0, 0.5, 1, 0.5, 0, -0.5, -1, -1]);
  });

  it('removes spaces between CJK characters and keeps spaces between Latin words', () => {
    expect(tidyCjk('こ ん に ち は')).toBe('こんにちは');
    expect(tidyCjk(' ちょっと 待って 。')).toBe('ちょっと待って。');
    expect(tidyCjk('hello world')).toBe('hello world');
    expect(tidyCjk('それ は OK だ よ')).toBe('それはOKだよ');
  });
});

describe('model list', () => {
  it('every model has its files and config in place', () => {
    for (const [name, m] of Object.entries(MODELS)) {
      expect(m.files.length, name).toBeGreaterThan(0);
      expect(m.repo, name).toMatch(/^[\w.-]+\/[\w.-]+$/);
      const cfg = JSON.stringify(m.config('DIR', ''));
      // Files the config points at are among the downloaded files (folders match by prefix)
      for (const path of cfg.match(/DIR[\\/]+[^"]+/g) ?? []) {
        const rel = path.replace(/^DIR[\\/]+/, '').replace(/\\+/g, '/');
        expect(m.files.some((f) => f === rel || f.startsWith(`${rel}/`)), `${name}: ${rel}`).toBe(true);
      }
    }
  });

  it('has both streaming and per-utterance models', () => {
    const kinds = Object.values(MODELS).map((m) => m.kind);
    expect(kinds).toContain('online');
    expect(kinds).toContain('offline');
  });

  it('SenseVoice takes the configured language and auto-detects when it is empty', () => {
    const lang = (l: string) => (MODELS['sense-voice']!.config('DIR', l).senseVoice as { language: string }).language;
    expect(lang('ja')).toBe('ja');
    expect(lang('')).toBe('auto');
  });
});

describe('local speech recognition (sherpa)', () => {
  it('lists the available names for an unknown model', () => {
    expect(() => registry({ x: { adapter: 'sherpa', model: 'nope' } }).provider('x')).toThrow(/not in the list.*reazonspeech-k2-v2/);
  });

  it('explains how to install a missing model (found at load time)', async () => {
    const p = registry({ x: { adapter: 'sherpa', model: 'reazonspeech-k2-v2', options: { dir: join('data', 'no-such-dir') } } }).provider('x');
    await expect(p.transcribe({ wav: makeWav(16000, 1, [[0]]) })).rejects.toMatchObject({
      kind: 'config',
      message: expect.stringMatching(/pnpm stt:models reazonspeech-k2-v2/),
    });
  });

  it('refuses partial results from a model that cannot give them', () => {
    const p = registry({ x: { adapter: 'sherpa', model: 'reazonspeech-k2-v2' } }).provider('x') as SherpaProvider;
    expect(p.supportsStreaming).toBe(false);
    expect(() => p.openStream()).toThrow(/cannot give partial results/);
  });

  // Checks with real models. They run only on a PC that has the models (skipped in CI).
  // The sample is Japanese news audio shipped with the Japanese model, so the expected text is Japanese.
  const sample = join(modelDir('reazonspeech-k2-v2'), 'test_wavs', '1.wav');
  const have = (name: string) => MODELS[name]!.files.every((f) => existsSync(join(modelDir(name), f)));

  it.skipIf(!have('reazonspeech-k2-v2') || !existsSync(sample))('real: transcribes Japanese news audio', async () => {
    const p = registry({ x: { adapter: 'sherpa', model: 'reazonspeech-k2-v2' } }).provider('x');
    const { text } = await p.transcribe({ wav: readFileSync(sample) });
    expect(text).toContain('気象庁');
    // Reads 48 kHz stereo (the shape of Discord recordings) the same way
    const mono = wavToMono(readFileSync(sample));
    const stereo48k = makeWav(48000, 2, Array.from({ length: mono.samples.length * 3 }, (_, i) => {
      const v = Math.round(mono.samples[Math.floor(i / 3)]! * 32767);
      return [v, v];
    }));
    expect((await p.transcribe({ wav: stereo48k })).text).toContain('気象庁');
    expect(text).toContain('呼びかけています');
  }, 60_000);

  it.skipIf(!have('reazonspeech-k2-v2') || !existsSync(sample))('real: audio so far transcribes up to that point', () => {
    const p = registry({ x: { adapter: 'sherpa', model: 'reazonspeech-k2-v2' } }).provider('x') as SherpaProvider;
    const { sampleRate, samples } = wavToMono(readFileSync(sample));
    const early = p.transcribeSamples(samples.subarray(0, sampleRate * 2), sampleRate);
    const later = p.transcribeSamples(samples.subarray(0, sampleRate * 6), sampleRate);
    expect(early).toContain('気象庁');
    expect(later.length).toBeGreaterThan(early.length);
    expect(early).not.toContain('呼びかけています'); // not said yet
  }, 60_000);

  it.skipIf(!have('zipformer-multi-streaming') || !existsSync(sample))('real: partial results grow as audio streams in', () => {
    const p = registry({ x: { adapter: 'sherpa', model: 'zipformer-multi-streaming' } }).provider('x') as SherpaProvider;
    // Streamed at 48 kHz like Discord recordings (a bug was once missed by testing only at 16 kHz)
    const src = wavToMono(readFileSync(sample));
    const sampleRate = 48000;
    const samples = new Float32Array(src.samples.length * 3);
    for (let i = 0; i < samples.length; i++) samples[i] = src.samples[Math.floor(i / 3)]!;
    const s = p.openStream();
    const seen: string[] = [];
    const step = Math.round(sampleRate * 0.1);
    for (let i = 0; i < samples.length; i += step) {
      const cur = s.write(samples.subarray(i, i + step), sampleRate);
      if (cur !== seen.at(-1)) seen.push(cur);
    }
    const final = s.finish();
    expect(seen.length).toBeGreaterThan(5); // updated many times
    expect(seen.at(-1)!.length).toBeGreaterThan(seen[1]!.length);
    expect(final).toContain('呼びかけています');
  }, 60_000);
});
