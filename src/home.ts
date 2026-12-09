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
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'smol-toml';
import { loadConfigFiles } from './config.ts';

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

/** Where language packs and personas are looked for: beside the kernel (side by side in development, or in node_modules/@arklight when installed). */
export const BESIDE_KERNEL = resolve(fileURLToPath(import.meta.url), '..', '..', '..');

/** The language packs found beside the kernel: folders nimbi-lang-<code> with a lang.toml. */
export function languagePacks(beside = BESIDE_KERNEL): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(beside)) return out;
  for (const e of readdirSync(beside)) {
    const m = /^nimbi-lang-([a-z]{2,3}(?:-[A-Za-z]+)?)$/.exec(e);
    if (m && existsSync(join(beside, e, 'lang.toml'))) out[m[1]!] = join(beside, e);
  }
  return out;
}

/** A persona repository: a path, or the name of a folder beside the kernel. Its languages are its folders with a persona.json. */
export function personaLanguages(persona: string, beside = BESIDE_KERNEL): { dir: string; langs: string[] } {
  const dir = isAbsolute(persona) || persona.startsWith('.') ? resolve(persona) : join(beside, persona);
  if (!existsSync(dir)) throw new Error(`persona "${persona}" not found (looked at ${dir})`);
  const langs = readdirSync(dir).filter((e) => existsSync(join(dir, e, 'persona.json')));
  return { dir, langs };
}

/** The persona repositories found beside the kernel (folders nimbi-persona-<name>), each with its languages. */
export function personaRepos(beside = BESIDE_KERNEL): { name: string; dir: string; langs: string[] }[] {
  if (!existsSync(beside)) return [];
  return readdirSync(beside)
    .filter((e) => /^nimbi-persona-[A-Za-z0-9_-]+$/.test(e))
    .map((e) => ({ name: e, ...personaLanguages(e, beside) }))
    .filter((p) => p.langs.length > 0);
}

export type NewCharacter = {
  /** The character's language (a language pack's code, e.g. ja). Needed when made from the template. */
  lang?: string;
  /** The persona repository (a path, or a folder beside the kernel). Default nimbi-persona-default. */
  persona?: string;
  /** Where language packs and personas are looked for (tests). */
  beside?: string;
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
  if (o.from && (o.lang || o.persona)) throw new Error("--from keeps that character's language and persona; --lang and --persona go with a new one");
  // the language first, then a persona written in it (docs/DESIGN.md §4.3)
  let chosen: { langDir: string; personaDir: string } | null = null;
  if (!o.from) {
    const packs = languagePacks(o.beside);
    const codes = Object.keys(packs).sort();
    if (!o.lang) throw new Error(`which language? --lang <${codes.join(' | ') || 'no language packs found'}>`);
    const langDir = packs[o.lang];
    if (!langDir) throw new Error(`no language pack "${o.lang}" (found: ${codes.join(', ') || 'none'})`);
    const p = personaLanguages(o.persona ?? 'nimbi-persona-default', o.beside);
    if (!p.langs.includes(o.lang)) throw new Error(`the persona at ${p.dir} is not written in "${o.lang}" (it has: ${p.langs.join(', ') || 'none'})`);
    chosen = { langDir, personaDir: join(p.dir, o.lang) };
  }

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
    // which persona and language pack: the brain's [persona] section
    const cfg = join(dir, 'config', 'default.toml');
    const section = stringify({ persona: { dir: chosen!.personaDir, langDir: chosen!.langDir } });
    appendFileSync(cfg, `\n# chosen by nimbi new: the language first, then a persona written in it\n${section}\n`);
    const example = join(dir, '.env.example');
    if (existsSync(example) && !existsSync(join(dir, '.env'))) renameSync(example, join(dir, '.env'));
  }
  mkdirSync(join(dir, 'data'), { recursive: true });
  list.characters[name] = { path: dir };
  writeCharacters(home, list);
  return dir;
}

/**
 * A character's files the GUI may edit: its folder, its .env, and its persona folder (the brain's [persona] dir,
 * from its config; a relative one is from the folder, as the core runs there), with the language pack's.
 */
export function characterFiles(folder: string): { path: string; env: string; persona: string; langDir: string | null } {
  const cfg = loadConfigFiles(join(folder, 'config')) as { persona?: { dir?: unknown; langDir?: unknown } };
  const dir = typeof cfg.persona?.dir === 'string' ? cfg.persona.dir : join('..', 'nimbi-persona-default', 'en');
  const lang = typeof cfg.persona?.langDir === 'string' ? cfg.persona.langDir : null;
  return { path: folder, env: join(folder, '.env'), persona: resolve(folder, dir), langDir: lang ? resolve(folder, lang) : null };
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

/**
 * A character's config for the GUI's editor: config/default.toml and config/local.toml apart (the core reads
 * local.toml on top of default.toml), as plain values.
 */
export function characterConfig(folder: string): { dir: string; default: Record<string, unknown>; local: Record<string, unknown> } {
  const dir = join(folder, 'config');
  const read = (f: string) => (existsSync(join(dir, f)) ? (parse(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown>) : {});
  return { dir, default: read('default.toml'), local: read('local.toml') };
}

/**
 * Writes a character's config/local.toml from plain values (what the GUI's editor changed from default.toml).
 * The file before is kept as local.toml.before; its comments are not carried over.
 */
export function writeLocalConfig(folder: string, local: unknown): void {
  if (!local || typeof local !== 'object' || Array.isArray(local)) throw new Error('the local config is one object');
  const dir = join(folder, 'config');
  if (!existsSync(dir)) throw new Error(`${dir} does not exist`);
  const text = Object.keys(local).length ? `${stringify(local)}\n` : '';
  const file = join(dir, 'local.toml');
  if (existsSync(file)) writeFileSync(join(dir, 'local.toml.before'), readFileSync(file));
  writeFileSync(file, text);
}
