/**
 * The event bus. Modules talk through it instead of importing each other.
 * Events are typed. The standard ones are declared here (src/contracts.ts); a module that emits
 * other events adds them to NimbiEvents by declaration merging:
 *
 *   declare module '@arklight/nimbi-kernel' {
 *     interface NimbiEvents { 'stt.heard': { text: string } }
 *   }
 */
import type { BodyEvents, HearingEvents, SpeechEvents, TextEvents, VoiceEvents } from './contracts.ts';

export interface NimbiEvents extends VoiceEvents, TextEvents, HearingEvents, SpeechEvents, BodyEvents {
  'module.started': { id: string };
  'module.stopped': { id: string };
  /** Every module has started (modules that act on the whole set, like Discord slash commands, wait for this). */
  'kernel.started': Record<string, never>;
}

export type EventName = keyof NimbiEvents & string;
export type Listener<K extends EventName> = (payload: NimbiEvents[K]) => void | Promise<void>;

/** Gets every event (the window sends them on). */
export type AnyListener = (event: string, payload: unknown) => void;

export class EventBus {
  private readonly map = new Map<string, Set<(p: unknown) => void | Promise<void>>>();
  private readonly any = new Set<AnyListener>();

  /** @param onError gets errors thrown (or rejected) by listeners; the emitter never sees them. */
  constructor(private readonly onError: (event: string, err: unknown) => void = () => {}) {}

  /** Returns a function that removes the listener. */
  on<K extends EventName>(event: K, fn: Listener<K>): () => void {
    let set = this.map.get(event);
    if (!set) this.map.set(event, (set = new Set()));
    const f = fn as (p: unknown) => void | Promise<void>;
    set.add(f);
    return () => {
      set.delete(f);
    };
  }

  /** Listens to every event, after its own listeners. Returns a function that removes it. */
  onAny(fn: AnyListener): () => void {
    this.any.add(fn);
    return () => {
      this.any.delete(fn);
    };
  }

  /** Calls the listeners now, in the order they were added. Does not wait for async listeners. */
  emit<K extends EventName>(event: K, payload: NimbiEvents[K]): void {
    this.emitTo(event, payload);
    for (const fn of [...this.any]) {
      try {
        fn(event, payload);
      } catch (err) {
        this.onError(event, err);
      }
    }
  }

  private emitTo(event: string, payload: unknown): void {
    const set = this.map.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        const r = fn(payload);
        if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch((err) => this.onError(event, err));
      } catch (err) {
        this.onError(event, err);
      }
    }
  }

  listenerCount(event: EventName): number {
    return this.map.get(event)?.size ?? 0;
  }
}

/** A view of the bus that remembers its listeners so they can all be removed when a module stops. */
export class ScopedBus {
  private readonly offs: (() => void)[] = [];
  constructor(private readonly bus: EventBus) {}

  on<K extends EventName>(event: K, fn: Listener<K>): () => void {
    const off = this.bus.on(event, fn);
    this.offs.push(off);
    return off;
  }

  onAny(fn: AnyListener): () => void {
    const off = this.bus.onAny(fn);
    this.offs.push(off);
    return off;
  }

  emit<K extends EventName>(event: K, payload: NimbiEvents[K]): void {
    this.bus.emit(event, payload);
  }

  /** Removes every listener added through this view. */
  dispose(): void {
    for (const off of this.offs.splice(0)) off();
  }
}
