import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import type { SttProviderConfig } from './config.ts';
import { MODELS, modelDir, type ModelSpec } from './models.ts';
import { SttError, type SttProvider, type SttRequest, type SttResult, type SttStreamProvider, type SttStreamSession } from './types.ts';
import { STT_RATE, tidyCjk, to16k, wavToMono } from './wav.ts';

// sherpa-onnx has native parts, so it is loaded only when first used
let lib: any;
const sherpa = () => (lib ??= createRequire(import.meta.url)('sherpa-onnx-node'));

/** How the voice sounded (only SenseVoice gives this). emotion: HAPPY, SAD, ANGRY, NEUTRAL, ... event: Speech, Laughter, Cough, BGM, ... */
export type SttTags = { emotion?: string; event?: string };
/** "<|HAPPY|>" -> "HAPPY". Empty or unknown shapes give undefined. */
const tag = (v: unknown): string | undefined => {
  const m = String(v ?? '').match(/^<\|([A-Za-z_]+)\|>$/) ?? String(v ?? '').match(/^([A-Za-z_]+)$/);
  return m?.[1] || undefined;
};

/**
 * Speech recognition on this PC only, with sherpa-onnx. No Python, no GPU needed.
 * Set model in the config to a name from models.ts.
 */
export class SherpaProvider implements SttProvider, SttStreamProvider {
  readonly spec: ModelSpec;
  private readonly dir: string;
  private readonly threads: number;
  private recognizer: any;

  constructor(
    readonly name: string,
    private readonly cfg: SttProviderConfig,
  ) {
    const spec = MODELS[cfg.model];
    if (!spec) {
      throw new SttError('config', `stt.providers.${name}.model = "${cfg.model}" is not in the list (available: ${Object.keys(MODELS).join(', ')})`, name);
    }
    this.spec = spec;
    this.dir = typeof cfg.options.dir === 'string' ? cfg.options.dir : modelDir(cfg.model);
    this.threads = typeof cfg.options.threads === 'number' ? cfg.options.threads : Math.min(4, availableParallelism());
  }

  get supportsStreaming(): boolean {
    return this.spec.kind === 'online';
  }

  /** Loads the model (only the first call takes time). */
  load(): void {
    if (this.recognizer) return;
    const missing = this.spec.files.filter((f) => !existsSync(join(this.dir, f)));
    if (missing.length) {
      throw new SttError('config', `model files are missing (${this.dir}). Run \`pnpm stt:models ${this.cfg.model}\` first`, this.name);
    }
    const modelConfig = { numThreads: this.threads, provider: 'cpu', debug: 0, ...this.spec.config(this.dir, this.cfg.language) };
    const featConfig = { sampleRate: 16000, featureDim: 80 };
    try {
      this.recognizer =
        this.spec.kind === 'offline'
          ? new (sherpa().OfflineRecognizer)({ featConfig, modelConfig })
          : new (sherpa().OnlineRecognizer)({ featConfig, modelConfig, decodingMethod: 'greedy_search', enableEndpoint: 0 });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/Cannot find module|MODULE_NOT_FOUND/.test(msg)) {
        // Happens after git pull without reinstalling
        throw new SttError('config', 'the speech recognition library (sherpa-onnx-node) is not installed. Run `pnpm install` and try again', this.name);
      }
      throw new SttError('unavailable', `could not load the model: ${msg.split('\n')[0]}`, this.name);
    }
  }

  async transcribe(req: SttRequest): Promise<SttResult> {
    const { sampleRate, samples } = wavToMono(req.wav);
    if (this.spec.kind === 'online') {
      const s = this.openStream();
      s.write(samples, sampleRate);
      return { text: s.finish() };
    }
    return { text: this.transcribeSamples(samples, sampleRate) };
  }

  /**
   * Transcribes audio at hand right away (per-utterance models).
   * Passing "the audio so far" repeatedly while the person speaks gives partial results.
   */
  transcribeSamples(samples: Float32Array, sampleRate: number): string {
    return this.recognizeSamples(samples, sampleRate).text;
  }

  /**
   * Text plus how the voice sounded (2026-11-19). SenseVoice also gives emotion (HAPPY, ANGRY, ...) and
   * sound events (Laughter, Cough, ...). Other models give undefined.
   */
  recognizeSamples(samples: Float32Array, sampleRate: number): SttTags & { text: string } {
    if (this.spec.kind !== 'offline') {
      throw new SttError('config', `${this.cfg.model} is a streaming model. Use openStream`, this.name);
    }
    this.load();
    const stream = this.recognizer.createStream();
    stream.acceptWaveform({ sampleRate: STT_RATE, samples: to16k(samples, sampleRate) });
    this.recognizer.decode(stream);
    const r = this.recognizer.getResult(stream) as { text?: string; emotion?: string; event?: string };
    return { text: tidyCjk(String(r.text ?? '')), emotion: tag(r.emotion), event: tag(r.event) };
  }

  openStream(): SttStreamSession {
    if (this.spec.kind !== 'online') {
      throw new SttError('config', `${this.cfg.model} cannot give partial results`, this.name);
    }
    this.load();
    const r = this.recognizer;
    const stream = r.createStream();
    const text = () => tidyCjk(String(r.getResult(stream).text ?? ''));
    return {
      write(samples, sampleRate) {
        // Always pass 16 kHz (the library crashes when the rate changes mid-stream)
        stream.acceptWaveform({ sampleRate: STT_RATE, samples: to16k(samples, sampleRate) });
        while (r.isReady(stream)) r.decode(stream);
        return text();
      },
      finish() {
        // Pad with silence at the end so everything buffered comes out
        stream.acceptWaveform({ sampleRate: STT_RATE, samples: new Float32Array(STT_RATE * 0.8) });
        stream.inputFinished();
        while (r.isReady(stream)) r.decode(stream);
        return text();
      },
    };
  }
}
