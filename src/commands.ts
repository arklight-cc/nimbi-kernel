/**
 * Linux-shell-like commands (docs/DESIGN.md §5.4). One system for the terminal, the GUI console,
 * remote connections and Discord slash commands, with the same permission checks everywhere.
 *
 * Syntax: words split on spaces, 'single' and "double" quotes, backslash escapes.
 * Options: --name, --name=value, --name value (when the option takes a value), -x, -xy, -n5, -n 5.
 * A word like -20 is a number, not an option (`vol -20 -35`). `--` ends the options.
 * Exit codes follow the shell: 0 ok, 1 failed, 2 bad usage, 126 permission denied, 127 not found.
 */
export type Permission = 'observe' | 'talk' | 'control' | 'memory' | 'admin';
export const PERMISSIONS: readonly Permission[] = ['observe', 'talk', 'control', 'memory', 'admin'];

export interface CommandOption {
  name: string;
  short?: string;
  /** Whether it takes a value (`-n 20`). Otherwise it is a flag. */
  value?: boolean;
  summary: string;
}

export interface Session {
  readonly permissions: ReadonlySet<Permission>;
}

export interface Invocation {
  args: string[];
  /** Options by long name. Flags are `true`. */
  opts: Record<string, string | true>;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Aborted when the caller stops the command (Ctrl+C, the connection closed). Long commands like `logs -f` wait on it. */
  signal: AbortSignal;
  session: Session;
}

export interface CommandSpec {
  name: string;
  /** One line for `help`. */
  summary: string;
  /** For `man`, e.g. "vol [quiet] [loud]". Defaults to the name. */
  usage?: string;
  /** More lines for `man`. */
  description?: string;
  permission: Permission;
  options?: CommandOption[];
  /** Returns the exit code (nothing = 0). Throwing prints the message and exits with 1. */
  run(inv: Invocation): void | number | Promise<void | number>;
}

export interface ExecIo {
  out: (line: string) => void;
  err: (line: string) => void;
  signal?: AbortSignal;
}

export class CommandError extends Error {}

/** Splits a command line into words like a shell (no variables, no globs, no pipes). */
export function tokenize(line: string): string[] {
  const words: string[] = [];
  let cur = '';
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote === "'") {
      if (c === "'") quote = null;
      else cur += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '\\' && (line[i + 1] === '"' || line[i + 1] === '\\')) cur += line[++i];
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      inWord = true;
    } else if (c === '\\') {
      if (i + 1 >= line.length) throw new CommandError('a backslash at the end of the line');
      cur += line[++i];
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) words.push(cur);
      cur = '';
      inWord = false;
    } else {
      cur += c;
      inWord = true;
    }
  }
  if (quote) throw new CommandError(`unclosed ${quote} quote`);
  if (inWord) words.push(cur);
  return words;
}

const isOptionWord = (w: string) => /^-[^-\d.]/.test(w) || /^--./.test(w);

/** Splits words into positional arguments and declared options. Unknown options are an error. */
export function parseArgs(words: string[], options: CommandOption[] = []): { args: string[]; opts: Record<string, string | true> } {
  const all = [...options, { name: 'help', summary: 'show how to use this command' }];
  const byLong = new Map(all.map((o) => [o.name, o]));
  const byShort = new Map(all.filter((o) => o.short).map((o) => [o.short!, o]));
  const args: string[] = [];
  const opts: Record<string, string | true> = {};
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (w === '--') {
      args.push(...words.slice(i + 1));
      break;
    }
    if (!isOptionWord(w)) {
      args.push(w);
      continue;
    }
    if (w.startsWith('--')) {
      const eq = w.indexOf('=');
      const name = eq < 0 ? w.slice(2) : w.slice(2, eq);
      const o = byLong.get(name);
      if (!o) throw new CommandError(`unknown option --${name}`);
      if (!o.value) {
        if (eq >= 0) throw new CommandError(`--${name} takes no value`);
        opts[o.name] = true;
      } else if (eq >= 0) {
        opts[o.name] = w.slice(eq + 1);
      } else {
        const v = words[++i];
        if (v === undefined) throw new CommandError(`--${name} needs a value`);
        opts[o.name] = v;
      }
      continue;
    }
    // short options: -f, -fv, -n5, -n 5
    for (let j = 1; j < w.length; j++) {
      const o = byShort.get(w[j]!);
      if (!o) throw new CommandError(`unknown option -${w[j]}`);
      if (!o.value) {
        opts[o.name] = true;
        continue;
      }
      const rest = w.slice(j + 1);
      const v = rest || words[++i];
      if (v === undefined) throw new CommandError(`-${o.short} needs a value`);
      opts[o.name] = v;
      break;
    }
  }
  return { args, opts };
}

/** The prompt, e.g. "nimbi@home:~$ ". `#` instead of `$` when the session holds admin. Never the OS user or PC name. */
export function promptFor(character: string, coreName: string, session: Session): string {
  return `${character}@${coreName}:~${session.permissions.has('admin') ? '#' : '$'} `;
}

export class CommandRegistry {
  private readonly map = new Map<string, { spec: CommandSpec; owner: string }>();

  constructor() {
    this.register(
      {
        name: 'help',
        summary: 'list the commands you can run',
        permission: 'observe',
        run: ({ out, session }) => {
          const mine = this.list().filter((c) => session.permissions.has(c.permission));
          const width = Math.max(0, ...mine.map((c) => c.name.length));
          for (const c of mine) out(`${c.name.padEnd(width)}  ${c.summary}`);
          out('');
          out('man <command> or <command> --help explains one command.');
        },
      },
      'kernel',
    );
    this.register(
      {
        name: 'man',
        usage: 'man <command>',
        summary: 'explain a command',
        permission: 'observe',
        run: ({ args, out, err }) => {
          const c = args[0] && this.map.get(args[0]);
          if (!c) {
            err(args[0] ? `man: no entry for ${args[0]}` : 'man: which command?');
            return 1;
          }
          for (const line of manPage(c.spec)) out(line);
        },
      },
      'kernel',
    );
  }

  register(spec: CommandSpec, owner = '?'): void {
    if (!/^[a-z][a-z0-9-]*$/.test(spec.name)) throw new Error(`bad command name "${spec.name}" (lowercase letters, digits, -)`);
    const had = this.map.get(spec.name);
    if (had) throw new Error(`command "${spec.name}" is already registered by ${had.owner}`);
    this.map.set(spec.name, { spec, owner });
  }

  /** Removes every command an owner registered (when it stops). */
  removeOwner(owner: string): void {
    for (const [name, c] of this.map) if (c.owner === owner) this.map.delete(name);
  }

  list(): CommandSpec[] {
    return [...this.map.values()].map((c) => c.spec).sort((a, b) => a.name.localeCompare(b.name));
  }

  get(name: string): CommandSpec | undefined {
    return this.map.get(name)?.spec;
  }

  /** Runs one command line and returns its exit code. Never throws. */
  async exec(line: string, session: Session, io: ExecIo): Promise<number> {
    let words: string[];
    try {
      words = tokenize(line);
    } catch (e) {
      io.err(`nimbi: ${(e as Error).message}`);
      return 2;
    }
    const [name, ...rest] = words;
    if (!name) return 0;
    const spec = this.map.get(name)?.spec;
    if (!spec) {
      io.err(`nimbi: ${name}: command not found`);
      return 127;
    }
    if (!session.permissions.has(spec.permission)) {
      io.err(`nimbi: ${name}: permission denied (needs ${spec.permission})`);
      return 126;
    }
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs(rest, spec.options);
    } catch (e) {
      io.err(`${name}: ${(e as Error).message}`);
      io.err(`usage: ${spec.usage ?? spec.name} (see man ${spec.name})`);
      return 2;
    }
    if (parsed.opts.help) {
      for (const l of manPage(spec)) io.out(l);
      return 0;
    }
    try {
      // wrapped so "run: ({ out }) => out(x)" never returns what the caller's out returned as an exit code
      const out = (l: string) => { io.out(l); };
      const err = (l: string) => { io.err(l); };
      const code = await spec.run({ ...parsed, out, err, signal: io.signal ?? new AbortController().signal, session });
      return code ?? 0;
    } catch (e) {
      io.err(`${name}: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
  }
}

function manPage(spec: CommandSpec): string[] {
  const lines = [`${spec.usage ?? spec.name}`, `  ${spec.summary}`];
  if (spec.description) lines.push('', ...spec.description.split('\n').map((l) => `  ${l}`));
  const opts = [...(spec.options ?? []), { name: 'help', summary: 'show this' } as CommandOption];
  lines.push('', 'options:');
  for (const o of opts) {
    const flag = `${o.short ? `-${o.short}, ` : '    '}--${o.name}${o.value ? ' <value>' : ''}`;
    lines.push(`  ${flag.padEnd(24)} ${o.summary}`);
  }
  lines.push('', `needs permission: ${spec.permission}`);
  return lines;
}

/** The registry as a module sees it: what it registers is recorded under its id. */
export interface ModuleCommands {
  register(spec: CommandSpec): void;
  /** Every command (for front ends such as Discord slash commands). */
  list(): CommandSpec[];
  /** Runs a command line as a session (for front ends: the terminal, Discord slash commands, the window). */
  exec(line: string, session: Session, io: ExecIo): Promise<number>;
}

export function scopedCommands(reg: CommandRegistry, owner: string): ModuleCommands {
  return {
    register: (spec) => reg.register(spec, owner),
    list: () => reg.list(),
    exec: (line, session, io) => reg.exec(line, session, io),
  };
}
