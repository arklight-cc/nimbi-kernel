/**
 * The shapes of the standard services and their events (docs/DESIGN.md §3.2). Types only, no code:
 * like Linux's headers, they are the agreement between the modules that provide a service and the
 * ones that use it, so either side can be replaced without touching the other.
 *
 * Services and events for stt, tts, llm and embed move here before the character is ported (step 5).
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
