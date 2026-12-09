/**
 * The command line (docs/DESIGN.md §2.1, §4.3). The GUI is not needed for any of it.
 *
 *   nimbi run [<character>] [--config <dir>] [--data <dir>]   start the core: a listed character, or the current folder
 *   nimbi list [--json]                                        the characters in the nimbi home (--json: one array, for the GUI)
 *   nimbi langs [--json]                                       the language packs and the personas in each (for making one)
 *   nimbi where <name> [--json]                                its folder, its .env and its persona folder (for the GUI's editors)
 *   nimbi config <name> [--set-local <json>]                   its config/default.toml and local.toml as JSON; or local.toml written from JSON
 *   nimbi use <name>                                           marks a character as the one used last (the desktop starts it)
 *   nimbi new <name> --lang <code> [--persona <repo>] [--template <dir>] | nimbi new <name> --from <character> [--with-memory]
 *   nimbi add <name> <folder>                                  list a run folder that already exists
 */
import { addCharacter, characterConfig, characterFiles, characterPath, languagePacks, listCharacters, markUsed, newCharacter, nimbiHome, personaRepos, writeLocalConfig } from './home.ts';
import { runHeadless } from './run.ts';

const USAGE = `usage:
  nimbi run [<character>] [--config <dir>] [--data <dir>]   (no character: the current folder, ./config and ./data)
  nimbi list [--json]
  nimbi use <name>
  nimbi where <name> [--json]
  nimbi config <name> [--set-local <json>]   (shows default and local as JSON; --set-local writes local.toml)
  nimbi langs [--json]
  nimbi new <name> --lang <code> [--persona <repo>] [--template <dir>]   (the language first, then a persona in it)
  nimbi new <name> --from <character> [--with-memory]
  nimbi add <name> <folder>
the characters are listed in the nimbi home (NIMBI_HOME, default ~/.nimbi)`;

type Parsed = { words: string[]; opts: Record<string, string | true> };

/** Positional words and --options; valued options take the next word or =value. */
function parse(rest: string[], valued: string[], flags: string[]): Parsed {
  const out: Parsed = { words: [], opts: {} };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    if (!m) {
      out.words.push(a);
      continue;
    }
    const name = m[1]!;
    if (flags.includes(name) && m[2] === undefined) out.opts[name] = true;
    else if (valued.includes(name)) {
      const v = m[2] ?? rest[++i];
      if (v === undefined) throw new Error(`--${name} needs a value`);
      out.opts[name] = v;
    } else throw new Error(`unknown option "${a}"`);
  }
  return out;
}

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env, say: (line: string) => void = console.log, beside?: string): Promise<number> {
  const [cmd, ...rest] = argv;
  const home = nimbiHome(env);
  try {
    switch (cmd) {
      case 'run': {
        const p = parse(rest, ['config', 'data'], []);
        if (p.words.length > 1) throw new Error('run takes one character name at most');
        const name = p.words[0];
        const runDir = name ? characterPath(home, name) : process.cwd();
        if (name) markUsed(home, name);
        await runHeadless({ runDir, configDir: p.opts.config as string | undefined, dataDir: p.opts.data as string | undefined });
        return 0;
      }
      case 'list': {
        const p = parse(rest, [], ['json']);
        const all = listCharacters(home);
        if (p.opts.json) {
          say(JSON.stringify(all));
          return 0;
        }
        if (!all.length) say(`no characters yet in ${home} (nimbi new <name> or nimbi add <name> <folder>)`);
        for (const c of all) say(`${c.last ? '*' : ' '} ${c.name}  ${c.path}${c.exists ? '' : '  (folder missing)'}`);
        return 0;
      }
      case 'new': {
        const p = parse(rest, ['template', 'from', 'lang', 'persona'], ['with-memory']);
        if (p.words.length !== 1) throw new Error('new wants one name');
        if (p.opts.template && p.opts.from) throw new Error('--template or --from, not both');
        const dir = newCharacter(home, p.words[0]!, {
          template: p.opts.template as string | undefined,
          from: p.opts.from as string | undefined,
          withMemory: p.opts['with-memory'] === true,
          lang: p.opts.lang as string | undefined,
          persona: p.opts.persona as string | undefined,
          beside,
        });
        say(`made ${p.words[0]} in ${dir}`);
        if (!p.opts.from) say('fill in its .env (keys and tokens) before running it');
        return 0;
      }
      case 'langs': {
        const p = parse(rest, [], ['json']);
        const langs = Object.keys(languagePacks(beside)).sort();
        const personas = personaRepos(beside);
        if (p.opts.json) {
          say(JSON.stringify({ langs, personas }));
          return 0;
        }
        if (!langs.length) say('no language packs found beside the kernel');
        for (const l of langs) say(`${l}: ${personas.filter((x) => x.langs.includes(l)).map((x) => x.name).join(', ') || '(no persona in it)'}`);
        return 0;
      }
      case 'where': {
        const p = parse(rest, [], ['json']);
        if (p.words.length !== 1) throw new Error('where wants one name');
        const w = characterFiles(characterPath(home, p.words[0]!));
        if (p.opts.json) say(JSON.stringify({ name: p.words[0], ...w }));
        else for (const [k, v] of Object.entries(w)) say(`${k}: ${v ?? '(none)'}`);
        return 0;
      }
      case 'config': {
        const p = parse(rest, ['set-local'], []);
        if (p.words.length !== 1) throw new Error('config wants one name');
        const dir = characterPath(home, p.words[0]!);
        if (typeof p.opts['set-local'] === 'string') {
          writeLocalConfig(dir, JSON.parse(p.opts['set-local']));
          say(`wrote ${p.words[0]}'s config/local.toml`);
          return 0;
        }
        say(JSON.stringify(characterConfig(dir)));
        return 0;
      }
      case 'use': {
        const p = parse(rest, [], []);
        if (p.words.length !== 1) throw new Error('use wants one name');
        const dir = characterPath(home, p.words[0]!);
        markUsed(home, p.words[0]!);
        say(`${p.words[0]} is used next (${dir})`);
        return 0;
      }
      case 'add': {
        const p = parse(rest, [], []);
        if (p.words.length !== 2) throw new Error('add wants a name and a folder');
        const dir = addCharacter(home, p.words[0]!, p.words[1]!);
        say(`listed ${p.words[0]} at ${dir}`);
        return 0;
      }
      default:
        console.error(USAGE);
        return cmd === undefined || cmd === 'help' || cmd === '--help' ? 0 : 2;
    }
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : String(e)}  (nimbi help shows the usage)`);
    return 1;
  }
}
