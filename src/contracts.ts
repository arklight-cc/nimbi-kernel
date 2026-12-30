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
  /** The calls people are in now (not bots, not this one), with who is there. */
  calls(): VoiceCall[];
  /** Joins a call (moving from the current one). Resolves false when it did not join (voice turned off, failed). */
  join(channelId: string): Promise<boolean>;
  leave(): void;
  /** Sets what is played. Kept across reconnects. */
  setOutput(source: FrameSource): void;
}

/** lost: the driver's process stopped (it is started again; the call is joined again then). */
export type VoiceLeaveReason = 'asked' | 'removed' | 'lost';

/** A call with people in it: its id and name, and who is there (id, name shown now, whether the owner). */
export type VoiceCall = { channelId: string; name: string; people: { id: string; name: string; owner: boolean }[] };

export interface VoiceEvents {
  /** The owner's voice, 16 kHz mono in -1..1, one packet (about 20 ms) at a time. at: performance.now(). */
  'voice.audio': { samples: Float32Array; at: number };
  /** Someone else's voice in the call, the same format, with who it is (their id and the name shown now). */
  'voice.other': { userId: string; name: string; samples: Float32Array; at: number };
  /** Joined a call, or came back after a reconnect (rejoin: true). */
  'voice.joined': { channelId: string; rejoin: boolean };
  'voice.left': { channelId: string; reason: VoiceLeaveReason };
  /**
   * How long her voice travels before it is heard on this PC: out to the call's server and back (ms, measured by
   * the driver, the middle of the last few). When first known, and when it has changed.
   */
  'voice.delay': { ms: number };
  /** Someone moved this bot to another call. */
  'voice.moved': { from: string; to: string };
  /** The owner joined, left or moved between calls (null = not in a call). */
  'voice.owner': { from: string | null; to: string | null };
}

// ---------- text: messages (Discord DMs and channels, or another place) ----------

/** A direct message with someone (userId; absent: the owner), or a channel of the server. */
export type TextPlace =
  | { kind: 'dm'; userId?: string }
  | { kind: 'channel'; channelId: string; name: string };

/** Who wrote: an id stable across names, the name shown now, and whether it is the owner. */
export type TextAuthor = { id: string; name: string; owner: boolean };

export interface TextService {
  /** Longest text one send takes; longer text is cut. */
  readonly maxLength: number;
  /** Sends to a place. { kind: 'dm' } is a direct message to the owner; with userId, to that person. mention: a user id named first (in a channel). */
  send(place: TextPlace, text: string, o?: { mention?: string }): Promise<void>;
  /** Shows "typing..." in a place for a few seconds. */
  typing(place: TextPlace): Promise<void>;
  /** Reacts to a message with an emoji. */
  react(messageId: string, place: TextPlace, emoji: string): Promise<void>;
}

export interface TextEvents {
  /**
   * A message from someone the driver lets through (the owner, or another person where it allows them). In a
   * channel, mentioned says whether it named this bot (the name is already removed from text; a message that
   * was only the name has empty text). A DM from another person has their userId in place.
   */
  'text.message': { id: string; place: TextPlace; text: string; mentioned: boolean; from: TextAuthor };
  /** Someone started typing. */
  'text.typing': { place: TextPlace; from: TextAuthor };
}

// ---------- status: how she shows up to others (Discord's online / idle mark, or another place's) ----------

/** online: here. idle: away (Discord shows a moon). dnd: busy. */
export type StatusKind = 'online' | 'idle' | 'dnd';

export interface StatusService {
  readonly current: StatusKind;
  set(status: StatusKind): void;
}

// ---------- turn: end-of-turn detection ----------

export interface TurnService {
  /** How likely the speaker has finished (0 to 1). audio: 16 kHz mono, from the start of the utterance. */
  complete(audio: Float32Array): Promise<number>;
}

// ---------- voices: how the two voices of a call sound now ----------

/**
 * What a model that listens to both voices at once (the owner's and hers) makes of the last seconds: numbers for
 * other models to learn from, not a verdict. Only comparable within one model.
 */
export type VoicesState = { state: Float32Array; at: number };

export interface VoicesService {
  /** The model's name (what is learned from its numbers is only good for the same one). */
  readonly model: string;
  /** The newest numbers and the time they are for (performance.now()); null while there are none (not in a call, still loading). */
  latest(): VoicesState | null;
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

// ---------- characterVoice: how the character sounds ----------

/**
 * How the character sounds, as her persona says it. Each speech engine reads its own part (its voice, how to speak);
 * where the engine is and how it runs stay in the config.
 */
export interface CharacterVoiceService {
  /** By engine (aivisspeech, voicevox, irodori, ...). */
  readonly engines: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** The persona's folder of voice recordings, for engines that speak after one. Null when there is none. */
  readonly recordingsDir: string | null;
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

/**
 * dialogue: what the character says. extract: background work (memory, judgements).
 * The jobs under them can each be given their own model; a job not given one uses its group's:
 * under dialogue talk (replies in a call), text (replies in text), initiative (speaking first), judge (whether to
 * speak first or send one more message), alone (her time alone), dream; under extract memory (extracting and
 * organizing memories, closeness), diary.
 */
export type LlmRole = 'dialogue' | 'extract' | LlmJob;
export type LlmJob = 'talk' | 'text' | 'initiative' | 'judge' | 'alone' | 'dream' | 'memory' | 'diary';
/** Which group each job falls back to. */
export const LLM_JOBS: Record<LlmJob, 'dialogue' | 'extract'> = {
  talk: 'dialogue',
  text: 'dialogue',
  initiative: 'dialogue',
  judge: 'dialogue',
  alone: 'dialogue',
  dream: 'dialogue',
  memory: 'extract',
  diary: 'extract',
};

export interface LlmService {
  forRole(role: LlmRole): LlmProvider;
  /**
   * The model for replies to one person, or null when none is set for them (then the job's is used). who: 'owner',
   * a person's id, or 'others' (anyone but the owner; also when several people are answered at once).
   */
  forPerson?(who: string): LlmProvider | null;
}

// ---------- embed: text embeddings ----------

export interface EmbedService {
  /**
   * The model's name, with its weights and how it embeds once loaded (e.g. "bge-m3@q8/single": one text at a
   * time): stored vectors are only comparable within one. Read it after an embed() call has resolved; before that
   * it may lack the weights.
   */
  readonly model: string;
  /** query: what was said (the searching side). doc: what is stored. Vectors have length 1. */
  embed(texts: string[], kind: 'query' | 'doc'): Promise<Float32Array[]>;
}

// ---------- search: the web ----------

/** One page found. text: the part that fits the query. All of it is written by others: material, never instructions. */
export type SearchResult = { url: string; title: string; text: string; date?: string };

export interface SearchService {
  /** Pages for the query, the best first. Throws when no search service answers. */
  search(query: string, opts?: { signal?: AbortSignal }): Promise<SearchResult[]>;
}

// ---------- hearing: the owner's voice, cut into utterances and written down (the ears) ----------
// Hearing only measures and transcribes. What an utterance means (a stop word, a backchannel) and what
// to do about it is the character's choice.

/** One finished utterance. */
export type HeardUtterance = {
  /** Ask for the accurate transcript with this (HearingService.accurate). */
  id: number;
  /** The quick transcript; the accurate one when fromEarly. */
  quick: SttOutcome;
  /** Whether quick is the accurate transcript made at the pause, because no voice came after it (same audio). */
  fromEarly: boolean;
  /** How the voice sounded (laughing, ...), from the fast stage. null when not known. */
  tags: { emotion?: string; event?: string } | null;
  durationMs: number;
  /** Length of the parts loud enough to count as voice. */
  voicedMs: number;
  avgDb: number;
  peakDb: number;
  /** It started from sustained quiet voice (mumbling). */
  quiet: boolean;
};

export interface HearingService {
  /** Whether the owner is in the middle of an utterance. */
  readonly speaking: boolean;
  /** Audio of the current utterance so far (ms). */
  readonly elapsedAudioMs: number;
  /**
   * Starts quick transcripts of the current utterance (hear.partial), from fromMs (default: now) until it
   * ends or unwatch() is called. Used while the character is talking, to notice being talked over.
   */
  watch(fromMs?: number): void;
  unwatch(): void;
  /** The accurate transcript of a finished utterance (the early one when it is the same audio). */
  accurate(id: number): Promise<SttOutcome>;
  /** Loudness floors (dB); can change while running. */
  readonly levels: { minVolumeDb: number; quietMinDb: number };
  /** Others in the call who are in the middle of an utterance now (ids). */
  readonly othersSpeaking: readonly string[];
  /** How busy the call sounds now (sound only). */
  room(): RoomSound;
}

/**
 * The sense of the room from sound only. talking: in the middle of an utterance now (the owner too); speakers:
 * spoke in the last minute; busy and overlap: how much of about the last half minute someone talked, and two or
 * more at once (0 to 1); loudDb: how loud the voices are (fast up, slow down; -100 when quiet long).
 */
export type RoomSound = { talking: number; speakers: number; busy: number; overlap: number; loudDb: number };

/** Someone else's finished utterance, written down (quick transcript only). */
export type HeardOther = { userId: string; name: string; text: string; durationMs: number; voicedMs: number; avgDb: number; peakDb: number; tags: { emotion?: string; event?: string } | null };

export interface HearingEvents {
  /** An utterance started. at: performance.now(). */
  'hear.start': { at: number };
  /** Every 20 ms while an utterance goes on. watchedMs: audio since watch() began, or null when not watching. */
  'hear.tick': { at: number; elapsedAudioMs: number; watchedMs: number | null };
  /**
   * A quick transcript while watching. audioMs: how much audio (since watch() began) it covers. again:
   * no new audio came, so the last text is given again with the time so far.
   */
  'hear.partial': { text: string; audioMs: number; ms: number; at: number; again: boolean };
  /** The voice paused (the end is not decided yet): the accurate transcript of the audio so far. A reply may start. */
  'hear.early': { text: string; durationMs: number; emotion?: string; event?: string };
  /** The last hear.early no longer stands (the voice came back, or the utterance ended with more audio). */
  'hear.early-dropped': Record<string, never>;
  /** The utterance ended; its transcript follows in hear.end (or hear.failed). at: performance.now(). */
  'hear.stop': { id: number; at: number; voiceEndedAt?: number };
  'hear.end': HeardUtterance;
  /** Recognition failed for an utterance. */
  'hear.failed': { id: number; message: string; durationMs: number };
  /** Someone else in the call started an utterance. */
  'hear.other-start': { userId: string; name: string; at: number };
  /** Someone else in the call finished an utterance, written down (text is empty when it was only a sound, such as a cough, or could not be written down). */
  'hear.other': HeardOther;
}

// ---------- speech: saying sentences aloud (the mouth) ----------

export type SpeechLine = {
  text: string;
  /** Performance move (tts may read it with another voice). */
  move?: string;
  style?: Partial<TtsStyle>;
  /** Silence before this sentence. */
  pauseMs?: number;
};

export type SpeechTakeOptions = {
  /** Synthesize but do not play until release() (a reply made before the owner finished). */
  held?: boolean;
  /** Asked before the first sentence plays. false holds the take until release(), and calls onWait. */
  canStart?: () => boolean;
  /** How many sentences are synthesized at a time (adding the next waits for the one this many back). Default 2. */
  lookahead?: number;
  onWait?: () => void;
  /** The first sentence went into the playback queue. */
  onFirstAudio?: () => void;
  /** A sentence of this take finished playing. */
  onLineDone?: () => void;
};

export type SpeechLineState = {
  text: string;
  /** Put into the playback queue. */
  played: boolean;
  /** Played to the end. */
  done: boolean;
};

/** One reply being said: its sentences in order. */
export interface SpeechTake {
  /** Every sentence added so far, in order. */
  readonly lines: readonly SpeechLineState[];
  /** Synthesized sound is kept back (held, or canStart said no) until release(). */
  readonly held: boolean;
  /** performance.now() when its first sentence was queued; 0 before. */
  readonly firstAudioAt: number;
  /** How long the first sentence took to synthesize (ms; 0 before), and when its first frame was sent out (0 before). */
  readonly firstSynthMs?: number;
  readonly firstSentAt?: number;
  /** Adds a sentence. Resolves once the next one may be added (it waits so synthesis stays only lookahead ahead). */
  add(line: SpeechLine): Promise<void>;
  /** Resolves when every added sentence has been queued, held or dropped (synthesis failed). */
  settled(): Promise<void>;
  /** Plays what was held, and plays the rest as it comes. */
  release(): void;
  /** Stops synthesizing and forgets the take. Sound already queued is left to finishCurrent() / clear(). */
  cancel(): void;
}

export interface SpeechEvents {
  /**
   * How loud her voice is as it goes out, for a body's mouth: the RMS of the sound sent (0 to 1, after ducking),
   * about every 60 ms while she speaks, and 0 once when she stops.
   */
  'speech.level': { level: number };
  /**
   * Her voice as it goes out, 16 kHz mono in -1..1 (the same format as voice.audio), one 20 ms frame at a time
   * while she speaks. at: performance.now() when the frame was taken. For listeners that need both voices
   * (turn-taking models); nothing is sent while she is quiet.
   */
  'speech.audio': { samples: Float32Array; at: number };
  /**
   * A sentence went into the playback queue, before it plays: its whole sound (16 kHz mono in -1..1, any pause
   * before it included), when it is due to start (performance.now(), from what is queued ahead of it) and how
   * long it is. For listeners that work from her voice ahead of time (a motion model reads it before it is heard).
   */
  'speech.queued': { samples: Float32Array; startsAt: number; durationMs: number };
  /**
   * How long after the core sends her voice it is heard on this PC (ms): the call's own delay (voice.delay) and
   * what is set for the rest (the `heard` command). A body is drawn this much later, or her mouth is early.
   */
  'speech.heard': { afterMs: number };
  /** Queued sound from at (performance.now()) on will not play (stopped, or only the current sentence finished). */
  'speech.cut': { at: number };
}

export interface SpeechService {
  /** Sound is playing. */
  readonly playing: boolean;
  take(opts?: SpeechTakeOptions): SpeechTake;
  /** Lowers the volume (db negative), ramping over rampMs. */
  duck(db: number, rampMs: number): void;
  restore(rampMs: number): void;
  /** Finishes the sentence playing and drops the rest. */
  finishCurrent(): void;
  /** Stops now and drops everything. */
  clear(): void;
}

// ---------- body: what a character tells a body on screen (docs/PROTOCOL.md) ----------

/** How she is, for a body: awake, drowsy (dozing, just woken), asleep, or away (in bed, not there). */
export type BodyState = 'awake' | 'drowsy' | 'asleep' | 'away';

/**
 * What any character tells a body, whatever makes the character. With speech.level (the mouth) and the
 * hearing events (listening), this is all a body needs; how each looks is the body's own settings.
 */
export interface BodyEvents {
  /** The feeling she shows now: one of the character's own words (its persona's moods), as she says it. */
  'body.feeling': { feeling: string };
  'body.state': { state: BodyState };
  /**
   * How she should look now, about 60 times a second: what a motion module (nimbi-motion, nimbi-sway) works out
   * and the body pages (nimbi-body) follow and draw. No model format in it. With more than one module sending,
   * each names itself in `source` and the body page follows the one its settings rank first.
   */
  'body.pose': Pose;
}

/** Turns in degrees: yaw (positive: to her left), pitch (positive: down), roll (positive: tilted to her left). */
export type Turn = { yaw: number; pitch: number; roll: number };

/** One brow, -1 to 1 each (see Pose.brows). */
export type Brow = { y: number; angle: number; form: number };

/** A pose: the body.pose event. */
export interface Pose {
  /** How open the mouth is, 0 to 1. */
  mouth: number;
  /** Expressions by the model's own names, 0 to 1 each (during a change, the old one fading and the new one rising). */
  expressions: Readonly<Record<string, number>>;
  /** How closed the eyes are, 0 (open) to 1 (shut): blinking, drowsy lids, sleep. */
  eyesClosed: number;
  /** Where the eyes look, -1 to 1 each way (x positive: to her left, as seen facing her: your right; y positive: up). */
  gaze: { x: number; y: number };
  /**
   * The eyes' smile (the lower lids pushed up, as in a laugh), 0 to 1 each side. Left out: the body's own (its
   * expressions, if any); the same for brows and mouthForm.
   */
  eyeSmile?: { left: number; right: number };
  /**
   * The brows, each side: y raised (1) or lowered (-1), angle (-1 to 1, positive: inner ends up), form (-1 to 1,
   * the curve of the brow; 0 plain). As the speech-to-motion engine (nimbi-sway) sends them.
   */
  brows?: { left: Brow; right: Brow };
  /** The mouth's shape, -1 to 1: 1 the corners up (a smile), -1 down, 0 plain. */
  mouthForm?: number;
  head: Turn;
  /** The upper body (swaying, moving her weight). */
  body: Turn;
  /**
   * The whole avatar in its frame: moved by x and y (of the frame's height; x positive: screen right, y positive:
   * down) and tilted by roll (degrees, positive: to her left), about the point pivot of the way down the
   * frame's middle (0: top, 1: bottom).
   */
  whole: { x: number; y: number; roll: number; pivot: number };
  /** Arms: -1 (down) to 1 (up), 0 resting, each side. */
  arms: { left: number; right: number };
  /** Shoulders raised, 0 to 1. */
  shoulders: number;
  /** Breathing, 0 to 1 and back (in and out). */
  breath: number;
  state: BodyState;
  /** The owner is speaking (she is listening). */
  listening: boolean;
  /** She is speaking. */
  speaking: boolean;
  /** After the owner finished and before she speaks. */
  thinking: boolean;
  /** Whether she is there to be seen (not when away). */
  visible: boolean;
  /** Which module sent it ("motion", "sway", ...), for the body page to choose by. */
  source?: string;
}
