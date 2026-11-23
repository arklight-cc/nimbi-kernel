import { activeOf } from '@arklight/nimbi-kernel';
import { z } from 'zod';

/** One speech engine. adapter is a name registered in this package (more can be added). */
export const ttsProviderSchema = z.object({
  adapter: z.string().default('voicevox'),
  /** aivisspeech and voicevox fill in their default URL. */
  preset: z.enum(['aivisspeech', 'voicevox', 'custom']).default('custom'),
  baseUrl: z.string().default(''),
  /** Voice (style) id. Empty: the first in the engine's list. */
  voice: z.union([z.string(), z.number()]).transform(String).default(''),
  /** Voice (style) id per performance move (tease, deflate, ...). Moves not listed use voice. */
  voices: z.record(z.union([z.string(), z.number()]).transform(String)).default({}),
  /** Whether pitch is passed to the engine. AivisSpeech gets about 1 s slower with pitch changes; false favours speed. */
  usePitch: z.boolean().default(true),
  timeoutMs: z.number().int().positive().default(20_000),
  /** Engine-specific settings. */
  options: z.record(z.unknown()).default({}),
});
export type TtsProviderConfig = z.infer<typeof ttsProviderSchema>;

/** How much the delivery varies (±) so the same sentence never sounds identical. 0 turns an item off. */
export const ttsJitterSchema = z.object({
  speed: z.number().min(0).max(0.3).default(0.12),
  pitch: z.number().min(0).max(0.1).default(0.05),
  intonation: z.number().min(0).max(0.5).default(0.35),
  /** Pacing dynamics (only engines that support it). */
  dynamics: z.number().min(0).max(1).default(0.7),
});
export type TtsJitterConfig = z.infer<typeof ttsJitterSchema>;

/** The [tts] section. */
export const ttsConfigSchema = activeOf('tts', ttsProviderSchema).and(
  z.object({
    jitter: ttsJitterSchema.default({}),
    /** Speaking speed multiplier (2026-11-20: closer to a person's pace). Multiplies each move's speed */
    speed: z.number().min(0.5).max(2).default(1.15),
    /** Vary speed with sentence length (short replies faster, long explanations a little slower) */
    speedByLength: z.boolean().default(true),
  }),
);
export type TtsConfig = z.infer<typeof ttsConfigSchema>;
