import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { activeOf, deepMerge, loadConfigFiles, parseSection } from '../src/index.ts';

describe('config', () => {
  it('merges nested objects, the later one winning', () => {
    expect(deepMerge({ a: { b: 1, c: 2 }, d: [1] }, { a: { c: 3 }, d: [2] })).toEqual({ a: { b: 1, c: 3 }, d: [2] });
  });

  it('reads default.toml with local.toml on top; local.toml is optional', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nimbi-config-'));
    try {
      writeFileSync(join(dir, 'default.toml'), '[llm]\ndialogue = "a"\n[llm.providers.a]\nmodel = "m1"\n');
      expect(loadConfigFiles(dir)).toEqual({ llm: { dialogue: 'a', providers: { a: { model: 'm1' } } } });
      writeFileSync(join(dir, 'local.toml'), '[llm.providers.a]\nmodel = "m2"\n');
      expect(loadConfigFiles(dir)).toEqual({ llm: { dialogue: 'a', providers: { a: { model: 'm2' } } } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates a section and names the full path in errors', () => {
    const schema = z.object({ timeoutMs: z.number().default(1000) });
    expect(parseSection(schema, undefined, 'x')).toEqual({ timeoutMs: 1000 });
    expect(() => parseSection(schema, { timeoutMs: 'slow' }, 'x')).toThrow(/x\.timeoutMs/);
  });

  it('rejects an active name without a provider', () => {
    const schema = activeOf('tts', z.object({}));
    expect(() => parseSection(schema, { active: 'nope' }, 'tts')).toThrow(/tts\.providers\.nope/);
    expect(parseSection(schema, {}, 'tts')).toEqual({ active: '', providers: {} });
  });
});
