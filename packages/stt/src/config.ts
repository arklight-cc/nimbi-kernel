import { activeOf } from '@arklight/nimbi-kernel';
import { z } from 'zod';

/** One speech recognition endpoint. adapter is a name registered in this package (more can be added). */
export const sttProviderSchema = z.object({
  adapter: z.string().default('openai-transcribe'),
  baseUrl: z.string().default(''),
  apiKeyEnv: z.string().default(''),
  model: z.string().default(''),
  /**
   * Spoken language, e.g. "en" or "ja". Empty: the model decides (auto-detect where supported).
   * Changed from the old bot, which defaulted to "ja" and hard-coded Japanese for SenseVoice.
   */
  language: z.string().default(''),
  timeoutMs: z.number().int().positive().default(30_000),
  options: z.record(z.unknown()).default({}),
});
export type SttProviderConfig = z.infer<typeof sttProviderSchema>;

/** The [stt] section. */
export const sttConfigSchema = activeOf('stt', sttProviderSchema).and(
  z.object({
    /** Fast endpoint, run repeatedly while the person speaks. */
    fast: z.string().default(''),
    /** Accurate endpoint, run once after the person finishes. */
    accurate: z.string().default(''),
  }),
);
export type SttConfig = z.infer<typeof sttConfigSchema>;
