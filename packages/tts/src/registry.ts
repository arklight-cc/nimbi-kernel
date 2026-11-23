import type { TtsConfig, TtsProviderConfig } from './config.ts';
import { JitterTts } from './jitter.ts';
import { TtsError, type TtsProvider } from './types.ts';
import { VoicevoxProvider } from './voicevox.ts';

export type TtsAdapterFactory = (name: string, cfg: TtsProviderConfig) => TtsProvider;

const adapters = new Map<string, TtsAdapterFactory>();

/**
 * Adds a kind of speech engine.
 * Supporting a new engine means writing one class that implements TtsProvider and registering it here.
 */
export function registerTtsAdapter(adapter: string, factory: TtsAdapterFactory): void {
  adapters.set(adapter, factory);
}

registerTtsAdapter('voicevox', (name, cfg) => new VoicevoxProvider(name, cfg));

export class TtsRegistry {
  private readonly cache = new Map<string, TtsProvider>();
  constructor(private readonly cfg: TtsConfig) {}

  names(): string[] {
    return Object.keys(this.cfg.providers);
  }

  provider(name: string): TtsProvider {
    const hit = this.cache.get(name);
    if (hit) return hit;
    const pc = this.cfg.providers[name];
    if (!pc) throw new TtsError('config', `tts.providers.${name} does not exist`, name);
    const factory = adapters.get(pc.adapter);
    if (!factory) {
      throw new TtsError('config', `adapter "${pc.adapter}" is not supported (supported: ${[...adapters.keys()].join(', ')})`, name);
    }
    const made = factory(name, pc);
    this.cache.set(name, made);
    return made;
  }

  /**
   * The voice used in conversation: the configured engine with delivery jitter on top.
   * For measuring, call the bare engine with active().
   */
  voice(): TtsProvider {
    return new JitterTts(this.active(), this.cfg.jitter);
  }

  /** The configured engine, bare. */
  active(): TtsProvider {
    if (!this.cfg.active) throw new TtsError('config', 'tts.active is not set', 'tts');
    return this.provider(this.cfg.active);
  }
}
