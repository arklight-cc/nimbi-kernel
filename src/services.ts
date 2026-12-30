/**
 * The service registry: one module provides "llm", another uses it, neither imports the other.
 * The standard services are declared here. Other service types are added by declaration merging:
 *
 *   declare module '@arklight/nimbi-kernel' {
 *     interface NimbiServices { llm: LlmRegistry }
 *   }
 */
import type { CharacterVoiceService, EmbedService, HearingService, LlmService, SearchService, SpeechService, StatusService, SttService, TextService, TtsService, TurnService, VoiceService, VoicesService } from './contracts.ts';

/** The standard services (src/contracts.ts). Modules add others the same way. */
export interface NimbiServices {
  voice: VoiceService;
  text: TextService;
  status: StatusService;
  turn: TurnService;
  voices: VoicesService;
  stt: SttService;
  tts: TtsService;
  characterVoice: CharacterVoiceService;
  llm: LlmService;
  embed: EmbedService;
  search: SearchService;
  hearing: HearingService;
  speech: SpeechService;
}

export type ServiceName = keyof NimbiServices & string;

export class ServiceRegistry {
  private readonly map = new Map<string, { owner: string; impl: unknown }>();

  provide<K extends ServiceName>(name: K, impl: NimbiServices[K], owner = '?'): void {
    const had = this.map.get(name);
    if (had) throw new Error(`service "${name}" is already provided by ${had.owner}`);
    this.map.set(name, { owner, impl });
  }

  /** Throws when nobody provides it. Use `has` for optional services. */
  get<K extends ServiceName>(name: K): NimbiServices[K] {
    const s = this.map.get(name);
    if (!s) throw new Error(`no module provides the service "${name}"`);
    return s.impl as NimbiServices[K];
  }

  has(name: string): boolean {
    return this.map.has(name);
  }

  /** Who provides each service, for `status`. */
  list(): { name: string; owner: string }[] {
    return [...this.map].map(([name, s]) => ({ name, owner: s.owner }));
  }

  /** Removes every service an owner provided (when it stops). */
  removeOwner(owner: string): void {
    for (const [name, s] of this.map) if (s.owner === owner) this.map.delete(name);
  }
}

/** The registry as a module sees it: what it provides is recorded under its id. */
export interface ModuleServices {
  provide<K extends ServiceName>(name: K, impl: NimbiServices[K]): void;
  get<K extends ServiceName>(name: K): NimbiServices[K];
  has(name: string): boolean;
}

export function scopedServices(reg: ServiceRegistry, owner: string): ModuleServices {
  return {
    provide: (name, impl) => reg.provide(name, impl, owner),
    get: (name) => reg.get(name),
    has: (name) => reg.has(name),
  };
}
