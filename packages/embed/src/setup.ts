/**
 * Decides on first use whether embeddings run faster on the GPU or the CPU, by measuring.
 * Speed = time for one search + how much it delays speech synthesis (AivisSpeech) running at the same time.
 * The GPU can compete with speech synthesis, so search time alone does not decide. The result is saved
 * under data/ and reused from then on.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { EmbedWorker, type TextEmbedder } from './client.ts';
import type { EmbedConfig } from './config.ts';
import { EmbedError } from './embedder.ts';

/** The part of speech synthesis used here. */
export type SynthLike = { synth(req: { text: string }): Promise<unknown> };

/**
 * Text used while measuring. Pass text in the character's language: synthesis time depends on it.
 * The defaults are English.
 */
export type MeasureTexts = { query: string; line: string };
export const DEFAULT_MEASURE_TEXTS: MeasureTexts = {
  query: 'how did that go? / been playing Minecraft all week',
  line: 'Hey, listen to this for a second.',
};

export type DeviceMeasure = {
  device: 'gpu' | 'cpu';
  /** Where it actually ran ('dml' / 'cuda' / 'cpu'). */
  actual?: string;
  /** Time for one search (ms, median). */
  searchMs?: number;
  /** Delay to speech synthesis when one search runs alongside (ms). Missing when synthesis was not reachable. */
  ttsDelayMs?: number;
  /** Why it could not run. */
  error?: string;
};

export type DeviceChoiceFile = {
  model: string;
  platform: string;
  threads: number;
  device: 'gpu' | 'cpu';
  measuredAt: string;
  /** Whether the delay to speech synthesis was measured too. */
  withTts: boolean;
  results: DeviceMeasure[];
};

/** Score for comparing (smaller is faster). Synthesis never gets faster, so a negative delay counts as 0. */
export function deviceScore(m: DeviceMeasure): number {
  if (m.error || m.searchMs === undefined) return Infinity;
  return m.searchMs + Math.max(0, m.ttsDelayMs ?? 0);
}

/** Picks the faster one. When neither ran, the CPU (a CPU failure shows up when loading). */
export function pickDevice(results: DeviceMeasure[]): 'gpu' | 'cpu' {
  const ok = results.filter((r) => Number.isFinite(deviceScore(r)));
  if (!ok.length) return 'cpu';
  return ok.reduce((a, b) => (deviceScore(b) < deviceScore(a) ? b : a)).device;
}

/** Reads the saved choice. Returns null (measure again) when the model, OS or core count differ. */
export function readChoice(path: string, want: { model: string; threads: number }): DeviceChoiceFile | null {
  if (!existsSync(path)) return null;
  try {
    const c = JSON.parse(readFileSync(path, 'utf8')) as DeviceChoiceFile;
    if (c.model !== want.model || c.platform !== process.platform || c.threads !== want.threads) return null;
    if (c.device !== 'gpu' && c.device !== 'cpu') return null;
    return c;
  } catch {
    return null;
  }
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

/** Time for one sentence of synthesis on its own (ms). null when not reachable. */
export async function measureTtsAlone(tts: SynthLike, line = DEFAULT_MEASURE_TEXTS.line): Promise<number | null> {
  try {
    await tts.synth({ text: line }); // the first run includes loading, so it is dropped
    const xs: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      await tts.synth({ text: line });
      xs.push(performance.now() - t0);
    }
    return median(xs);
  } catch {
    return null;
  }
}

/** Loads on one device and measures. */
export async function measureDevice(
  model: string,
  device: 'gpu' | 'cpu',
  opts: { threads: number; cacheDir?: string; tts?: SynthLike; ttsAloneMs?: number | null; texts?: MeasureTexts },
): Promise<DeviceMeasure> {
  const texts = opts.texts ?? DEFAULT_MEASURE_TEXTS;
  let e: TextEmbedder;
  try {
    e = await EmbedWorker.start(model, { device, threads: opts.threads, cacheDir: opts.cacheDir });
  } catch (err) {
    return { device, error: err instanceof Error ? err.message.split('\n')[0]! : String(err) };
  }
  try {
    for (let i = 0; i < 3; i++) await e.embed([texts.query], 'query'); // warm-up (the GPU is slow the first few times)
    const xs: number[] = [];
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      await e.embed([texts.query], 'query');
      xs.push(performance.now() - t0);
    }
    const m: DeviceMeasure = { device, actual: e.device, searchMs: median(xs) };
    if (opts.tts && opts.ttsAloneMs) {
      // Real use: one search per reply, around the time speech is synthesized
      const ys: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        await Promise.all([opts.tts.synth({ text: texts.line }), e.embed([texts.query], 'query')]);
        ys.push(performance.now() - t0);
      }
      m.ttsDelayMs = median(ys) - opts.ttsAloneMs;
    }
    return m;
  } catch (err) {
    return { device, error: err instanceof Error ? err.message.split('\n')[0]! : String(err) };
  } finally {
    await e.dispose();
  }
}

/** Measures on both GPU and CPU and saves the faster one. */
export async function chooseDevice(
  model: string,
  opts: { threads: number; choicePath: string; cacheDir?: string; tts?: SynthLike; texts?: MeasureTexts; log?: (s: string) => void },
): Promise<DeviceChoiceFile> {
  const log = opts.log ?? (() => {});
  const ttsAloneMs = opts.tts ? await measureTtsAlone(opts.tts, opts.texts?.line) : null;
  log(ttsAloneMs ? `speech synthesis alone: ${Math.round(ttsAloneMs)} ms per sentence` : 'speech synthesis is not reachable, so only search time is compared (start AivisSpeech and run pnpm embed:setup to measure again)');
  const results: DeviceMeasure[] = [];
  for (const device of ['gpu', 'cpu'] as const) {
    log(`measuring on ${device === 'gpu' ? 'the GPU' : `the CPU (${opts.threads} cores)`}... (the first run downloads the model)`);
    const m = await measureDevice(model, device, { threads: opts.threads, cacheDir: opts.cacheDir, tts: opts.tts, ttsAloneMs, texts: opts.texts });
    log(`  ${describeMeasure(m)}`);
    results.push(m);
  }
  const choice: DeviceChoiceFile = {
    model,
    platform: process.platform,
    threads: opts.threads,
    device: pickDevice(results),
    measuredAt: new Date().toISOString(),
    withTts: ttsAloneMs !== null,
    results,
  };
  mkdirSync(dirname(opts.choicePath), { recursive: true });
  writeFileSync(opts.choicePath, JSON.stringify(choice, null, 2) + '\n');
  log(`-> using the ${choice.device === 'gpu' ? 'GPU' : 'CPU'} (saved to ${opts.choicePath})`);
  return choice;
}

export function describeMeasure(m: DeviceMeasure): string {
  if (m.error) return `${m.device}: cannot run (${m.error})`;
  const sign = (x: number) => `${x >= 0 ? '+' : ''}${Math.round(x)} ms`;
  return `${m.device} (${m.actual}): one search ${Math.round(m.searchMs!)} ms${m.ttsDelayMs !== undefined ? `, synthesis delay ${sign(m.ttsDelayMs)}` : ''}`;
}

/**
 * Loads the embedding model as configured. With auto and no saved choice, measures here (first time only).
 * When the saved choice is the GPU but the GPU no longer works, runs on the CPU. Computing happens in a
 * child process (never stops call audio, no onnxruntime clash with speech recognition).
 */
export async function loadEmbedder(
  s: EmbedConfig & { cacheDir?: string },
  opts: { tts?: SynthLike; texts?: MeasureTexts; log?: (s: string) => void } = {},
): Promise<TextEmbedder> {
  const log = opts.log ?? (() => {});
  let device: 'gpu' | 'cpu';
  if (s.device !== 'auto') {
    device = s.device;
  } else {
    const saved = readChoice(s.choicePath, { model: s.model, threads: s.threads });
    if (saved) {
      device = saved.device;
    } else {
      log('measuring whether the memory search model runs faster on the GPU or the CPU (first time only, 1 to 2 minutes)');
      device = (await chooseDevice(s.model, { threads: s.threads, choicePath: s.choicePath, cacheDir: s.cacheDir, tts: opts.tts, texts: opts.texts, log })).device;
    }
  }
  if (device === 'gpu') {
    try {
      return await EmbedWorker.start(s.model, { device: 'gpu', cacheDir: s.cacheDir });
    } catch (err) {
      if (s.device === 'gpu') throw err;
      log(`cannot run on the GPU, using the CPU: ${err instanceof EmbedError || err instanceof Error ? err.message : String(err)}`);
    }
  }
  return EmbedWorker.start(s.model, { device: 'cpu', threads: s.threads, cacheDir: s.cacheDir });
}
