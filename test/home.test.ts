import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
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

describe('the nimbi home and character folders', () => {
  it('lives in NIMBI_HOME, or ~/.nimbi', () => {
    expect(nimbiHome({ NIMBI_HOME: '/some/where' })).toMatch(/some[\\/]where$/);
    expect(nimbiHome({})).toBe(join(homedir(), '.nimbi'));
  });

  it('makes a character from the template, keeps the template, and turns .env.example into .env', () => {
    const home = tmp('home-');
    const tpl = template();
    const dir = newCharacter(home, 'aoi', { template: tpl });
    expect(dir).toBe(join(home, 'characters', 'aoi'));
    expect(readFileSync(join(dir, '.env'), 'utf8')).toContain('DISCORD_TOKEN=');
    expect(existsSync(join(dir, '.env.example'))).toBe(false);
    expect(existsSync(join(dir, 'data'))).toBe(true);
    expect(existsSync(join(home, 'template', 'config', 'default.toml'))).toBe(true);
    // the next one needs no --template: the home keeps its own
    expect(newCharacter(home, 'ren')).toBe(join(home, 'characters', 'ren'));
    expect(listCharacters(home).map((c) => c.name)).toEqual(['aoi', 'ren']);
  });

  it('copies another character, its memory only when asked', () => {
    const home = tmp('home-');
    const src = newCharacter(home, 'aoi', { template: template() });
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
    expect(() => newCharacter(home, 'a')).toThrow(/no template/);
    expect(() => addCharacter(home, 'b', tmp('empty-'))).toThrow(/no config/);
    newCharacter(home, 'a', { template: template() });
    expect(() => newCharacter(home, 'a')).toThrow(/already/);
    expect(() => characterPath(home, 'nobody')).toThrow(/no character/);
    expect(() => newCharacter(home, 'c', { withMemory: true })).toThrow(/--from/);
  });

  it('the command line: new, add, list', async () => {
    const home = tmp('home-');
    const env = { NIMBI_HOME: home };
    const lines: string[] = [];
    const say = (l: string) => lines.push(l);
    expect(await main(['new', 'aoi', '--template', template()], env, say)).toBe(0);
    const run = tmp('run-');
    mkdirSync(join(run, 'config'));
    expect(await main(['add', 'nimbi', run], env, say)).toBe(0);
    lines.length = 0;
    expect(await main(['list'], env, say)).toBe(0);
    expect(lines.map((l) => l.trim().split(/\s+/)[0])).toEqual(['aoi', 'nimbi']);
    expect(await main(['new'], env, say)).toBe(1);
  });
});
