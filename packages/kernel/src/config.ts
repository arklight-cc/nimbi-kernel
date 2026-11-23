import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'smol-toml';
import { z } from 'zod';

export type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Merges nested objects; the later one wins. */
export function deepMerge(base: Plain, over: Plain): Plain {
  const out: Plain = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const b = out[k];
    out[k] = isPlain(b) && isPlain(v) ? deepMerge(b, v) : v;
  }
  return out;
}

/**
 * Reads config/default.toml with config/local.toml on top, without validating.
 * Each module validates its own section with parseSection. local.toml is optional.
 */
export function loadConfigFiles(dir = resolve(process.cwd(), 'config')): Plain {
  let merged: Plain = {};
  for (const name of ['default.toml', 'local.toml']) {
    const file = resolve(dir, name);
    if (!existsSync(file)) continue;
    merged = deepMerge(merged, parse(readFileSync(file, 'utf8')) as Plain);
  }
  return merged;
}

/** Validates one module's section. Errors name the full path, e.g. "llm.providers.x.timeoutMs". */
export function parseSection<S extends z.ZodTypeAny>(schema: S, raw: unknown, section: string): z.output<S> {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) {
    const lines = r.error.issues.map((i) => `  - ${[section, ...i.path].join('.')}: ${i.message}`);
    throw new Error(`Invalid config:\n${lines.join('\n')}`);
  }
  return r.data;
}

/**
 * A section with named providers and one active name, e.g.
 * [tts] active = "aivis" with [tts.providers.aivis]. An active name without a provider is an error.
 */
export const activeOf = <T extends z.ZodTypeAny>(section: string, provider: T) =>
  z
    .object({ active: z.string().default(''), providers: z.record(provider).default({}) })
    .superRefine((v, ctx) => {
      if (v.active && !(v.active in v.providers)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['active'],
          message: `${section}.active = "${v.active}" but ${section}.providers.${v.active} does not exist`,
        });
      }
    });
