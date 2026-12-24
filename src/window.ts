/**
 * The window (docs/DESIGN.md §5, the messages in docs/PROTOCOL.md): a WebSocket other programs connect to,
 * such as the GUI or a body on screen. Each connection says hello with a token; the token's permissions
 * decide which events it may follow and which commands it may run (the same commands as the terminal).
 *
 *   [window]
 *   enabled = true
 *   host = "127.0.0.1"     # this PC only; anything else needs remote = true
 *   port = 7461
 *   [[window.tokens]]
 *   name = "gui"
 *   env = "NIMBI_WINDOW_GUI"          # the token itself is in .env, never in the config
 *   permissions = ["observe", "talk", "control", "memory", "admin"]
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { PERMISSIONS, promptFor, type Permission, type Session } from './commands.ts';
import { parseSection } from './config.ts';
import type { ModuleContext, NimbiModule } from './kernel.ts';
import type { Logger } from './log.ts';

/** The protocol's version; a hello with another is refused. */
export const WINDOW_VERSION = 1;

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

export const windowConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    host: z.string().default('127.0.0.1'),
    port: z.number().int().min(0).max(65535).default(7461), // 0: any free port (tests)
    /** Listening on anything but this PC needs this on (better: Tailscale or an SSH tunnel to 127.0.0.1). */
    remote: z.boolean().default(false),
    tokens: z
      .array(
        z
          .object({
            name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/),
            /** The environment variable (.env) holding the token, at least 24 characters. */
            env: z.string().regex(/^[A-Z_][A-Z0-9_]*$/),
            permissions: z.array(z.enum(PERMISSIONS as [Permission, ...Permission[]])).min(1),
          })
          .strict(),
      )
      .default([]),
    /** Events never sent (sound comes 50 times a second and is not JSON). */
    skip: z.array(z.string()).default(['voice.audio', 'voice.other']),
    /** Events whose last one is sent at once to a connection that starts following them (how she is now). */
    sticky: z.array(z.string()).default(['body.state', 'body.feeling', 'speech.heard', 'voice.joined', 'voice.left']),
    /** Seconds to say hello after connecting. */
    helloSec: z.number().positive().default(5),
    maxClients: z.number().int().positive().default(8),
    /** Commands running at once on one connection. */
    maxCommands: z.number().int().positive().default(4),
  })
  .strict();
export type WindowConfig = z.output<typeof windowConfigSchema>;

/** Messages a client sends. */
export type WindowIn =
  | { type: 'hello'; version: number; token: string }
  | { type: 'subscribe'; events: string[] }
  | { type: 'command'; id: string; line: string }
  | { type: 'cancel'; id: string };

/** Messages the core sends. */
export type WindowOut =
  | { type: 'welcome'; version: number; core: string; name: string; permissions: Permission[]; prompt: string }
  | { type: 'event'; name: string; at: number; data: unknown }
  | { type: 'output'; id: string; stream: 'out' | 'err'; line: string }
  | { type: 'result'; id: string; code: number }
  | { type: 'error'; message: string; id?: string };

const MAX_EVENT_BYTES = 64 * 1024;
/** A client this far behind gets no events until it catches up. */
const MAX_BUFFERED = 1024 * 1024;

/** An event payload as JSON: sound and other binary data are left out. */
export function eventJson(data: unknown): string {
  return JSON.stringify(data ?? null, function (this: Record<string, unknown>, key, value: unknown) {
    const raw = key === '' ? data : this[key];
    if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) return undefined;
    return value;
  });
}

/** Whether an event name matches a subscription: the name, `prefix.*`, or `*`. */
export const matches = (patterns: readonly string[], name: string) =>
  patterns.some((p) => p === '*' || p === name || (p.endsWith('.*') && name.startsWith(p.slice(0, -1))));

/** The environment variable a launcher (the desktop) passes its tokens in: JSON [{ name, token, permissions }]. */
export const LAUNCH_TOKENS_ENV = 'NIMBI_LAUNCH_TOKENS';

/** The tokens a launcher passed (bad ones left out with a warning; values never logged). The window is on with them. */
export function launchTokens(log?: Logger): { name: string; token: string; permissions: Permission[] }[] {
  const raw = process.env[LAUNCH_TOKENS_ENV];
  if (!raw) return [];
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    log?.warn(`window: ${LAUNCH_TOKENS_ENV} is not JSON; left out`);
    return [];
  }
  const out: { name: string; token: string; permissions: Permission[] }[] = [];
  for (const t of Array.isArray(list) ? list : []) {
    const ok = t && typeof t.name === 'string' && typeof t.token === 'string' && t.token.length >= 24 && Array.isArray(t.permissions) && t.permissions.every((p: unknown) => PERMISSIONS.includes(p as Permission));
    if (ok) out.push({ name: t.name, token: t.token, permissions: t.permissions });
    else log?.warn(`window: a launch token${t && typeof t.name === 'string' ? ` ("${t.name}")` : ''} is not { name, token (24+ characters), permissions }; left out`);
  }
  return out;
}

const digest = (s: string) => createHash('sha256').update(s).digest();

type Client = {
  ws: WebSocket;
  name: string | null;
  session: Session | null;
  events: string[];
  running: Map<string, AbortController>;
};

export class WindowModule implements NimbiModule {
  readonly id = 'window';
  readonly provides = [] as const;
  private server: WebSocketServer | null = null;
  private readonly clients = new Set<Client>();
  /** The last of each sticky event, as sent. */
  private readonly last = new Map<string, string>();

  /** The port it listens on (0 when not listening). */
  get port(): number {
    const a = this.server?.address();
    return a && typeof a === 'object' ? a.port : 0;
  }

  /** coreName: the kernel's name, for the prompt. */
  constructor(private readonly coreName = 'nimbi') {}

  async start(ctx: ModuleContext): Promise<void> {
    const cfg = parseSection(windowConfigSchema, ctx.config, 'window');
    const log = ctx.log;
    const launched = launchTokens(log);
    if (!cfg.enabled && !launched.length) return;
    if (!LOOPBACK.has(cfg.host) && !cfg.remote) throw new Error(`window.host "${cfg.host}" is not this PC; set window.remote = true to allow it`);
    // tokens from .env; one missing or too short is left out (its value is never logged)
    const tokens: { name: string; hash: Buffer; permissions: Set<Permission> }[] = [];
    for (const t of cfg.tokens) {
      const v = process.env[t.env];
      if (!v || v.length < 24) {
        log.warn(`window: token "${t.name}" left out: ${t.env} is ${v ? 'shorter than 24 characters' : 'not set'} in .env`);
        continue;
      }
      tokens.push({ name: t.name, hash: digest(v), permissions: new Set(t.permissions) });
    }
    // tokens a launcher (the desktop) made for this run and passed in the environment, never written anywhere
    for (const t of launched) tokens.push({ name: t.name, hash: digest(t.token), permissions: new Set(t.permissions) });
    if (!tokens.length) log.warn('window: no tokens, so nobody can connect (window.tokens, with the tokens in .env)');

    const server = new WebSocketServer({ host: cfg.host, port: cfg.port, maxPayload: 64 * 1024 });
    try {
      await new Promise<void>((ok, fail) => {
        server.once('listening', ok);
        server.once('error', fail);
      });
    } catch (e) {
      // the character goes on without the window
      log.error(`window: cannot listen on ${cfg.host}:${cfg.port}: ${e instanceof Error ? e.message : String(e)}`);
      server.close();
      return;
    }
    this.server = server;
    log.info(`window: listening on ws://${cfg.host}:${cfg.port} (${tokens.length} token(s)${cfg.remote ? ', remote allowed' : ''})`);

    const send = (c: Client, m: WindowOut) => {
      if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(m));
    };
    const drop = (c: Client, message: string, code = 4000) => {
      send(c, { type: 'error', message });
      c.ws.close(code, message.slice(0, 120));
    };

    server.on('connection', (ws) => {
      const c: Client = { ws, name: null, session: null, events: [], running: new Map() };
      if (this.clients.size >= cfg.maxClients) return drop(c, 'too many connections', 4029);
      this.clients.add(c);
      const helloTimer = setTimeout(() => drop(c, 'no hello', 4008), cfg.helloSec * 1000);
      helloTimer.unref?.();
      ws.on('close', () => {
        clearTimeout(helloTimer);
        for (const a of c.running.values()) a.abort();
        this.clients.delete(c);
        if (c.name) log.info(`window: ${c.name} left`);
      });
      ws.on('error', () => ws.close());
      ws.on('message', (raw, isBinary) => {
        let m: WindowIn;
        try {
          if (isBinary) throw new Error('binary');
          m = JSON.parse(String(raw)) as WindowIn;
          if (!m || typeof m !== 'object' || typeof m.type !== 'string') throw new Error('no type');
        } catch {
          return drop(c, 'messages are JSON objects with a type', 4002);
        }
        if (!c.session) {
          if (m.type !== 'hello') return drop(c, 'say hello first', 4001);
          clearTimeout(helloTimer);
          if (m.version !== WINDOW_VERSION) return drop(c, `this core speaks window version ${WINDOW_VERSION}`, 4003);
          const given = typeof m.token === 'string' ? digest(m.token) : null;
          const t = given && tokens.find((x) => timingSafeEqual(x.hash, given));
          if (!t) {
            log.warn('window: a connection gave a wrong token');
            // a moment before closing, so guessing is slow
            setTimeout(() => drop(c, 'wrong token', 4001), 500).unref?.();
            return;
          }
          c.name = t.name;
          c.session = { permissions: t.permissions };
          const permissions = PERMISSIONS.filter((p) => t.permissions.has(p));
          send(c, { type: 'welcome', version: WINDOW_VERSION, core: this.coreName, name: t.name, permissions, prompt: promptFor('nimbi', this.coreName, c.session) });
          log.info(`window: ${t.name} connected (${permissions.join(', ')})`);
          return;
        }
        const session = c.session;
        switch (m.type) {
          case 'subscribe': {
            if (!session.permissions.has('observe')) return send(c, { type: 'error', message: 'following events needs observe' });
            const before = c.events;
            c.events = Array.isArray(m.events) ? m.events.filter((e): e is string => typeof e === 'string') : [];
            // how she is now, for what it newly follows
            for (const [name, last] of this.last) if (matches(c.events, name) && !matches(before, name)) c.ws.send(last);
            return;
          }
          case 'command': {
            const id = String(m.id ?? '');
            if (!id || typeof m.line !== 'string') return send(c, { type: 'error', message: 'a command needs an id and a line', id });
            if (c.running.has(id)) return send(c, { type: 'error', message: 'that id is running', id });
            if (c.running.size >= cfg.maxCommands) return send(c, { type: 'error', message: 'too many commands running', id });
            const abort = new AbortController();
            c.running.set(id, abort);
            void ctx.commands
              .exec(m.line, session, {
                out: (line) => send(c, { type: 'output', id, stream: 'out', line }),
                err: (line) => send(c, { type: 'output', id, stream: 'err', line }),
                signal: abort.signal,
              })
              .then((code) => {
                c.running.delete(id);
                send(c, { type: 'result', id, code });
              });
            return;
          }
          case 'cancel':
            c.running.get(String(m.id ?? ''))?.abort();
            return;
          case 'hello':
            return send(c, { type: 'error', message: 'already said hello' });
          default:
            return send(c, { type: 'error', message: `unknown message type "${String((m as { type: unknown }).type)}"` });
        }
      });
    });

    // every event, to the connections following it
    ctx.bus.onAny((name, data) => {
      if (cfg.skip.includes(name)) return;
      const sticky = cfg.sticky.includes(name);
      if (!this.clients.size && !sticky) return;
      let json: string | null = null;
      if (sticky) {
        json = eventJson(data);
        // (put last: they are told in the order they came, so voice.joined and voice.left end with how it is now)
        this.last.delete(name);
        if (json.length <= MAX_EVENT_BYTES) this.last.set(name, `{"type":"event","name":${JSON.stringify(name)},"at":${Date.now()},"data":${json}}`);
      }
      for (const c of this.clients) {
        if (!c.session || !matches(c.events, name) || c.ws.bufferedAmount > MAX_BUFFERED) continue;
        json ??= eventJson(data);
        if (json.length > MAX_EVENT_BYTES) return warnBig(log, name);
        c.ws.send(`{"type":"event","name":${JSON.stringify(name)},"at":${Date.now()},"data":${json}}`);
      }
    });

    ctx.commands.register({
      name: 'window',
      summary: 'show where the window listens and who is connected',
      permission: 'observe',
      run: ({ out }) => {
        out(`listening on ws://${cfg.host}:${cfg.port}, ${tokens.length} token(s): ${tokens.map((t) => t.name).join(', ') || 'none'}`);
        for (const c of this.clients) out(`  ${c.name ?? '(not said hello yet)'}${c.session ? `: ${PERMISSIONS.filter((p) => c.session!.permissions.has(p)).join(', ')}; events ${c.events.join(' ') || 'none'}; ${c.running.size} command(s) running` : ''}`);
      },
    });
  }

  async stop(): Promise<void> {
    for (const c of this.clients) {
      for (const a of c.running.values()) a.abort();
      c.ws.close(1001, 'the core is stopping');
    }
    this.clients.clear();
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((done) => s.close(() => done()));
  }
}

const warned = new Set<string>();
function warnBig(log: Logger, name: string) {
  if (warned.has(name)) return;
  warned.add(name);
  log.warn(`window: ${name} is too big to send (over ${MAX_EVENT_BYTES / 1024} KB as JSON); left out`);
}

