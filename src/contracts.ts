/**
 * The shapes of the standard services and their events (docs/DESIGN.md §3.2). Types only, no code:
 * like Linux's headers, they are the agreement between the modules that provide a service and the
 * ones that use it, so either side can be replaced without touching the other.
 *
 * Errors: a provider that fails throws an Error with `kind` (the *ErrorKind below) and `provider` (its name).
 */

// ---------- voice: a voice call (Discord, or another place) ----------

/** Where outgoing audio comes from: 48 kHz stereo 16-bit, 20 ms (3840 bytes) per frame. null = nothing to play. */
export interface FrameSource {
  nextFrame(): Buffer | null;
}

export interface VoiceService {
  /** The call it is in, or null. */
  readonly channelId: string | null;
  /** The call the owner is in (as far as the driver knows), or null. */
  ownerChannel(): string | null;
  /** Joins a call (moving from the current one). Resolves false when it did not join (voice turned off, failed). */
  join(channelId: string): Promise<boolean>;
  leave(): void;
  /** Sets what is played. Kept across reconnects. */
  setOutput(source: FrameSource): void;
}

export type VoiceLeaveReason = 'asked' | 'removed';

export interface VoiceEvents {
  /** The owner's voice, 16 kHz mono in -1..1, one packet (about 20 ms) at a time. at: performance.now(). */
  'voice.audio': { samples: Float32Array; at: number };
  /** Joined a call, or came back after a reconnect (rejoin: true). */
  'voice.joined': { channelId: string; rejoin: boolean };
  'voice.left': { channelId: string; reason: VoiceLeaveReason };
  /** Someone moved this bot to another call. */
  'voice.moved': { from: string; to: string };
  /** The owner joined, left or moved between calls (null = not in a call). */
  'voice.owner': { from: string | null; to: string | null };
}

// ---------- text: messages (Discord DMs and channels, or another place) ----------

export type TextPlace =
  | { kind: 'dm' }
  | { kind: 'channel'; channelId: string; name: string };

export interface TextService {
  /** Longest text one send takes; longer text is cut. */
  readonly maxLength: number;
  /** Sends to a place. { kind: 'dm' } is a direct message to the owner. */
  send(place: TextPlace, text: string): Promise<void>;
  /** Shows "typing..." in a place for a few seconds. */
  typing(place: TextPlace): Promise<void>;
  /** Reacts to a message with an emoji. */
  react(messageId: string, place: TextPlace, emoji: string): Promise<void>;
}

export interface TextEvents {
  /**
   * A message from the owner. In a channel, mentioned says whether it named this bot (the name is
   * already removed from text; a message that was only the name has empty text).
   */
  'text.message': { id: string; place: TextPlace; text: string; mentioned: boolean };
  /** The owner started typing. */
  'text.typing': { place: TextPlace };
}

// ---------- turn: end-of-turn detection ----------

export interface TurnService {
  /** How likely the speaker has finished (0 to 1). audio: 16 kHz mono, from the start of the utterance. */
  complete(audio: Float32Array): Promise<number>;
}

// ---------- stt: speech recognition ----------

/** What one recognition returns. emotion and event come from models that tell them (SenseVoice). */
export type SttOutcome = { text: string; ms: number; emotion?: string; event?: string };

export type SttErrorKind = 'unavailable' | 'auth' | 'rate_limited' | 'config' | 'bad_response';

export interface SttService {
  /** Whether the fast stage is computing; skip the next partial request when it is. */
  readonly busy: boolean;
  /** The fast stage, run again and again while the person speaks. samples: 16 kHz mono. */
  partial(samples16k: Float32Array): Promise<SttOutcome>;
  /** The accurate stage, run once after the person finishes. */
  final(samples16k: Float32Array): Promise<SttOutcome>;
}

// ---------- tts: speech synthesis ----------

/**
 * How to perform a sentence, relative to a baseline so it means the same on every engine.
 * Engines may ignore items they do not support.
 */
export type TtsStyle = {
  /** Speed. 1.0 is normal. */
  speed: number;
  /** Pitch. 0 is normal. Up to about +-0.15. */
  pitch: number;
  /** Intonation strength. 1.0 is normal. */
  intonation: number;
  /** Pacing dynamics. 1.0 is normal. */
  dynamics: number;
  /** Volume. 1.0 is normal. */
  volume: number;
  /** Silence before the sentence. */
  prePauseMs: number;
};

export type TtsRequest = {
  text: string;
  style?: Partial<TtsStyle>;
  /** Performance move (tease, deflate, ...). When the config maps it to a voice, that voice reads it. */
  move?: string;
  /** A different voice for this sentence only. Wins over move. Omitted: the configured voice. */
  voice?: string;
  signal?: AbortSignal;
};

/** 48 kHz stereo 16-bit, ready to play. */
export type TtsClip = { pcm48kStereo: Buffer; durationMs: number };
export type TtsVoice = { id: string; name: string };
export type TtsErrorKind = 'unavailable' | 'config' | 'bad_response';

export interface TtsService {
  readonly name: string;
  /** Synthesizes one sentence. */
  synth(req: TtsRequest): Promise<TtsClip>;
  listVoices(signal?: AbortSignal): Promise<TtsVoice[]>;
}

// ---------- llm: language models ----------

export type LlmMessage = { role: 'user' | 'assistant'; text: string };

export type LlmRequest = {
  /** stable=true marks text that rarely changes. Stable parts go first (prompt caching). */
  system: { text: string; stable: boolean }[];
  messages: LlmMessage[];
  maxOutputTokens: number;
  signal?: AbortSignal;
};

export type LlmJsonRequest<T> = LlmRequest & {
  schemaName: string;
  schema: Record<string, unknown>;
  /** When it throws, the request is retried once. */
  validate?: (value: unknown) => T;
};

export type LlmErrorKind =
  | 'refused' // the model refused to answer
  | 'rate_limited'
  | 'unavailable' // endpoint down, not running, or timed out
  | 'auth' // API key missing or wrong
  | 'config' // missing settings (no model, ...)
  | 'bad_response'; // unexpected format

/** One model endpoint. */
export interface LlmProvider {
  readonly name: string;
  /** Generates spoken text. Yields text fragments in order. */
  stream(req: LlmRequest): AsyncIterable<string>;
  /** Background extraction. Returns JSON. */
  json<T = unknown>(req: LlmJsonRequest<T>): Promise<T>;
  /** Model names available at the endpoint. */
  listModels(signal?: AbortSignal): Promise<string[]>;
}

/** dialogue: what the character says. extract: background work (memory, judgements). */
export type LlmRole = 'dialogue' | 'extract';

export interface LlmService {
  forRole(role: LlmRole): LlmProvider;
}

// ---------- embed: text embeddings ----------

export interface EmbedService {
  /** The model's name (stored vectors are only comparable within one model). */
  readonly model: string;
  /** query: what was said (the searching side). doc: what is stored. Vectors have length 1. */
  embed(texts: string[], kind: 'query' | 'doc'): Promise<Float32Array[]>;
}
