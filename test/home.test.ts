import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli.ts';
import { addCharacter, characterPath, listCharacters, markUsed, newCharacter, nimbiHome, readCharacters } from '../src/index.ts';

function tmp(prefix: string) {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** A template like the desktop's: a config and a .env.example with names only. */
function template() {
  const t = tmp('tpl-');
  mkdirSync(join(t, 'config'));
  writeFileSync(join(t, 'config', 'default.toml'), '[kernel]\nname = "x"\n');
  writeFileSync(join(t, '.env.example'), 'DISCORD_TOKEN=\nLLM_CLOUD_API_KEY=\n');
  return t;
}

/** Language packs and personas beside the kernel: ja and en packs, a default persona in ja only. */
function beside() {
  const b = tmp('beside-');
  for (const code of ['ja', 'en']) {
    mkdirSync(join(b, `nimbi-lang-${code}`));
    writeFileSync(join(b, `nimbi-lang-${code}`, 'lang.toml'), `code = "${code}"
`);
  }
  mkdirSync(join(b, 'nimbi-persona-default', 'ja'), { recursive: true });
  writeFileSync(join(b, 'nimbi-persona-default', 'ja', 'persona.json'), '{}');
  return b;
}
const B = beside();
const ja = { lang: 'ja', beside: B };

describe('the nimbi home and character folders', () => {
  it('lives in NIMBI_HOME, or ~/.nimbi', () => {
    expect(nimbiHome({ NIMBI_HOME: '/some/where' })).toMatch(/some[\\/]where$/);
    expect(nimbiHome({})).toBe(join(homedir(), '.nimbi'));
  });

  it('makes a character from the template, keeps the template, and turns .env.example into .env', () => {
    const home = tmp('home-');
    const tpl = template();
    const dir = newCharacter(home, 'aoi', { template: tpl, ...ja });
    expect(dir).toBe(join(home, 'characters', 'aoi'));
    expect(readFileSync(join(dir, '.env'), 'utf8')).toContain('DISCORD_TOKEN=');
    expect(existsSync(join(dir, '.env.example'))).toBe(false);
    expect(existsSync(join(dir, 'data'))).toBe(true);
    expect(existsSync(join(home, 'template', 'config', 'default.toml'))).toBe(true);
    // the next one needs no --template: the home keeps its own
    expect(newCharacter(home, 'ren', ja)).toBe(join(home, 'characters', 'ren'));
    expect(listCharacters(home).map((c) => c.name)).toEqual(['aoi', 'ren']);
  });

  it('copies another character, its memory only when asked', () => {
    const home = tmp('home-');
    const src = newCharacter(home, 'aoi', { template: template(), ...ja });
    writeFileSync(join(src, '.env'), 'DISCORD_TOKEN=abc\n');
    writeFileSync(join(src, 'data', 'memory.db'), 'm');
    mkdirSync(join(src, 'logs'));
    const a = newCharacter(home, 'aoi2', { from: 'aoi' });
    expect(readFileSync(join(a, '.env'), 'utf8')).toBe('DISCORD_TOKEN=abc\n');
    expect(existsSync(join(a, 'data', 'memory.db'))).toBe(false);
    expect(existsSync(join(a, 'logs'))).toBe(false);
    const b = newCharacter(home, 'aoi3', { from: 'aoi', withMemory: true });
    expect(existsSync(join(b, 'data', 'memory.db'))).toBe(true);
  });

  it('lists a folder that already exists without moving it, and remembers the one used last', () => {
    const home = tmp('home-');
    const run = tmp('run-');
    mkdirSync(join(run, 'config'));
    addCharacter(home, 'nimbi', run);
    expect(characterPath(home, 'nimbi')).toBe(run);
    markUsed(home, 'nimbi');
    expect(readCharacters(home).last).toBe('nimbi');
    expect(listCharacters(home)).toEqual([{ name: 'nimbi', path: run, last: true, exists: true }]);
  });

  it('refuses bad names, doubles, folders without config, and a missing template', () => {
    const home = tmp('home-');
    expect(() => newCharacter(home, '../x')).toThrow(/not a usable name/);
    expect(() => newCharacter(home, 'a', ja)).toThrow(/no template/);
    expect(() => addCharacter(home, 'b', tmp('empty-'))).toThrow(/no config/);
    newCharacter(home, 'a', { template: template(), ...ja });
    expect(() => newCharacter(home, 'a', ja)).toThrow(/already/);
    expect(() => characterPath(home, 'nobody')).toThrow(/no character/);
    expect(() => newCharacter(home, 'c', { withMemory: true })).toThrow(/--from/);
  });

  it('asks the language first, then a persona written in it, and writes both into the config', () => {
    const home = tmp('home-');
    const tpl = template();
    expect(() => newCharacter(home, 'a', { template: tpl, beside: B })).toThrow(/which language\? --lang <en \| ja>/);
    expect(() => newCharacter(home, 'a', { template: tpl, lang: 'fr', beside: B })).toThrow(/no language pack "fr"/);
    expect(() => newCharacter(home, 'a', { template: tpl, lang: 'en', beside: B })).toThrow(/not written in "en" \(it has: ja\)/);
    expect(() => newCharacter(home, 'a', { template: tpl, lang: 'ja', persona: 'nobody', beside: B })).toThrow(/not found/);
    const dir = newCharacter(home, 'a', { template: tpl, ...ja });
    const cfg = parse(readFileSync(join(dir, 'config', 'default.toml'), 'utf8')) as { kernel: unknown; persona: { dir: string; langDir: string } };
    expect(cfg.kernel).toEqual({ name: 'x' });
    expect(cfg.persona).toEqual({ dir: join(B, 'nimbi-persona-default', 'ja'), langDir: join(B, 'nimbi-lang-ja') });
    expect(() => newCharacter(home, 'b', { from: 'a', lang: 'ja' })).toThrow(/keeps that character/);
  });

  it('the command line: new, add, list', async () => {
    const home = tmp('home-');
    const env = { NIMBI_HOME: home };
    const lines: string[] = [];
    const say = (l: string) => lines.push(l);
    expect(await main(['new', 'aoi', '--lang', 'ja', '--template', template()], env, say, B)).toBe(0);
    const run = tmp('run-');
    mkdirSync(join(run, 'config'));
    expect(await main(['add', 'nimbi', run], env, say)).toBe(0);
    lines.length = 0;
    expect(await main(['list'], env, say)).toBe(0);
    expect(lines.map((l) => l.trim().split(/\s+/)[0])).toEqual(['aoi', 'nimbi']);
    expect(await main(['new'], env, say)).toBe(1);
    // the GUI's list and choosing the next one
    expect(await main(['use', 'nimbi'], env, say)).toBe(0);
    lines.length = 0;
    expect(await main(['list', '--json'], env, say)).toBe(0);
    const all = JSON.parse(lines[0]!) as { name: string; last: boolean; exists: boolean }[];
    expect(all.map((c) => [c.name, c.last, c.exists])).toEqual([['aoi', false, true], ['nimbi', true, true]]);
    expect(await main(['use', 'nobody'], env, say)).toBe(1);
    // what a new one can be made in
    lines.length = 0;
    expect(await main(['langs', '--json'], env, say, B)).toBe(0);
    const c = JSON.parse(lines[0]!) as { langs: string[]; personas: { name: string; langs: string[] }[] };
    expect(c.langs).toContain('ja');
    expect(c.personas.find((x) => x.name === 'nimbi-persona-default')?.langs).toContain('ja');
    // where its files are, for the GUI's editors
    lines.length = 0;
    expect(await main(['where', 'aoi', '--json'], env, say)).toBe(0);
    const w = JSON.parse(lines[0]!) as { path: string; env: string; persona: string };
    expect(w.env).toBe(join(w.path, '.env'));
    expect(w.persona).toBe(join(B, 'nimbi-persona-default', 'ja'));
    // its config for the GUI's editor: default and local apart, local written from JSON (the one before kept)
    lines.length = 0;
    expect(await main(['config', 'aoi', '--set-local', JSON.stringify({ talk: { historyChars: 900 }, llm: { active: 'x', providers: { x: { model: 'm' } } } })], env, say)).toBe(0);
    expect(await main(['config', 'aoi', '--set-local', JSON.stringify({ talk: { historyChars: 800 } })], env, say)).toBe(0);
    lines.length = 0;
    expect(await main(['config', 'aoi'], env, say)).toBe(0);
    const cf = JSON.parse(lines[0]!) as { dir: string; default: { kernel: unknown }; local: unknown };
    expect(cf.default.kernel).toBeTruthy();
    expect(cf.local).toEqual({ talk: { historyChars: 800 } });
    expect(readFileSync(join(cf.dir, 'local.toml.before'), 'utf8')).toContain('model = "m"');
    expect(await main(['config', 'aoi', '--set-local', '[1]'], env, say)).toBe(1);
  });
});
