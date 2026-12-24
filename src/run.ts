/**
 * Running headless: the modules come from packages named in the config, the commands from the terminal.
 *
 *   [kernel]
 *   packages = ["@arklight/nimbi-llm", "../nimbi-brain"]   # names, or paths from the config folder
 *   modules = ["llm", "brain.persona"]                     # which of their modules; empty = all of them
 *
 * A package offers its modules as `export const nimbiModules: ModuleCatalog` (name -> a function making it).
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join, resolve } from 'node:path';
import { createInterface, type Interface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { promptFor, type Session } from './commands.ts';
import { BESIDE_KERNEL, nimbiHome } from './home.ts';
import { MODELS_ENV, modelsDir, shareModels } from './models.ts';
import { loadConfigFiles, parseSection, type Plain } from './config.ts';
import { Kernel, kernelConfigSchema, modulesFromCatalog, type ModuleCatalog, type NimbiModule } from './kernel.ts';
import { formatLog, LogHub } from './log.ts';
import { LAUNCH_TOKENS_ENV, WindowModule } from './window.ts';

/** A package folder's entry point for a subpath ('.' or './kernel'), from its package.json exports (or main). */
function entryOf(dir: string, sub: string, entry: string): string {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { exports?: unknown; main?: string };
  const exp = pkg.exports;
  const main =
    typeof exp === 'string'
      ? sub === '.' ? exp : undefined
      : exp && typeof exp === 'object' && typeof (exp as Record<string, unknown>)[sub] === 'string'
        ? ((exp as Record<string, string>)[sub] as string)
        : sub === '.' ? pkg.main : undefined;
  if (!main) throw new Error(`package "${entry}" says no entry point (exports "${sub}"${sub === '.' ? ' or main' : ''})`);
  return resolve(dir, main);
}

/**
 * Where a package entry points: a path (from the config folder) or a package name: from the run folder, then
 * from the kernel's own install, then (in development) a folder of that name beside the kernel
 * (@arklight/nimbi-llm: nimbi-llm), so a character folder (docs/DESIGN.md §4.3) can name its packages.
 */
export function resolvePackage(entry: string, o: { configDir: string; runDir: string; beside?: string }): string {
  if (entry.startsWith('.') || isAbsolute(entry)) {
    const p = resolve(o.configDir, entry);
    if (!existsSync(p)) throw new Error(`package "${entry}" not found at ${p}`);
    if (!statSync(p).isDirectory()) return p;
    return entryOf(p, '.', entry);
  }
  for (const from of [join(o.runDir, 'noop.js'), import.meta.url]) {
    try {
      return createRequire(from).resolve(entry);
    } catch {
      // try the next place
    }
  }
  const m = /^(?:@[^/]+\/)?([^/@][^/]*)(\/.+)?$/.exec(entry);
  if (m) {
    const dir = join(o.beside ?? BESIDE_KERNEL, m[1]!);
    if (existsSync(join(dir, 'package.json'))) return entryOf(dir, m[2] ? `.${m[2]}` : '.', entry);
  }
  throw new Error(`package "${entry}" is not installed in ${o.runDir}`);
}

/** Every module the packages offer. A name offered twice is an error. */
export async function loadCatalog(entries: readonly string[], o: { configDir: string; runDir: string }): Promise<ModuleCatalog> {
  const all: ModuleCatalog = {};
  const from = new Map<string, string>();
  for (const entry of entries) {
    const file = resolvePackage(entry, o);
    const mod = (await import(pathToFileURL(file).href)) as { nimbiModules?: ModuleCatalog };
    const cat = mod.nimbiModules;
    if (!cat || typeof cat !== 'object') throw new Error(`package "${entry}" offers no modules (no nimbiModules export)`);
    for (const [name, make] of Object.entries(cat)) {
      if (from.has(name)) throw new Error(`module "${name}" is offered by both "${from.get(name)}" and "${entry}"`);
      from.set(name, entry);
      all[name] = make;
    }
  }
  return all;
}

/** The modules a config asks for (all the packages offer when it names none). */
export async function modulesFromConfig(config: Plain, o: { configDir: string; runDir: string }): Promise<NimbiModule[]> {
  const k = parseSection(kernelConfigSchema, config.kernel, 'kernel');
  const catalog = await loadCatalog(k.packages, o);
  return modulesFromCatalog(k.modules.length ? k.modules : Object.keys(catalog), catalog);
}

export type RunOptions = {
  /** The run folder: package names, .env and the data folder are found from here. */
  runDir: string;
  /** The config folder (default.toml, local.toml). Default: <runDir>/config. */
  configDir?: string;
  /** Default: <runDir>/data. */
  dataDir?: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
};

/** The terminal is the owner on this PC: every permission. */
const TERMINAL: Session = { permissions: new Set(['observe', 'talk', 'control', 'memory', 'admin']) };


/** Config keys whose values are never shown (they should be in .env anyway). */
const SECRET = /token|secret|password|passwd|apikey|api_key|credential/i;

/** Every value in a config as path = value lines, secrets hidden. */
export function configLines(config: Plain, prefix = ''): string[] {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(config)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) lines.push(...configLines(v as Plain, path));
    else lines.push(`${path} = ${SECRET.test(k) ? '(hidden)' : JSON.stringify(v)}`);
  }
  return lines;
}

/**
 * Starts the kernel with the config's modules, prints the log, and runs typed lines as commands until `exit`
 * (or `shutdown`), the end of input, or Ctrl+C with no command running (Ctrl+C during one stops only that
 * command). `restart` stops every module, reads the config again and starts them again.
 * Resolves once everything has stopped.
 */
export async function runHeadless(o: RunOptions): Promise<void> {
  const out = o.output ?? process.stdout;
  const write = (line: string) => void out.write(`${line}\n`);
  const runDir = resolve(o.runDir);
  const configDir = resolve(runDir, o.configDir ?? 'config');
  const dataRoot = resolve(runDir, o.dataDir ?? 'data');
  // secrets (tokens, keys) come from .env in the run folder; never printed
  const envFile = join(runDir, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const logs = new LogHub();
  const offLog = logs.subscribe((r) => write(formatLog(r)));
  // models: one folder for every character (the nimbi home's models/), so the same model is never fetched twice
  process.env[MODELS_ENV] ??= join(nimbiHome(), 'models');
  {
    const log = logs.logger('kernel');
    try {
      const { moved, twice } = shareModels(join(dataRoot, 'models'), modelsDir());
      if (moved.length) log.info(`models moved into the shared folder ${modelsDir()}: ${moved.join(', ')}`);
      if (twice.length) log.warn(`${join(dataRoot, 'models')} has models the shared folder has too (not used; can be deleted): ${twice.slice(0, 5).join(', ')}${twice.length > 5 ? ` and ${twice.length - 5} more` : ''}`);
    } catch (e) {
      log.warn(`could not move this character's models into the shared folder: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  /** What to do once the command running now returns. */
  let after: 'restart' | 'shutdown' | null = null;
  /** A restart or shutdown asked from elsewhere (the window): done at once, not after a typed line. */
  let kick: (() => void) | null = null;

  /** The next kernel, ready to start (restart). */
  let next: Kernel | null = null;

  /** A kernel from the config files, not started: what is wrong in them is thrown here, with the old one still running. */
  const prepare = async (): Promise<Kernel> => {
    const config = loadConfigFiles(configDir);
    const k = new Kernel({ config, dataRoot, logs });
    k.commands.register(
      {
        name: 'restart',
        summary: 'stop every module, read the config again and start them again',
        permission: 'admin',
        run: async ({ out: say, session }) => {
          try {
            next = await prepare();
          } catch (e) {
            throw new Error(`not restarted, she goes on as she is: ${e instanceof Error ? e.message : String(e)}`);
          }
          after = 'restart';
          say('restarting');
          if (session !== TERMINAL) setTimeout(() => kick?.(), 100);
        },
      },
      'run',
    );
    k.commands.register(
      {
        name: 'shutdown',
        summary: 'stop everything (the same as exit)',
        permission: 'admin',
        run: ({ session }) => {
          after = 'shutdown';
          if (session !== TERMINAL) setTimeout(() => kick?.(), 100);
        },
      },
      'run',
    );
    k.commands.register(
      {
        name: 'config',
        usage: 'config get [<path>]',
        summary: 'show the config in use (default.toml with local.toml on top; secrets hidden)',
        description: 'A path shows one section or value, e.g. `config get talk` or `config get kernel.modules`. Changes are made in the files, then `restart`.',
        permission: 'admin',
        run: ({ args, out: say }) => {
          const [sub, path = ''] = args;
          if (sub !== 'get') throw new Error('wants get (config get [<path>]); change the files, then restart');
          const lines = configLines(config).filter((l) => !path || l.startsWith(`${path} =`) || l.startsWith(`${path}.`));
          if (!lines.length) throw new Error(`nothing at "${path}"`);
          for (const l of lines) say(l);
        },
      },
      'run',
    );
    k.add(...(await modulesFromConfig(config, { configDir, runDir })));
    // the window, when the config turns it on (docs/PROTOCOL.md)
    if ((config.window as { enabled?: unknown } | undefined)?.enabled === true || process.env[LAUNCH_TOKENS_ENV]) k.add(new WindowModule(k.config.name));
    return k;
  };
  let kernel = await prepare();
  await kernel.start();

  // the terminal holds admin, so it ends in # as on Linux
  const promptNow = () => promptFor('nimbi', kernel.config.name, TERMINAL);
  const input = o.input ?? process.stdin;
  // Tab completes command names (the up and down arrows recall history: readline's own)
  const completer = (line: string): [string[], string] => {
    if (/\s/.test(line.trimStart())) return [[], line];
    const word = line.trimStart();
    const names = [...kernel.commands.list().map((c) => c.name), 'exit'].sort();
    return [names.filter((n) => n.startsWith(word)), word];
  };
  const rl: Interface = createInterface({ input, output: out, prompt: promptNow(), completer, terminal: (input as { isTTY?: boolean }).isTTY === true });
  let running: AbortController | null = null;
  let closing = false;
  /** The input ended (no more prompts; the readline is closed). */
  let ended = false;
  const ask = () => {
    if (!closing && !ended) rl.prompt();
  };
  const done = new Promise<void>((resolveDone) => {
    const finish = async () => {
      if (closing) return;
      closing = true;
      running?.abort();
      rl.close();
      await kernel.stop();
      offLog();
      write('stopped');
      resolveDone();
    };
    rl.on('SIGINT', () => (running ? running.abort() : void finish()));
    const lines: string[] = [];
    // the end of input: what was typed before it still runs, then everything stops
    rl.on('close', () => {
      ended = true;
      lines.push('exit');
      void work();
    });
    let busy = false;
    const work = async () => {
      if (busy) return;
      busy = true;
      while ((lines.length || after) && !closing) {
        const line = (lines.shift() ?? '').trim();
        if (line === 'exit' || line === 'quit') {
          await finish();
          break;
        }
        if (line) {
          running = new AbortController();
          await kernel.commands.exec(line, TERMINAL, { out: write, err: (l) => write(l), signal: running.signal });
          running = null;
        }
        const then = after;
        after = null;
        if (then === 'shutdown') {
          await finish();
          break;
        }
        if (then === 'restart') {
          await kernel.stop();
          try {
            const k = next ?? (await prepare());
            next = null;
            await k.start();
            kernel = k;
            rl.setPrompt(promptNow());
            write('restarted');
          } catch (e) {
            // the old kernel is stopped already: nothing is left to run
            logs.logger('kernel').error('cannot start again', e);
            process.exitCode = 1;
            await finish();
            break;
          }
        }
        ask();
      }
      busy = false;
    };
    rl.on('line', (l) => {
      lines.push(l);
      void work();
    });
    kick = () => {
      if (!busy && after) void work();
    };
  });
  write(`${promptNow().trim().replace(/[$#]$/, '')} ready: type help for the commands, exit to stop`);
  ask();
  const stopOn = () => rl.emit('SIGINT');
  process.on('SIGTERM', stopOn);
  process.on('SIGINT', stopOn);
  try {
    await done;
  } finally {
    process.off('SIGTERM', stopOn);
    process.off('SIGINT', stopOn);
  }
}
