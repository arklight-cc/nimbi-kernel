/**
 * The kernel: starts modules in an order where the services a module uses are up before it when their modules
 * are there, wires them through the bus, the services and the commands, and stops them in reverse order. No module
 * needs another to start (2026-12-08, the owner: the parts are apart): a module uses another's service only when it
 * runs, and one that fails to start is left off while the rest run.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { EventBus, ScopedBus } from './bus.ts';
import { CommandRegistry, scopedCommands, type ModuleCommands } from './commands.ts';
import { parseSection, type Plain } from './config.ts';
import { formatLog, LogHub, type Logger } from './log.ts';
import { scopedServices, ServiceRegistry, type ModuleServices } from './services.ts';
import { StateStore, type KeptState } from './state.ts';

export interface NimbiModule {
  /** e.g. "driver.stt", "character.default". */
  readonly id: string;
  /** The config section this module reads (e.g. "stt"). Defaults to the id. */
  readonly configSection?: string;
  /** Services it provides, e.g. ["stt"]. */
  readonly provides: readonly string[];
  /**
   * Services it uses when they run: their modules start first when present. Nothing is required: a module checks
   * services.has() where it uses one, and goes without that feature when it is not there.
   */
  readonly wants?: readonly string[];
  start(ctx: ModuleContext): Promise<void>;
  stop(): Promise<void>;
}

export interface ModuleContext {
  /** This module's config section, unvalidated (the module validates it with parseSection). */
  config: unknown;
  bus: ScopedBus;
  services: ModuleServices;
  commands: ModuleCommands;
  log: Logger;
  /** A folder only this module writes to. It exists when start is called. */
  dataDir: string;
  /** What it keeps between runs that is not memory (state.db, its own keys only). */
  state: KeptState;
}

export const kernelConfigSchema = z.object({
  /** Shown in the prompt (`nimbi@<name>:~$`). Not the PC name, so it can be shown on stream. */
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/, 'letters, digits and -, up to 32').default('nimbi'),
  /** Packages that offer modules (`nimbiModules`): package names, or paths from the config folder. Used by runHeadless. */
  packages: z.array(z.string()).default([]),
  /** Module names to load, in any order (the kernel orders them). Empty: every module the packages offer. */
  modules: z.array(z.string()).default([]),
});
export type KernelConfig = z.output<typeof kernelConfigSchema>;

/** Makes a module from its name in [kernel].modules. Distributions pass the ones they ship. */
export type ModuleCatalog = Record<string, () => NimbiModule>;

export function modulesFromCatalog(names: readonly string[], catalog: ModuleCatalog): NimbiModule[] {
  const unknown = names.filter((n) => !Object.hasOwn(catalog, n));
  if (unknown.length) {
    throw new Error(`unknown module(s): ${unknown.join(', ')} (known: ${Object.keys(catalog).sort().join(', ') || 'none'})`);
  }
  return names.map((n) => catalog[n]!());
}

/** Orders modules so providers start before the modules that use them; otherwise keeps the given order. Throws on a cycle. */
export function orderModules(mods: readonly NimbiModule[]): { order: NimbiModule[] } {
  const ids = new Set<string>();
  const provider = new Map<string, NimbiModule>();
  for (const m of mods) {
    if (ids.has(m.id)) throw new Error(`module "${m.id}" is listed twice`);
    ids.add(m.id);
    for (const s of m.provides) {
      const had = provider.get(s);
      if (had) throw new Error(`service "${s}" is provided by both ${had.id} and ${m.id}`);
      provider.set(s, m);
    }
  }
  const order: NimbiModule[] = [];
  const state = new Map<NimbiModule, 'visiting' | 'done'>();
  const visit = (m: NimbiModule, path: string[]) => {
    const s = state.get(m);
    if (s === 'done') return;
    if (s === 'visiting') throw new Error(`modules need each other in a circle: ${[...path, m.id].join(' -> ')}`);
    state.set(m, 'visiting');
    for (const want of m.wants ?? []) {
      const p = provider.get(want);
      if (p && p !== m) visit(p, [...path, m.id]);
    }
    state.set(m, 'done');
    order.push(m);
  };
  for (const m of mods) visit(m, []);
  return { order };
}

export type ModuleState = 'stopped' | 'starting' | 'running' | 'stopping' | 'failed';

export interface KernelOptions {
  /** The whole merged config (loadConfigFiles). */
  config: Plain;
  /** Each module gets <dataRoot>/<module id>. */
  dataRoot: string;
  logs?: LogHub;
}

export class Kernel {
  readonly config: KernelConfig;
  readonly logs: LogHub;
  readonly bus: EventBus;
  readonly services = new ServiceRegistry();
  readonly commands = new CommandRegistry();
  private readonly log: Logger;
  private readonly mods: NimbiModule[] = [];
  private readonly states = new Map<string, ModuleState>();
  /** Why a module failed to start. */
  private readonly why = new Map<string, string>();
  private readonly buses = new Map<string, ScopedBus>();
  private started: NimbiModule[] = [];
  /** state.db, opened at start (2026-11-28). */
  private stateStore: StateStore | null = null;

  constructor(private readonly opts: KernelOptions) {
    this.config = parseSection(kernelConfigSchema, opts.config.kernel, 'kernel');
    this.logs = opts.logs ?? new LogHub();
    this.log = this.logs.logger('kernel');
    this.bus = new EventBus((event, err) => this.log.error(`a listener of ${event} failed`, err));
    this.registerCommands();
  }

  /** Adds modules before start. */
  add(...mods: NimbiModule[]): this {
    if (this.started.length) throw new Error('add modules before start');
    for (const m of mods) {
      this.mods.push(m);
      this.states.set(m.id, 'stopped');
    }
    return this;
  }

  /**
   * Starts every module. One that fails to start is left off and the rest run (2026-12-08, the owner: a missing
   * setting must not stop the whole core). Why one failed: status() and the status command.
   */
  async start(): Promise<void> {
    const { order } = orderModules(this.mods);
    this.stateStore ??= await StateStore.open(join(this.opts.dataRoot, 'state.db'), (kept, why) =>
      this.log.error(`state.db is damaged (${why}): set aside as ${kept}, and what was kept in it (whether she sleeps, her usual places) begins anew. Memory is not in it`),
    );
    const store = this.stateStore;
    // how many, so a front end can show how far the start is (each then logs started or failed to start)
    this.log.info(`starting ${order.length} modules`);
    for (const m of order) {
      this.states.set(m.id, 'starting');
      const dataDir = join(this.opts.dataRoot, m.id);
      const bus = new ScopedBus(this.bus);
      this.buses.set(m.id, bus);
      try {
        mkdirSync(dataDir, { recursive: true });
        await m.start({
          config: this.opts.config[m.configSection ?? m.id],
          bus,
          services: scopedServices(this.services, m.id),
          commands: scopedCommands(this.commands, m.id),
          log: this.logs.logger(m.id),
          dataDir,
          state: store.forModule(m.id),
        });
      } catch (err) {
        this.states.set(m.id, 'failed');
        this.why.set(m.id, err instanceof Error ? err.message : String(err));
        this.cleanUp(m.id);
        this.log.error(`${m.id} failed to start; it is off and the rest runs`, err);
        continue;
      }
      this.started.push(m);
      this.states.set(m.id, 'running');
      this.log.info(`${m.id} started`);
      this.bus.emit('module.started', { id: m.id });
    }
    this.bus.emit('kernel.started', {});
  }

  /** Stops started modules in reverse order. A module that fails to stop is logged and skipped. */
  async stop(): Promise<void> {
    for (const m of this.started.splice(0).reverse()) {
      this.states.set(m.id, 'stopping');
      try {
        await m.stop();
        this.states.set(m.id, 'stopped');
      } catch (err) {
        this.states.set(m.id, 'failed');
        this.log.error(`${m.id} failed to stop`, err);
      }
      this.cleanUp(m.id);
      this.bus.emit('module.stopped', { id: m.id });
    }
    this.stateStore?.close();
    this.stateStore = null;
  }

  /** What a module keeps in state.db (while started; for commands, tests and the GUI). */
  stateOf(moduleId: string): KeptState | null {
    return this.stateStore?.forModule(moduleId) ?? null;
  }

  status(): { id: string; state: ModuleState; why?: string }[] {
    return this.mods.map((m) => {
      const why = this.why.get(m.id);
      return { id: m.id, state: this.states.get(m.id)!, ...(why ? { why } : {}) };
    });
  }

  private cleanUp(id: string) {
    this.buses.get(id)?.dispose();
    this.buses.delete(id);
    this.services.removeOwner(id);
    this.commands.removeOwner(id);
  }

  private registerCommands() {
    this.commands.register(
      {
        name: 'status',
        summary: 'show the modules and the services they provide',
        permission: 'observe',
        run: ({ out }) => {
          out(`core: ${this.config.name}`);
          const owners = this.services.list();
          for (const s of this.status()) {
            const prov = owners.filter((o) => o.owner === s.id).map((o) => o.name);
            out(`  ${s.state.padEnd(8)} ${s.id}${prov.length ? `  (${prov.join(', ')})` : ''}${s.why ? `: ${s.why}` : ''}`);
          }
        },
      },
      'kernel',
    );
    this.commands.register(
      {
        name: 'logs',
        usage: 'logs [-n <lines>] [-f]',
        summary: 'show recent log lines',
        permission: 'observe',
        options: [
          { name: 'lines', short: 'n', value: true, summary: 'how many lines (default 20)' },
          { name: 'follow', short: 'f', summary: 'keep printing new lines until stopped' },
        ],
        run: async ({ opts, out, signal }) => {
          const n = opts.lines === undefined ? 20 : Number(opts.lines);
          if (!Number.isInteger(n) || n < 0) throw new Error(`-n wants a whole number, got "${String(opts.lines)}"`);
          if (n > 0) for (const r of this.logs.recent(n)) out(formatLog(r));
          if (!opts.follow || signal.aborted) return;
          const off = this.logs.subscribe((r) => out(formatLog(r)));
          await new Promise<void>((done) => signal.addEventListener('abort', () => done(), { once: true }));
          off();
        },
      },
      'kernel',
    );
  }
}
