/** The only type the rest of nimbi knows. It does not know which speech engine is behind it. */
export interface TtsProvider {
  readonly name: string;
  /** Synthesizes one sentence. Always returns 48 kHz stereo 16-bit (ready for Discord). */
  synth(req: TtsRequest): Promise<TtsClip>;
  /** Available voices. */
  listVoices(signal?: AbortSignal): Promise<TtsVoice[]>;
}

export type TtsRequest = {
  text: string;
  style?: Partial<TtsStyle>;
  /** Performance move (tease, deflate, ...). When the config maps it in voices, that voice (style) reads it. */
  move?: string;
  /** A different voice (style) for this sentence only. Wins over move. Omitted: the configured voice. */
  voice?: string;
  signal?: AbortSignal;
};

/**
 * How to perform a sentence. Expressed relative to a baseline so it means the same on every engine.
 * Engines may ignore items they do not support.
 */
export type TtsStyle = {
  /** Speed. 1.0 is normal. */
  speed: number;
  /** Pitch. 0 is normal. Up to about ±0.15. */
  pitch: number;
  /** Intonation strength. 1.0 is normal. */
  intonation: number;
  /** Pacing dynamics. 1.0 is normal. Ignored by engines without it. */
  dynamics: number;
  /** Volume. 1.0 is normal. */
  volume: number;
  /** Silence before the sentence. */
  prePauseMs: number;
};

export const DEFAULT_STYLE: TtsStyle = { speed: 1, pitch: 0, intonation: 1, dynamics: 1, volume: 1, prePauseMs: 0 };

export type TtsClip = { pcm48kStereo: Buffer; durationMs: number };
export type TtsVoice = { id: string; name: string };

export type TtsErrorKind = 'unavailable' | 'config' | 'bad_response';
export class TtsError extends Error {
  constructor(
    readonly kind: TtsErrorKind,
    message: string,
    readonly provider: string,
  ) {
    super(message);
    this.name = 'TtsError';
  }
}
