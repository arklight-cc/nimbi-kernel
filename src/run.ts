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
import { loadConfigFiles, parseSection, type Plain } from './config.ts';
import { Kernel, kernelConfigSchema, modulesFromCatalog, type ModuleCatalog, type NimbiModule } from './kernel.ts';
import { formatLog, LogHub } from './log.ts';

/** Where a package entry points: a path (from the config folder) or a package name (from the run folder). */
export function resolvePackage(entry: string, o: { configDir: string; runDir: string }): string {
  if (entry.startsWith('.') || isAbsolute(entry)) {
    const p = resolve(o.configDir, entry);
    if (!existsSync(p)) throw new Error(`package "${entry}" not found at ${p}`);
    if (!statSync(p).isDirectory()) return p;
    const pkg = JSON.parse(readFileSync(join(p, 'package.json'), 'utf8')) as { exports?: unknown; main?: string };
    const exp = pkg.exports;
    const main = typeof exp === 'string' ? exp : exp && typeof exp === 'object' && typeof (exp as Record<string, unknown>)['.'] === 'string' ? ((exp as Record<string, string>)['.'] as string) : pkg.main;
    if (!main) throw new Error(`package "${entry}" says no entry point (exports "." or main)`);
    return resolve(p, main);
  }
  try {
    return createRequire(join(o.runDir, 'noop.js')).resolve(entry);
  } catch {
    throw new Error(`package "${entry}" is not installed in ${o.runDir}`);
  }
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

/**
 * Starts the kernel with the config's modules, prints the log, and runs typed lines as commands until `exit`,
 * the end of input, or Ctrl+C with no command running (Ctrl+C during one stops only that command).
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
  const config = loadConfigFiles(configDir);
  const logs = new LogHub();
  const offLog = logs.subscribe((r) => write(formatLog(r)));
  const kernel = new Kernel({ config, dataRoot, logs });
  kernel.add(...(await modulesFromConfig(config, { configDir, runDir })));
  await kernel.start();

  // the terminal holds admin, so it ends in # as on Linux
  const prompt = promptFor('nimbi', kernel.config.name, TERMINAL);
  const input = o.input ?? process.stdin;
  // Tab completes command names (the up and down arrows recall history: readline's own)
  const completer = (line: string): [string[], string] => {
    if (/\s/.test(line.trimStart())) return [[], line];
    const word = line.trimStart();
    const names = [...kernel.commands.list().map((c) => c.name), 'exit'].sort();
    return [names.filter((n) => n.startsWith(word)), word];
  };
  const rl: Interface = createInterface({ input, output: out, prompt, completer, terminal: (input as { isTTY?: boolean }).isTTY === true });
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
      void next();
    });
    let busy = false;
    const next = async () => {
      if (busy) return;
      busy = true;
      while (lines.length && !closing) {
        const line = lines.shift()!.trim();
        if (line === 'exit' || line === 'quit') {
          await finish();
          break;
        }
        if (line) {
          running = new AbortController();
          await kernel.commands.exec(line, TERMINAL, { out: write, err: (l) => write(l), signal: running.signal });
          running = null;
        }
        ask();
      }
      busy = false;
    };
    rl.on('line', (l) => {
      lines.push(l);
      void next();
    });
  });
  write(`${prompt.trim().replace(/[$#]$/, '')} ready: type help for the commands, exit to stop`);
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
