import type { TtsJitterConfig } from './config.ts';
import { DEFAULT_STYLE, type TtsClip, type TtsProvider, type TtsRequest } from './types.ts';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * A wrapper that slightly varies speed, pitch and intonation on every synthesis,
 * so the same sentence never sounds exactly the same.
 * It varies around the requested performance (teasing faster, deflating slower, ...).
 */
export class JitterTts implements TtsProvider {
  readonly name: string;

  constructor(
    private readonly inner: TtsProvider,
    private readonly amount: TtsJitterConfig,
    /** A random number in [0, 1). Tests pass fixed values. */
    private readonly random: () => number = Math.random,
  ) {
    this.name = inner.name;
  }

  listVoices: TtsProvider['listVoices'] = (signal) => this.inner.listVoices(signal);

  synth(req: TtsRequest): Promise<TtsClip> {
    const base = { ...DEFAULT_STYLE, ...req.style };
    const wobble = (amp: number) => (amp > 0 ? (this.random() * 2 - 1) * amp : 0);
    return this.inner.synth({
      ...req,
      style: {
        ...base,
        speed: clamp(base.speed + wobble(this.amount.speed), 0.5, 2),
        pitch: clamp(base.pitch + wobble(this.amount.pitch), -0.15, 0.15),
        intonation: clamp(base.intonation + wobble(this.amount.intonation), 0, 2),
        dynamics: clamp(base.dynamics + wobble(this.amount.dynamics), 0, 2),
      },
    });
  }
}
