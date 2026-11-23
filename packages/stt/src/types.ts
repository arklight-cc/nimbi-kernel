/**
 * Speech recognition plug (one whole utterance at a time).
 */
export interface SttProvider {
  readonly name: string;
  transcribe(req: SttRequest): Promise<SttResult>;
}

export type SttRequest = {
  /** WAV file contents (16-bit PCM). */
  wav: Buffer;
  signal?: AbortSignal;
};
export type SttResult = { text: string };

/** Speech recognition that can give partial results while the person speaks. */
export interface SttStreamProvider {
  readonly supportsStreaming: boolean;
  openStream(): SttStreamSession;
}

export interface SttStreamSession {
  /** Passes more audio. Returns the result so far (partial). */
  write(samples: Float32Array, sampleRate: number): string;
  /** End of the utterance. Returns the final result. */
  finish(): string;
}

export type SttErrorKind = 'unavailable' | 'auth' | 'rate_limited' | 'config' | 'bad_response';
export class SttError extends Error {
  constructor(
    readonly kind: SttErrorKind,
    message: string,
    readonly provider: string,
  ) {
    super(message);
    this.name = 'SttError';
  }
}
