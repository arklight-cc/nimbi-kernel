/**
 * Character folders and the nimbi home (docs/DESIGN.md §4.3).
 *
 * A character folder is a run folder (config/, .env, data/). The home (NIMBI_HOME, default ~/.nimbi) lists
 * them in characters.toml and keeps template/, the folder new characters are copied from:
 *
 *   last = "nimbi"
 *   [characters.nimbi]
 *   path = "C:/workspace/nimbi-trial"
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { parse, stringify } from 'smol-toml';

export const HOME_ENV = 'NIMBI_HOME';

export function nimbiHome(env: NodeJS.ProcessEnv = process.env): string {
  const h = env[HOME_ENV];
  return h ? resolve(h) : join(homedir(), '.nimbi');
}

export type CharacterList = { last: string | null; characters: Record<string, { path: string }> };

const NAME = /^[A-Za-z0-9_-]{1,64}$/;

export function checkName(name: string): string {
  if (!NAME.test(name)) throw new Error(`"${name}" is not a usable name: letters, digits, - and _ only`);
  return name;
}

function listFile(home: string) {
  return join(home, 'characters.toml');
}

export function readCharacters(home: string): CharacterList {
  const f = listFile(home);
  if (!existsSync(f)) return { last: null, characters: {} };
  const raw = parse(readFileSync(f, 'utf8')) as { last?: unknown; characters?: Record<string, { path?: unknown }> };
  const characters: CharacterList['characters'] = {};
  for (const [name, c] of Object.entries(raw.characters ?? {})) {
    if (typeof c?.path === 'string') characters[name] = { path: c.path };
  }
  return { last: typeof raw.last === 'string' ? raw.last : null, characters };
}

export function writeCharacters(home: string, list: CharacterList): void {
  mkdirSync(home, { recursive: true });
  const out: Record<string, unknown> = {};
  if (list.last) out.last = list.last;
  out.characters = list.characters;
  writeFileSync(listFile(home), `# The characters nimbi knows (docs/DESIGN.md §4.3). Made by nimbi new / nimbi add.\n${stringify(out)}\n`);
}

/** A listed character's folder. */
export function characterPath(home: string, name: string): string {
  const c = readCharacters(home).characters[name];
  if (!c) throw new Error(`no character "${name}" (nimbi list shows them; nimbi new or nimbi add makes one)`);
  if (!existsSync(c.path)) throw new Error(`character "${name}" is listed at ${c.path}, but that folder is gone`);
  return c.path;
}

export function markUsed(home: string, name: string): void {
  const list = readCharacters(home);
  if (list.last === name) return;
  list.last = name;
  writeCharacters(home, list);
}

/** Lists an existing run folder as a character. Nothing is copied or moved. */
export function addCharacter(home: string, name: string, folder: string): string {
  checkName(name);
  const path = resolve(folder);
  if (!existsSync(join(path, 'config'))) throw new Error(`${path} has no config/ folder, so it is not a run folder`);
  const list = readCharacters(home);
  if (list.characters[name]) throw new Error(`there is already a character "${name}"`);
  list.characters[name] = { path };
  writeCharacters(home, list);
  return path;
}

export type NewCharacter = {
  /** A template folder to copy (and to keep as the home's own template when it has none yet). */
  template?: string;
  /** Copy this listed character's config and .env instead of the template. */
  from?: string;
  /** With from: copy its data/ (memory) too. */
  withMemory?: boolean;
};

/**
 * Makes <home>/characters/<name> and lists it. From the template, .env.example becomes the .env to fill in;
 * from another character, everything but data/ (and logs/) is copied, data/ too with withMemory.
 */
export function newCharacter(home: string, name: string, o: NewCharacter = {}): string {
  checkName(name);
  const list = readCharacters(home);
  if (list.characters[name]) throw new Error(`there is already a character "${name}"`);
  const dir = join(home, 'characters', name);
  if (existsSync(dir)) throw new Error(`${dir} already exists`);
  if (o.withMemory && !o.from) throw new Error('--with-memory goes with --from <character>');

  if (o.from) {
    const src = characterPath(home, o.from);
    mkdirSync(dir, { recursive: true });
    for (const entry of readdirSync(src)) {
      if (entry === 'logs' || (entry === 'data' && !o.withMemory)) continue;
      cpSync(join(src, entry), join(dir, entry), { recursive: true });
    }
  } else {
    const kept = join(home, 'template');
    const given = o.template ? resolve(o.template) : null;
    if (given && !existsSync(join(given, 'config'))) throw new Error(`template ${given} has no config/ folder`);
    if (given && !existsSync(kept)) cpSync(given, kept, { recursive: true });
    const tpl = given ?? kept;
    if (!existsSync(tpl)) throw new Error(`no template: give one with --template <folder> (it is then kept as ${kept})`);
    cpSync(tpl, dir, { recursive: true });
    const example = join(dir, '.env.example');
    if (existsSync(example) && !existsSync(join(dir, '.env'))) renameSync(example, join(dir, '.env'));
  }
  mkdirSync(join(dir, 'data'), { recursive: true });
  list.characters[name] = { path: dir };
  writeCharacters(home, list);
  return dir;
}

/** name, folder and whether it was used last, for `nimbi list` and the GUI. */
export function listCharacters(home: string): { name: string; path: string; last: boolean; exists: boolean }[] {
  const list = readCharacters(home);
  return Object.entries(list.characters).map(([name, c]) => ({
    name,
    path: isAbsolute(c.path) ? c.path : resolve(home, c.path),
    last: list.last === name,
    exists: existsSync(c.path) && statSync(c.path).isDirectory(),
  }));
}
