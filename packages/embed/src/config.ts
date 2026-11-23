import { z } from 'zod';

/** The [embed] section: the embedding model used to search memories. */
export const embedConfigSchema = z.object({
  /** bge-m3 was chosen on 2026-11-16 by comparing four models on the old bot's PC. Multilingual. */
  model: z.string().default('bge-m3'),
  /** auto: measure GPU and CPU on first use, save the faster one at choicePath and use it. gpu / cpu: fixed. */
  device: z.enum(['auto', 'gpu', 'cpu']).default('auto'),
  /** Cores used on the CPU. Using all of them slows speech synthesis and recognition. */
  threads: z.number().int().positive().default(2),
  /** Where the measurement is saved. Delete it or run `pnpm embed:setup` to measure again. */
  choicePath: z.string().default('data/embed-device.json'),
});
export type EmbedConfig = z.infer<typeof embedConfigSchema>;
