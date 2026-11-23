import type { SttConfig, SttProviderConfig } from './config.ts';
import { OpenAiTranscribeProvider } from './openaiTranscribe.ts';
import { SherpaProvider } from './sherpa.ts';
import { SttError, type SttProvider } from './types.ts';

export type SttAdapterFactory = (name: string, cfg: SttProviderConfig, env: Record<string, string | undefined>) => SttProvider;

const adapters = new Map<string, SttAdapterFactory>();

/** Adds a kind of speech recognition. Write a class that implements SttProvider and register it here. */
export function registerSttAdapter(adapter: string, factory: SttAdapterFactory): void {
  adapters.set(adapter, factory);
}

registerSttAdapter('openai-transcribe', (name, cfg, env) => new OpenAiTranscribeProvider(name, cfg, env));
registerSttAdapter('sherpa', (name, cfg) => new SherpaProvider(name, cfg));

export class SttRegistry {
  private readonly cache = new Map<string, SttProvider>();
  constructor(
    private readonly cfg: SttConfig,
    private readonly env: Record<string, string | undefined> = process.env,
  ) {}

  names(): string[] {
    return Object.keys(this.cfg.providers);
  }

  provider(name: string): SttProvider {
    const hit = this.cache.get(name);
    if (hit) return hit;
    const pc = this.cfg.providers[name];
    if (!pc) throw new SttError('config', `stt.providers.${name} does not exist`, name);
    const factory = adapters.get(pc.adapter);
    if (!factory) {
      throw new SttError('config', `adapter "${pc.adapter}" is not supported (supported: ${[...adapters.keys()].join(', ')})`, name);
    }
    const made = factory(name, pc, this.env);
    this.cache.set(name, made);
    return made;
  }

  active(): SttProvider {
    if (!this.cfg.active) throw new SttError('config', 'stt.active is not set', 'stt');
    return this.provider(this.cfg.active);
  }
}
