/**
 * Logging. Every module gets a Logger with its own scope. Records go to a LogHub, which keeps the
 * recent ones (for `logs`) and hands each one to subscribers (the console, `logs -f`, the window).
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];

export interface LogRecord {
  time: number;
  level: LogLevel;
  scope: string;
  msg: string;
}

export interface Logger {
  debug(msg: string): void;
  info(msg: string): void;
  warn(msg: string, err?: unknown): void;
  error(msg: string, err?: unknown): void;
  /** A logger for a part of this one, e.g. "stt" -> "stt.worker". */
  child(name: string): Logger;
}

const errText = (err: unknown) => (err instanceof Error ? err.stack ?? err.message : String(err));

export class LogHub {
  private readonly buf: LogRecord[] = [];
  private readonly subs = new Set<(r: LogRecord) => void>();
  private readonly keep: number;
  /** Records below this level are dropped. */
  level: LogLevel;

  constructor(opts: { keep?: number; level?: LogLevel } = {}) {
    this.keep = opts.keep ?? 1000;
    this.level = opts.level ?? 'info';
  }

  write(level: LogLevel, scope: string, msg: string): void {
    if (LOG_LEVELS.indexOf(level) < LOG_LEVELS.indexOf(this.level)) return;
    const r: LogRecord = { time: Date.now(), level, scope, msg };
    this.buf.push(r);
    if (this.buf.length > this.keep) this.buf.splice(0, this.buf.length - this.keep);
    for (const fn of this.subs) {
      try {
        fn(r);
      } catch {
        // a broken subscriber must not break logging
      }
    }
  }

  logger(scope: string): Logger {
    const w = (level: LogLevel) => (msg: string, err?: unknown) =>
      this.write(level, scope, err === undefined ? msg : `${msg}: ${errText(err)}`);
    return {
      debug: w('debug'),
      info: w('info'),
      warn: w('warn'),
      error: w('error'),
      child: (name) => this.logger(`${scope}.${name}`),
    };
  }

  /** The last n records, oldest first. */
  recent(n = this.keep): LogRecord[] {
    return this.buf.slice(-n);
  }

  subscribe(fn: (r: LogRecord) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }
}

/** One line for a terminal: "12:34:56 warn  stt: message". Local time, no date. */
export function formatLog(r: LogRecord): string {
  const d = new Date(r.time);
  const t = [d.getHours(), d.getMinutes(), d.getSeconds()].map((x) => String(x).padStart(2, '0')).join(':');
  return `${t} ${r.level.padEnd(5)} ${r.scope}: ${r.msg}`;
}
